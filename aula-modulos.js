/* =====================================================================
   Fundación Sin Límites · Gestión de módulos, checklist de avance,
   pruebas de conocimiento por módulo y certificado de aprobación.

   Requiere la migración supabase/migrations/0010_module_quizzes_certificates.sql
   Reemplaza: renderCourses, renderProfileProgress, downloadCertificate,
              renderStudentCertificates y toggleActivity.
   ===================================================================== */
(function () {
  'use strict';

  const STAFF = ['teacher', 'admin', 'super_admin'];
  const NIL = '00000000-0000-0000-0000-000000000000';
  const MISSING_MSG = 'Falta ejecutar la migración supabase/migrations/0010_module_quizzes_certificates.sql en Supabase (SQL Editor).';
  const F = (window.FSL = {});
  const st = {
    data: null,
    progress: {},
    openModules: new Set(),
    manage: new Set(),
    tab: {},
    quizDraft: null,
    quizTaking: null,
    migrationMissing: false,
  };

  // ---------------------------------------------------------------- utilidades
  const esc = (v) => escapeHtml(v);
  const staff = () => STAFF.includes(currentRole);
  const db = () => supabaseClient;
  const safeFile = (n) => String(n).replace(/[^a-zA-Z0-9._-]/g, '_');
  const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('es-EC', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const isHttp = (u) => /^https?:\/\//i.test(u || '');
  const isSigned = (u) => /\/storage\/v1\/object\/sign\//.test(u || '');

  function friendly(e) {
    const m = String(e?.message || e || 'Error desconocido');
    if (/does not exist|could not find the function|schema cache|relation .* does not exist/i.test(m)) return MISSING_MSG;
    return m;
  }
  async function rpc(fn, args) {
    const { data, error } = await db().rpc(fn, args);
    if (error) throw error;
    return data;
  }
  function withTimeout(promise, ms) {
    let id;
    return Promise.race([
      promise,
      new Promise((_, rej) => { id = setTimeout(() => rej(new Error('La consulta está tardando demasiado. Revisa tu conexión y vuelve a intentar.')), ms); }),
    ]).finally(() => clearTimeout(id));
  }
  function toast(msg, type = 'ok') {
    let box = document.getElementById('fsl-toasts');
    if (!box) { box = document.createElement('div'); box.id = 'fsl-toasts'; box.setAttribute('role', 'status'); document.body.appendChild(box); }
    const t = document.createElement('div');
    t.className = 'fsl-toast ' + type;
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => t.classList.add('out'), 4200);
    setTimeout(() => t.remove(), 4700);
  }
  const bar = (p) => `<div class="fsl-bar"><i style="width:${p}%"></i></div>`;
  function ring(p) {
    const r = 26, c = 2 * Math.PI * r;
    return `<svg class="fsl-ring" viewBox="0 0 64 64" role="img" aria-label="${p}% de avance"><circle cx="32" cy="32" r="${r}" class="track"/><circle cx="32" cy="32" r="${r}" class="val" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - p / 100)).toFixed(2)}"/><text x="32" y="37" text-anchor="middle">${p}%</text></svg>`;
  }
  function materials(path, url, label = 'Abrir material') {
    let h = '';
    if (path) h += `<button type="button" class="fsl-file" data-path="${esc(path)}" onclick="FSL.openFile(this.dataset.path)">📎 ${esc(label)}</button>`;
    if (isHttp(url) && !isSigned(url)) h += `<a class="fsl-file" href="${esc(url)}" target="_blank" rel="noopener">🔗 Abrir enlace</a>`;
    return h;
  }
  F.openFile = (p) => openCourseFile(p);

  // ---------------------------------------------------------------- modal
  function openModal(html, cls = '') {
    let bg = document.getElementById('fsl-modal');
    if (!bg) {
      bg = document.createElement('div');
      bg.id = 'fsl-modal';
      bg.className = 'fsl-modal-bg';
      bg.addEventListener('mousedown', (e) => { if (e.target === bg && !bg.dataset.lock) F.close(); });
      document.body.appendChild(bg);
    }
    delete bg.dataset.lock;
    bg.innerHTML = `<div class="fsl-modal ${cls}" role="dialog" aria-modal="true">${html}</div>`;
    bg.classList.add('open');
    document.body.classList.add('fsl-noscroll');
    setTimeout(() => bg.querySelector('input:not([type=radio]):not([type=checkbox]),textarea')?.focus(), 60);
    return bg;
  }
  F.close = () => {
    const bg = document.getElementById('fsl-modal');
    if (bg) { bg.classList.remove('open'); bg.innerHTML = ''; delete bg.dataset.lock; }
    document.body.classList.remove('fsl-noscroll');
  };
  document.addEventListener('keydown', (e) => {
    const bg = document.getElementById('fsl-modal');
    if (e.key === 'Escape' && bg?.classList.contains('open') && !bg.dataset.lock) F.close();
  });
  function busy(btn, on, text) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.textContent; btn.disabled = true; btn.textContent = text || 'Guardando…'; }
    else { btn.disabled = false; if (btn.dataset.label) btn.textContent = btn.dataset.label; }
  }

  // ---------------------------------------------------------------- carga de datos
  async function load() {
    const uid = currentUser.id;
    const { data: courses, error } = await db().from('courses').select('id,title,description,teacher_id,published,created_at').order('created_at');
    if (error) throw error;
    const cids = courses.length ? courses.map((c) => c.id) : [NIL];

    const [enrR, modR] = await Promise.all([
      db().from('enrollments').select('course_id,student_id').in('course_id', cids),
      db().from('modules').select('id,course_id,title,description,content_url,content_path,position,created_at').in('course_id', cids).order('position').order('created_at'),
    ]);
    if (modR.error) throw modR.error;
    const modules = modR.data || [];
    const mids = modules.length ? modules.map((m) => m.id) : [NIL];

    const [actR, quizR, doneR] = await Promise.all([
      db().from('module_activities').select('id,module_id,title,instructions,resource_url,resource_path,position').in('module_id', mids).order('position'),
      db().from('module_quizzes').select('id,module_id,title,passing_score,max_attempts,published').in('module_id', mids),
      db().from('activity_progress').select('activity_id').eq('student_id', uid).eq('completed', true),
    ]);
    if (actR.error) throw actR.error;
    st.migrationMissing = !!quizR.error;
    const quizzes = quizR.data || [];

    const qcount = {};
    if (staff() && quizzes.length) {
      const { data: qs } = await db().from('quiz_questions').select('quiz_id').in('quiz_id', quizzes.map((q) => q.id));
      (qs || []).forEach((q) => { qcount[q.quiz_id] = (qcount[q.quiz_id] || 0) + 1; });
    }

    const enrolled = new Set();
    const students = {};
    (enrR.data || []).forEach((e) => {
      if (e.student_id === uid) enrolled.add(e.course_id);
      students[e.course_id] = (students[e.course_id] || 0) + 1;
    });

    const group = (rows, key) => rows.reduce((acc, r) => ((acc[r[key]] = acc[r[key]] || []).push(r), acc), {});
    st.data = {
      courses,
      enrolled,
      students,
      mods: group(modules, 'course_id'),
      acts: group(actR.data || [], 'module_id'),
      quiz: Object.fromEntries(quizzes.map((q) => [q.module_id, q])),
      qcount,
      done: new Set((doneR.data || []).map((x) => x.activity_id)),
    };

    st.progress = {};
    if (!st.migrationMissing) {
      await Promise.all([...enrolled].map(async (cid) => {
        try { st.progress[cid] = await rpc('course_progress', { p_course_id: cid }); }
        catch (e) { st.progress[cid] = { error: friendly(e) }; }
      }));
    }
  }

  // ---------------------------------------------------------------- render principal
  async function renderCoursesNew() {
    const list = document.getElementById('course-list');
    if (!list) return;
    if (!db() || !currentUser) { list.innerHTML = '<div class="panel">Inicia sesión para ver los cursos.</div>'; return; }
    if (!st.data) list.innerHTML = '<div class="panel fsl-loading">Cargando cursos…</div>';
    try { await withTimeout(load(), 15000); }
    catch (e) {
      list.innerHTML = `<div class="panel"><b>No se pudieron mostrar los cursos.</b><p>${esc(friendly(e))}</p><button class="primary" onclick="renderCourses()">Reintentar</button></div>`;
      return;
    }
    paint();
  }

  function paint() {
    const list = document.getElementById('course-list');
    const d = st.data;
    if (!list || !d) return;
    const head = document.querySelector('#cursos .welcome');
    if (head) {
      const h1 = head.querySelector('h1'), p = head.querySelector('p'), add = head.querySelector('.primary');
      if (h1) h1.textContent = staff() ? 'Cursos y módulos' : 'Mis cursos';
      if (p) p.textContent = staff() ? 'Organiza módulos, actividades y pruebas de conocimiento, y sigue el avance de tus estudiantes.' : 'Completa las actividades y aprueba la prueba de cada módulo para obtener tu certificado.';
      if (add) { add.onclick = () => F.courseForm(); add.style.display = staff() ? '' : 'none'; }
    }
    const uid = currentUser.id;
    const courses = [...d.courses].sort((a, b) => {
      const ka = staff() ? (a.teacher_id === uid ? 0 : 1) : (d.enrolled.has(a.id) ? 0 : 1);
      const kb = staff() ? (b.teacher_id === uid ? 0 : 1) : (d.enrolled.has(b.id) ? 0 : 1);
      return ka - kb;
    });
    let html = '';
    if (st.migrationMissing) html += `<div class="fsl-banner">⚠️ ${esc(MISSING_MSG)} Hasta entonces no se pueden crear ni rendir pruebas.</div>`;
    if (!courses.length) {
      html += `<div class="panel empty">${staff() ? 'Todavía no hay cursos. Crea el primero con “＋ Agregar curso”.' : 'Todavía no hay cursos disponibles.'}</div>`;
    } else {
      html += courses.map((c) => (staff() ? (c.teacher_id === uid ? teacherCard(c) : staffReadOnlyCard(c)) : studentCard(c))).join('');
    }
    list.innerHTML = html;
    courses.forEach((c) => { if (st.manage.has(c.id) && st.tab[c.id] === 'students') F.loadReport(c.id); });
    if (typeof filterCourseCards === 'function' && document.querySelector('.search')?.value) filterCourseCards();
  }

  // ---------------------------------------------------------------- vista estudiante
  function studentCard(c) {
    const d = st.data;
    const mods = d.mods[c.id] || [];
    if (!d.enrolled.has(c.id)) {
      const nq = mods.filter((m) => d.quiz[m.id]?.published).length;
      return `<article class="panel fsl-course">
        <div class="fsl-course-head"><div><span class="eyebrow">CURSO DISPONIBLE</span><h3>${esc(c.title)}</h3><p>${esc(c.description || 'Curso de Fundación Sin Límites')}</p></div></div>
        <div class="fsl-chips"><span class="badge">${plural(mods.length, 'módulo', 'módulos')}</span>${nq ? `<span class="badge">${plural(nq, 'prueba', 'pruebas')} de conocimiento</span>` : ''}</div>
        ${mods.length ? `<ol class="fsl-syllabus">${mods.map((m) => `<li>${esc(m.title)}</li>`).join('')}</ol>` : '<p class="fsl-note">El pensum se publicará pronto.</p>'}
        <button class="primary" onclick="FSL.enroll('${c.id}',this)">Matricularme</button>
      </article>`;
    }
    const prog = st.progress[c.id] || {};
    if (prog.error) {
      return `<article class="panel fsl-course"><h3>${esc(c.title)}</h3><p class="error-text">${esc(prog.error)}</p></article>`;
    }
    const pm = new Map((prog.modules || []).map((x) => [x.module_id, x]));
    const pct = prog.percent || 0;
    const total = prog.modules_total || 0, ok = prog.modules_completed || 0;
    const cert = prog.certificate_ready
      ? `<div class="fsl-cert ready"><span class="fsl-cert-ico">🎓</span><div><b>¡Aprobaste todos los módulos!</b><small>${prog.certificate_code ? 'Código de verificación ' + esc(prog.certificate_code) : 'Descarga tu certificado con el detalle de los módulos aprobados.'}</small></div><button class="primary" onclick="FSL.certificate('${c.id}',this)">Descargar certificado</button></div>`
      : `<div class="fsl-cert"><span class="fsl-cert-ico">🔒</span><div><b>Certificado del curso</b><small>${total ? `Aprueba ${plural(total - ok, 'módulo más', 'módulos más')} para habilitarlo.` : 'El curso aún no tiene módulos.'}</small></div></div>`;
    return `<article class="panel fsl-course">
      <div class="fsl-course-head">
        ${ring(pct)}
        <div><span class="eyebrow">MATRICULADO</span><h3>${esc(c.title)}</h3><p>${esc(c.description || 'Curso de Fundación Sin Límites')}</p>
          <div class="fsl-chips"><span class="badge">☑ ${ok}/${total} módulos aprobados</span><span class="badge">${prog.items_done || 0}/${prog.items_total || 0} requisitos cumplidos</span></div>
        </div>
      </div>
      ${bar(pct)}
      <h4 class="fsl-h4">Checklist de módulos</h4>
      <div class="fsl-checklist">${mods.length ? mods.map((m, i) => studentModule(m, i, pm.get(m.id) || {})).join('') : '<p class="fsl-note">El pensum todavía no tiene módulos.</p>'}</div>
      ${cert}
    </article>`;
  }

  function studentModule(m, i, s) {
    const d = st.data;
    const acts = d.acts[m.id] || [];
    const ip = s.items_total ? Math.floor((s.items_done * 100) / s.items_total) : 0;
    const state = s.completed ? 'done' : s.items_done > 0 ? 'progress' : 'todo';
    const icon = s.completed ? '✓' : state === 'progress' ? '◐' : '';
    const meta = [];
    if (s.activities_total) meta.push(`${s.activities_done}/${s.activities_total} actividades`);
    if (s.has_quiz) meta.push(s.quiz_passed ? `prueba aprobada (${s.best_score}%)` : 'prueba pendiente');
    if (!s.items_total) meta.push('en preparación');
    return `<details class="fsl-module ${state}" ${st.openModules.has(m.id) ? 'open' : ''} ontoggle="FSL.track('${m.id}',this.open)">
      <summary>
        <span class="fsl-check ${state}" aria-label="${s.completed ? 'Módulo aprobado' : 'Módulo pendiente'}">${icon}</span>
        <span class="fsl-mod-title"><small>Módulo ${i + 1}${s.completed ? ' · Aprobado' : ''}</small><b>${esc(m.title)}</b><em>${meta.join(' · ')}</em></span>
        <span class="fsl-mini">${bar(ip)}<small>${ip}%</small></span>
      </summary>
      <div class="fsl-module-body">
        ${m.description ? `<p class="fsl-desc">${esc(m.description)}</p>` : ''}
        ${materials(m.content_path, m.content_url, 'Material de la clase') ? `<div class="fsl-files">${materials(m.content_path, m.content_url, 'Material de la clase')}</div>` : ''}
        ${acts.length ? `<div class="fsl-acts"><h5>Actividades</h5>${acts.map((a) => {
          const on = d.done.has(a.id);
          return `<label class="fsl-act ${on ? 'on' : ''}"><input type="checkbox" ${on ? 'checked' : ''} onchange="FSL.toggle('${a.id}',this.checked,this)"><span><b>${esc(a.title)}</b>${a.instructions ? `<small>${esc(a.instructions)}</small>` : ''}${materials(a.resource_path, a.resource_url)}</span></label>`;
        }).join('')}</div>` : ''}
        ${quizBlock(m, s)}
        ${!s.items_total ? '<p class="fsl-note">El profesor aún está preparando las actividades y la prueba de este módulo.</p>' : ''}
      </div>
    </details>`;
  }

  function quizBlock(m, s) {
    if (!s.has_quiz) return '';
    if (s.quiz_passed) {
      return `<div class="fsl-quiz passed"><span class="fsl-quiz-ico">🏆</span><div><b>Prueba de conocimiento aprobada</b><small>Nota: ${s.best_score}% · mínimo requerido ${s.passing_score}%</small></div></div>`;
    }
    const pending = s.activities_total - s.activities_done;
    if (pending > 0) {
      return `<div class="fsl-quiz locked"><span class="fsl-quiz-ico">🔒</span><div><b>Prueba de conocimiento</b><small>Completa ${plural(pending, 'actividad', 'actividades')} para habilitarla.</small></div></div>`;
    }
    if (s.max_attempts && s.attempts >= s.max_attempts) {
      return `<div class="fsl-quiz out"><span class="fsl-quiz-ico">⛔</span><div><b>Sin intentos disponibles</b><small>Mejor nota ${s.best_score ?? 0}% (mínimo ${s.passing_score}%). Consulta a tu profesor para habilitar más intentos.</small></div></div>`;
    }
    return `<div class="fsl-quiz ready"><span class="fsl-quiz-ico">📝</span><div><b>Prueba de conocimiento disponible</b><small>Nota mínima ${s.passing_score}% · intentos ${s.attempts}/${s.max_attempts || 'ilimitados'}${s.best_score != null ? ` · mejor nota ${s.best_score}%` : ''}</small></div><button class="primary" onclick="FSL.takeQuiz('${m.id}',this)">${s.attempts ? 'Reintentar prueba' : 'Rendir prueba'}</button></div>`;
  }

  F.track = (mid, open) => { open ? st.openModules.add(mid) : st.openModules.delete(mid); };

  F.enroll = async (cid, btn) => {
    busy(btn, true, 'Matriculando…');
    const { error } = await db().from('enrollments').insert({ course_id: cid, student_id: currentUser.id });
    if (error && error.code !== '23505') { busy(btn, false); toast('No se pudo matricular: ' + error.message, 'err'); return; }
    toast('¡Ya estás matriculado en el curso!');
    await renderCoursesNew();
    if (typeof liveDashboard === 'function') liveDashboard();
  };

  F.toggle = async (aid, checked, el) => {
    if (el) el.disabled = true;
    const uid = currentUser.id;
    const res = checked
      ? await db().from('activity_progress').upsert({ activity_id: aid, student_id: uid, completed: true, completed_at: new Date().toISOString() })
      : await db().from('activity_progress').delete().eq('activity_id', aid).eq('student_id', uid);
    if (res.error) { toast('No se pudo guardar el avance: ' + res.error.message, 'err'); if (el) { el.checked = !checked; el.disabled = false; } return; }
    await renderCoursesNew();
    if (typeof liveDashboard === 'function') liveDashboard();
  };

  // ---------------------------------------------------------------- prueba (estudiante)
  F.takeQuiz = async (mid, btn) => {
    busy(btn, true, 'Abriendo…');
    let q;
    try { q = await rpc('student_get_quiz', { p_module_id: mid }); }
    catch (e) { busy(btn, false); toast(friendly(e), 'err'); return; }
    busy(btn, false);
    if (!q || !q.questions?.length) { toast('La prueba todavía no está lista.', 'err'); return; }
    st.quizTaking = { ...q, module_id: mid };
    const mod = Object.values(st.data.mods).flat().find((m) => m.id === mid);
    const bg = openModal(`
      <div class="fsl-modal-head"><span class="eyebrow">PRUEBA DE CONOCIMIENTO · ${esc(mod?.title || '')}</span><h2>${esc(q.title)}</h2>
      <p>${plural(q.questions.length, 'pregunta', 'preguntas')} · nota mínima ${q.passing_score}% · intento ${q.attempts + 1}${q.max_attempts ? ' de ' + q.max_attempts : ''}</p>
      ${q.instructions ? `<p class="fsl-desc">${esc(q.instructions)}</p>` : ''}</div>
      <div id="fsl-quiz-result"></div>
      <form id="fsl-take" onsubmit="return false">${q.questions.map((x, i) => `
        <fieldset class="fsl-tq" data-id="${x.id}"><legend><span>${i + 1}</span>${esc(x.prompt)}</legend>
        ${x.options.map((o, j) => `<label><input type="radio" name="tq-${x.id}" value="${j}"><span>${esc(o)}</span></label>`).join('')}
        </fieldset>`).join('')}</form>
      <div class="actions" id="fsl-take-actions"><button class="secondary" onclick="FSL.close()">Cancelar</button><button class="primary" onclick="FSL.submitQuiz(this)">Enviar respuestas</button></div>`, 'wide');
    bg.dataset.lock = '1';
  };

  F.submitQuiz = async (btn) => {
    const q = st.quizTaking;
    if (!q) return;
    const answers = {};
    let blank = 0;
    q.questions.forEach((x) => {
      const sel = document.querySelector(`input[name="tq-${x.id}"]:checked`);
      if (sel) answers[x.id] = Number(sel.value); else blank++;
    });
    if (blank && !confirm(`Tienes ${plural(blank, 'pregunta', 'preguntas')} sin responder. ¿Enviar de todos modos?`)) return;
    busy(btn, true, 'Calificando…');
    let r;
    try { r = await rpc('submit_quiz_attempt', { p_quiz_id: q.id, p_answers: answers }); }
    catch (e) { busy(btn, false); toast(friendly(e), 'err'); return; }
    const right = new Map((r.detail || []).map((x) => [x.question_id, x.correct]));
    document.querySelectorAll('#fsl-take fieldset').forEach((fs) => {
      fs.classList.add(right.get(fs.dataset.id) ? 'ok' : 'bad');
      fs.querySelectorAll('input').forEach((i) => (i.disabled = true));
    });
    const left = r.max_attempts ? r.max_attempts - r.attempts : null;
    document.getElementById('fsl-quiz-result').innerHTML = `
      <div class="fsl-result ${r.passed ? 'ok' : 'bad'}">
        <strong>${r.score}%</strong>
        <div><b>${r.passed ? '¡Aprobaste la prueba!' : 'Aún no alcanzas la nota mínima'}</b>
        <small>${r.correct} de ${r.total} respuestas correctas · mínimo ${r.passing_score}%${!r.passed ? (left === null ? ' · puedes volver a intentarlo' : left > 0 ? ` · te ${left === 1 ? 'queda 1 intento' : 'quedan ' + left + ' intentos'}` : ' · no te quedan intentos') : ''}</small>
        ${r.module_completed ? '<small class="fsl-tag">✓ Módulo aprobado</small>' : ''}</div>
      </div>`;
    document.getElementById('fsl-take-actions').innerHTML = '<button class="primary" onclick="FSL.close();renderCourses();renderProfileProgress()">Continuar</button>';
    document.querySelector('#fsl-modal .fsl-modal')?.scrollTo({ top: 0, behavior: 'smooth' });
    delete document.getElementById('fsl-modal').dataset.lock;
    st.quizTaking = null;
    if (typeof liveDashboard === 'function') liveDashboard();
  };

  // ---------------------------------------------------------------- vista docente
  const quizReady = (m) => {
    const q = st.data.quiz[m.id];
    return !!(q && q.published && st.data.qcount[q.id]);
  };

  function staffReadOnlyCard(c) {
    const mods = st.data.mods[c.id] || [];
    return `<article class="panel fsl-course readonly"><div class="fsl-course-head"><div><span class="eyebrow">CURSO DE OTRO DOCENTE</span><h3>${esc(c.title)}</h3><p>${esc(c.description || '')}</p></div></div>
      <div class="fsl-chips"><span class="badge">${plural(mods.length, 'módulo', 'módulos')}</span><span class="badge">${plural(st.data.students[c.id] || 0, 'estudiante', 'estudiantes')}</span></div>
      ${mods.length ? `<ol class="fsl-syllabus">${mods.map((m) => `<li>${esc(m.title)}</li>`).join('')}</ol>` : ''}</article>`;
  }

  function teacherCard(c) {
    const d = st.data;
    const mods = d.mods[c.id] || [];
    const open = st.manage.has(c.id);
    const tab = st.tab[c.id] || 'modules';
    const withQuiz = mods.filter(quizReady).length;
    const empty = mods.filter((m) => !(d.acts[m.id] || []).length && !quizReady(m)).length;
    const noQuiz = mods.length - withQuiz;
    return `<article class="panel fsl-course teacher ${open ? 'managing' : ''}">
      <div class="fsl-course-head"><div><span class="eyebrow">${c.published ? 'PUBLICADO' : 'BORRADOR · NO VISIBLE PARA ESTUDIANTES'}</span><h3>${esc(c.title)}</h3><p>${esc(c.description || 'Sin descripción')}</p>
        <div class="fsl-chips"><span class="badge">${plural(mods.length, 'módulo', 'módulos')}</span><span class="badge">${withQuiz}/${mods.length} con prueba</span><span class="badge">${plural(d.students[c.id] || 0, 'estudiante', 'estudiantes')}</span>
        ${empty ? `<span class="badge warn">⚠ ${plural(empty, 'módulo', 'módulos')} sin requisitos</span>` : noQuiz && mods.length ? `<span class="badge warn">${plural(noQuiz, 'módulo', 'módulos')} sin prueba</span>` : ''}</div></div>
        <div class="fsl-head-actions"><button class="primary" onclick="FSL.toggleManage('${c.id}')">${open ? 'Cerrar gestión' : 'Gestionar curso'}</button><button class="secondary" onclick="FSL.courseForm('${c.id}')">Editar curso</button></div>
      </div>
      ${open ? `<div class="fsl-tabs" role="tablist"><button role="tab" class="${tab === 'modules' ? 'on' : ''}" onclick="FSL.setTab('${c.id}','modules')">Módulos y pruebas</button><button role="tab" class="${tab === 'students' ? 'on' : ''}" onclick="FSL.setTab('${c.id}','students')">Avance de estudiantes</button></div>
        ${tab === 'modules' ? teacherModules(c, mods) : `<div id="fsl-report-${c.id}" class="fsl-report"><p class="fsl-note">Cargando avance…</p></div>`}` : ''}
    </article>`;
  }

  function teacherModules(c, mods) {
    const d = st.data;
    const items = mods.map((m, i) => {
      const acts = d.acts[m.id] || [];
      const q = d.quiz[m.id];
      const qn = q ? d.qcount[q.id] || 0 : 0;
      const ready = quizReady(m);
      return `<div class="fsl-tmod">
        <div class="fsl-tmod-head"><span class="fsl-num">${i + 1}</span><div class="fsl-tmod-title"><b>${esc(m.title)}</b><small>${esc(m.description || 'Sin descripción')}</small></div>
          <div class="fsl-tools">
            <button title="Subir" aria-label="Mover arriba" ${i === 0 ? 'disabled' : ''} onclick="FSL.moveModule('${c.id}','${m.id}',-1)">↑</button>
            <button title="Bajar" aria-label="Mover abajo" ${i === mods.length - 1 ? 'disabled' : ''} onclick="FSL.moveModule('${c.id}','${m.id}',1)">↓</button>
            <button title="Editar módulo" aria-label="Editar módulo" onclick="FSL.moduleForm('${c.id}','${m.id}')">✎</button>
            <button title="Eliminar módulo" aria-label="Eliminar módulo" class="danger" onclick="FSL.deleteModule('${m.id}')">🗑</button>
          </div></div>
        <div class="fsl-tmod-body">
          <div class="fsl-row"><span class="fsl-label">Material</span><div class="fsl-files">${materials(m.content_path, m.content_url, 'Ver material') || '<small class="fsl-muted">Sin material adjunto</small>'}<button class="link" onclick="FSL.moduleForm('${c.id}','${m.id}')">${m.content_path ? 'Reemplazar' : 'Subir material'}</button></div></div>
          <div class="fsl-row fsl-row-top"><span class="fsl-label">Actividades<small>checklist del estudiante</small></span><div class="fsl-tacts">
            ${acts.length ? acts.map((a) => `<div class="fsl-tact"><span>☐</span><div><b>${esc(a.title)}</b>${a.instructions ? `<small>${esc(a.instructions)}</small>` : ''}<div class="fsl-files">${materials(a.resource_path, a.resource_url)}</div></div>
              <div class="fsl-tools"><button title="Editar" aria-label="Editar actividad" onclick="FSL.activityForm('${m.id}','${a.id}')">✎</button><button title="Eliminar" aria-label="Eliminar actividad" class="danger" onclick="FSL.deleteActivity('${a.id}')">🗑</button></div></div>`).join('') : '<small class="fsl-muted">Sin actividades.</small>'}
            <button class="link" onclick="FSL.activityForm('${m.id}')">＋ Agregar actividad</button></div></div>
          <div class="fsl-row"><span class="fsl-label">Prueba</span><div class="fsl-tquiz ${ready ? 'ok' : 'warn'}">
            ${q ? `<span>${ready ? '✓' : '⚠'} ${esc(q.title)} · ${plural(qn, 'pregunta', 'preguntas')} · aprueba con ${q.passing_score}% · ${q.max_attempts ? plural(q.max_attempts, 'intento', 'intentos') : 'intentos ilimitados'}${q.published ? '' : ' · <b>no publicada</b>'}</span><button class="secondary" onclick="FSL.quizEditor('${m.id}')">Editar prueba</button>`
              : `<span>⚠ Este módulo no tiene prueba de conocimiento.</span><button class="primary" onclick="FSL.quizEditor('${m.id}')">＋ Crear prueba</button>`}
          </div></div>
          ${!acts.length && !ready ? '<p class="fsl-warn">Sin actividades ni prueba, los estudiantes no podrán aprobar este módulo ni obtener el certificado.</p>' : ''}
        </div></div>`;
    }).join('');
    return `<div class="fsl-tmods">${items || '<p class="fsl-note">Este curso aún no tiene módulos. Agrega el primero.</p>'}
      <button class="primary fsl-add" onclick="FSL.moduleForm('${c.id}')">＋ Agregar módulo</button></div>`;
  }

  F.toggleManage = (cid) => { st.manage.has(cid) ? st.manage.delete(cid) : st.manage.add(cid); paint(); };
  F.setTab = (cid, t) => { st.tab[cid] = t; paint(); };

  F.loadReport = async (cid) => {
    const box = document.getElementById('fsl-report-' + cid);
    if (!box) return;
    let rows;
    try { rows = await rpc('teacher_course_report', { p_course_id: cid }); }
    catch (e) { box.innerHTML = `<p class="error-text">${esc(friendly(e))}</p>`; return; }
    const mods = st.data.mods[cid] || [];
    if (!rows?.length) { box.innerHTML = '<div class="empty">Aún no hay estudiantes matriculados en este curso.</div>'; return; }
    const pctOf = (r) => {
      const t = r.modules.reduce((a, m) => a + m.items_total, 0), dn = r.modules.reduce((a, m) => a + m.items_done, 0);
      return t ? Math.floor((dn * 100) / t) : 0;
    };
    const avg = Math.round(rows.reduce((a, r) => a + pctOf(r), 0) / rows.length);
    const certs = rows.filter((r) => r.certificate_code).length;
    const finished = rows.filter((r) => r.modules.length && r.modules.every((m) => m.completed)).length;
    box.innerHTML = `<div class="fsl-report-stats"><div><strong>${rows.length}</strong><small>estudiantes</small></div><div><strong>${avg}%</strong><small>avance promedio</small></div><div><strong>${finished}</strong><small>completaron el curso</small></div><div><strong>${certs}</strong><small>certificados emitidos</small></div></div>
      <div class="fsl-table-wrap"><table class="fsl-table"><thead><tr><th>Estudiante</th><th>Avance</th>${mods.map((m, i) => `<th title="${esc(m.title)}">M${i + 1}</th>`).join('')}<th>Certificado</th></tr></thead><tbody>
      ${rows.map((r) => {
        const p = pctOf(r);
        const by = new Map(r.modules.map((m) => [m.module_id, m]));
        return `<tr><td><b>${esc(r.name)}</b><small>Desde ${fmtDate(r.enrolled_at)}</small></td><td class="fsl-td-prog">${bar(p)}<small>${p}% · ${r.modules.filter((m) => m.completed).length}/${r.modules.length}</small></td>
          ${mods.map((m) => {
            const s = by.get(m.id) || {};
            const tip = `${m.title}: ${s.activities_done || 0}/${s.activities_total || 0} actividades${s.has_quiz ? ` · prueba ${s.quiz_passed ? 'aprobada' : 'pendiente'}${s.best_score != null ? ' (' + s.best_score + '%, ' + s.attempts + ' intento' + (s.attempts === 1 ? '' : 's') + ')' : ''}` : ''}`;
            return `<td class="fsl-cell ${s.completed ? 'ok' : s.items_done ? 'mid' : ''}" title="${esc(tip)}">${s.completed ? '✓' : s.items_done ? '◐' : '·'}${s.best_score != null ? `<small>${s.best_score}%</small>` : ''}</td>`;
          }).join('')}
          <td>${r.certificate_code ? `<span class="badge">${esc(r.certificate_code)}</span>` : '<small class="fsl-muted">—</small>'}</td></tr>`;
      }).join('')}</tbody></table></div>
      <p class="fsl-note">✓ módulo aprobado · ◐ en progreso · · sin iniciar. Pasa el cursor sobre una celda para ver el detalle. Para dar más intentos, sube el número de intentos permitidos en la prueba.</p>`;
  };

  // ---------------------------------------------------------------- formularios: curso
  F.courseForm = (cid) => {
    const c = cid ? st.data?.courses.find((x) => x.id === cid) : null;
    openModal(`<div class="fsl-modal-head"><h2>${c ? 'Editar curso' : 'Nuevo curso'}</h2><p>Los estudiantes ven los cursos publicados y pueden matricularse.</p></div>
      <label class="field" for="fsl-c-title">Nombre del curso</label><input class="fsl-input" id="fsl-c-title" maxlength="160" value="${esc(c?.title || '')}" placeholder="Ej. Herramientas digitales para todos">
      <label class="field" for="fsl-c-desc">Descripción</label><textarea class="fsl-input" id="fsl-c-desc" rows="3" placeholder="Objetivo del curso y a quién va dirigido">${esc(c?.description || '')}</textarea>
      <label class="fsl-switch"><input type="checkbox" id="fsl-c-pub" ${!c || c.published ? 'checked' : ''}> Publicado (visible para estudiantes)</label>
      <div class="actions">${c ? `<button class="secondary danger" style="margin-right:auto" onclick="FSL.deleteCourse('${c.id}')">Eliminar curso</button>` : ''}<button class="secondary" onclick="FSL.close()">Cancelar</button><button class="primary" onclick="FSL.saveCourse(${c ? `'${c.id}'` : 'null'},this)">Guardar</button></div>`);
  };
  F.saveCourse = async (cid, btn) => {
    const title = document.getElementById('fsl-c-title').value.trim();
    const description = document.getElementById('fsl-c-desc').value.trim();
    const published = document.getElementById('fsl-c-pub').checked;
    if (title.length < 3) { toast('Escribe un nombre de curso (mínimo 3 caracteres).', 'err'); return; }
    busy(btn, true);
    const res = cid
      ? await db().from('courses').update({ title, description, published }).eq('id', cid)
      : await db().from('courses').insert({ teacher_id: currentUser.id, title, description, published }).select('id').single();
    busy(btn, false);
    if (res.error) { toast('No se pudo guardar el curso: ' + res.error.message, 'err'); return; }
    if (!cid && res.data?.id) st.manage.add(res.data.id);
    F.close();
    toast(cid ? 'Curso actualizado.' : 'Curso creado. Ahora agrega sus módulos.');
    await renderCoursesNew();
    if (typeof liveDashboard === 'function') liveDashboard();
  };
  F.deleteCourse = async (cid) => {
    const c = st.data.courses.find((x) => x.id === cid);
    if (!confirm(`¿Eliminar el curso “${c?.title}”?\n\nSe borrarán sus módulos, actividades, pruebas, tareas, matrículas y el avance de los estudiantes. Esta acción no se puede deshacer.`)) return;
    const { error } = await db().from('courses').delete().eq('id', cid);
    if (error) { toast('No se pudo eliminar: ' + error.message, 'err'); return; }
    F.close();
    toast('Curso eliminado.');
    await renderCoursesNew();
    if (typeof liveDashboard === 'function') liveDashboard();
  };

  // ---------------------------------------------------------------- formularios: módulo
  F.moduleForm = (cid, mid) => {
    const m = mid ? (st.data.mods[cid] || []).find((x) => x.id === mid) : null;
    const link = m && isHttp(m.content_url) && !isSigned(m.content_url) ? m.content_url : '';
    openModal(`<div class="fsl-modal-head"><h2>${m ? 'Editar módulo' : 'Nuevo módulo'}</h2><p>Cada módulo tiene su material, actividades (checklist) y una prueba de conocimiento al final.</p></div>
      <label class="field" for="fsl-m-title">Nombre del módulo</label><input class="fsl-input" id="fsl-m-title" maxlength="160" value="${esc(m?.title || '')}" placeholder="Ej. Módulo 1: Introducción">
      <label class="field" for="fsl-m-desc">Contenido / objetivos</label><textarea class="fsl-input" id="fsl-m-desc" rows="4" placeholder="Temas que se estudian en este módulo">${esc(m?.description || '')}</textarea>
      <label class="field" for="fsl-m-link">Enlace externo (opcional)</label><input class="fsl-input" id="fsl-m-link" type="url" value="${esc(link)}" placeholder="https://… (video de YouTube, Drive, etc.)">
      <label class="field" for="fsl-m-file">Archivo del módulo (opcional · PDF, video, Word, PowerPoint, Excel · máx. 100 MB)</label>
      ${m?.content_path ? `<p class="fsl-note">Archivo actual: ${esc(m.content_path.split('/').pop())}. Si eliges otro, lo reemplaza.</p>` : ''}
      <input class="fsl-input" id="fsl-m-file" type="file" accept="video/*,application/pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.csv,.txt,.zip,image/*">
      <div class="actions"><button class="secondary" onclick="FSL.close()">Cancelar</button><button class="primary" onclick="FSL.saveModule('${cid}',${m ? `'${m.id}'` : 'null'},this)">Guardar módulo</button></div>`);
  };
  F.saveModule = async (cid, mid, btn) => {
    const title = document.getElementById('fsl-m-title').value.trim();
    const description = document.getElementById('fsl-m-desc').value.trim();
    const link = document.getElementById('fsl-m-link').value.trim();
    const file = document.getElementById('fsl-m-file').files[0];
    if (!title) { toast('Escribe el nombre del módulo.', 'err'); return; }
    if (link && !isHttp(link)) { toast('El enlace debe comenzar con https:// o http://', 'err'); return; }
    if (file && file.size > 100 * 1024 * 1024) { toast('El archivo supera 100 MB.', 'err'); return; }
    busy(btn, true, file ? 'Subiendo…' : 'Guardando…');
    let id = mid;
    if (mid) {
      const { error } = await db().from('modules').update({ title, description, content_url: link || null }).eq('id', mid);
      if (error) { busy(btn, false); toast('No se pudo guardar: ' + error.message, 'err'); return; }
    } else {
      const mods = st.data.mods[cid] || [];
      const position = mods.reduce((a, m) => Math.max(a, m.position || 0), 0) + 1;
      const { data, error } = await db().from('modules').insert({ course_id: cid, title, description, content_url: link || null, position }).select('id').single();
      if (error) { busy(btn, false); toast('No se pudo crear el módulo: ' + error.message, 'err'); return; }
      id = data.id;
    }
    if (file) {
      try {
        const path = `materials/${cid}/${id}/${Date.now()}-${safeFile(file.name)}`;
        await uploadCourseFile(path, file);
        const { error } = await db().from('modules').update({ content_path: path }).eq('id', id);
        if (error) throw error;
      } catch (e) { toast('El módulo se guardó, pero el archivo no se pudo subir: ' + e.message, 'err'); }
    }
    busy(btn, false);
    F.close();
    st.manage.add(cid);
    toast(mid ? 'Módulo actualizado.' : 'Módulo creado. Agrega sus actividades y su prueba.');
    await renderCoursesNew();
    if (typeof liveDashboard === 'function') liveDashboard();
  };
  F.deleteModule = async (mid) => {
    const m = Object.values(st.data.mods).flat().find((x) => x.id === mid);
    if (!confirm(`¿Eliminar el módulo “${m?.title}”?\n\nSe borrarán sus actividades, su prueba y el avance de los estudiantes en este módulo. No se puede deshacer.`)) return;
    const { error } = await db().from('modules').delete().eq('id', mid);
    if (error) { toast('No se pudo eliminar: ' + error.message, 'err'); return; }
    toast('Módulo eliminado.');
    await renderCoursesNew();
  };
  F.moveModule = async (cid, mid, dir) => {
    const mods = [...(st.data.mods[cid] || [])];
    const i = mods.findIndex((m) => m.id === mid), j = i + dir;
    if (i < 0 || j < 0 || j >= mods.length) return;
    [mods[i], mods[j]] = [mods[j], mods[i]];
    const changes = mods.map((m, k) => ({ id: m.id, position: k + 1, old: m.position })).filter((x) => x.position !== x.old);
    const results = await Promise.all(changes.map((x) => db().from('modules').update({ position: x.position }).eq('id', x.id)));
    const err = results.find((r) => r.error);
    if (err) toast('No se pudo reordenar: ' + err.error.message, 'err');
    await renderCoursesNew();
  };

  // ---------------------------------------------------------------- formularios: actividad
  F.activityForm = (mid, aid) => {
    const a = aid ? (st.data.acts[mid] || []).find((x) => x.id === aid) : null;
    const link = a && isHttp(a.resource_url) && !isSigned(a.resource_url) ? a.resource_url : '';
    openModal(`<div class="fsl-modal-head"><h2>${a ? 'Editar actividad' : 'Nueva actividad'}</h2><p>El estudiante la marcará en su checklist al cumplirla. La prueba del módulo se habilita cuando todas las actividades están marcadas.</p></div>
      <label class="field" for="fsl-a-title">Actividad</label><input class="fsl-input" id="fsl-a-title" maxlength="200" value="${esc(a?.title || '')}" placeholder="Ej. Ver el video de la clase">
      <label class="field" for="fsl-a-ins">Instrucciones</label><textarea class="fsl-input" id="fsl-a-ins" rows="3" placeholder="Qué debe hacer el estudiante para cumplirla">${esc(a?.instructions || '')}</textarea>
      <label class="field" for="fsl-a-link">Enlace (opcional)</label><input class="fsl-input" id="fsl-a-link" type="url" value="${esc(link)}" placeholder="https://…">
      <label class="field" for="fsl-a-file">Archivo de apoyo (opcional)</label>
      ${a?.resource_path ? `<p class="fsl-note">Archivo actual: ${esc(a.resource_path.split('/').pop())}. Si eliges otro, lo reemplaza.</p>` : ''}
      <input class="fsl-input" id="fsl-a-file" type="file" accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.txt,.zip,video/*,image/*">
      <div class="actions"><button class="secondary" onclick="FSL.close()">Cancelar</button><button class="primary" onclick="FSL.saveActivity('${mid}',${a ? `'${a.id}'` : 'null'},this)">Guardar actividad</button></div>`);
  };
  F.saveActivity = async (mid, aid, btn) => {
    const title = document.getElementById('fsl-a-title').value.trim();
    const instructions = document.getElementById('fsl-a-ins').value.trim();
    const link = document.getElementById('fsl-a-link').value.trim();
    const file = document.getElementById('fsl-a-file').files[0];
    if (!title) { toast('Escribe el nombre de la actividad.', 'err'); return; }
    if (link && !isHttp(link)) { toast('El enlace debe comenzar con https:// o http://', 'err'); return; }
    if (file && file.size > 100 * 1024 * 1024) { toast('El archivo supera 100 MB.', 'err'); return; }
    const mod = Object.values(st.data.mods).flat().find((m) => m.id === mid);
    busy(btn, true, file ? 'Subiendo…' : 'Guardando…');
    let id = aid;
    if (aid) {
      const { error } = await db().from('module_activities').update({ title, instructions, resource_url: link || null }).eq('id', aid);
      if (error) { busy(btn, false); toast('No se pudo guardar: ' + error.message, 'err'); return; }
    } else {
      const acts = st.data.acts[mid] || [];
      const position = acts.reduce((a, x) => Math.max(a, x.position || 0), 0) + 1;
      const { data, error } = await db().from('module_activities').insert({ module_id: mid, title, instructions, resource_url: link || null, position }).select('id').single();
      if (error) { busy(btn, false); toast('No se pudo crear la actividad: ' + error.message, 'err'); return; }
      id = data.id;
    }
    if (file && mod) {
      try {
        const path = `materials/${mod.course_id}/${mid}/${id}/${Date.now()}-${safeFile(file.name)}`;
        await uploadCourseFile(path, file);
        const { error } = await db().from('module_activities').update({ resource_path: path }).eq('id', id);
        if (error) throw error;
      } catch (e) { toast('La actividad se guardó, pero el archivo no se pudo subir: ' + e.message, 'err'); }
    }
    busy(btn, false);
    F.close();
    toast(aid ? 'Actividad actualizada.' : 'Actividad agregada.');
    await renderCoursesNew();
  };
  F.deleteActivity = async (aid) => {
    const a = Object.values(st.data.acts).flat().find((x) => x.id === aid);
    if (!confirm(`¿Eliminar la actividad “${a?.title}”? Se borrará también el registro de quienes la marcaron.`)) return;
    const { error } = await db().from('module_activities').delete().eq('id', aid);
    if (error) { toast('No se pudo eliminar: ' + error.message, 'err'); return; }
    toast('Actividad eliminada.');
    await renderCoursesNew();
  };

  // ---------------------------------------------------------------- editor de pruebas (docente)
  const blankQuestion = () => ({ prompt: '', options: ['', '', ''], correct_index: null });

  F.quizEditor = async (mid) => {
    if (st.migrationMissing) { toast(MISSING_MSG, 'err'); return; }
    const mod = Object.values(st.data.mods).flat().find((m) => m.id === mid);
    let q = null;
    try { q = await rpc('teacher_get_quiz', { p_module_id: mid }); }
    catch (e) { toast(friendly(e), 'err'); return; }
    st.quizDraft = {
      module_id: mid,
      exists: !!q,
      attempts_count: q?.attempts_count || 0,
      title: q?.title || `Prueba de conocimiento · ${mod?.title || ''}`.slice(0, 160),
      instructions: q?.instructions || '',
      passing_score: q?.passing_score ?? 70,
      max_attempts: q ? q.max_attempts : 3,
      published: q ? q.published : true,
      questions: q?.questions?.length ? q.questions.map((x) => ({ prompt: x.prompt, options: [...x.options], correct_index: x.correct_index })) : [blankQuestion()],
    };
    const dft = st.quizDraft;
    const bg = openModal(`<div class="fsl-modal-head"><span class="eyebrow">MÓDULO · ${esc(mod?.title || '')}</span><h2>${dft.exists ? 'Editar prueba de conocimiento' : 'Nueva prueba de conocimiento'}</h2>
      <p>Preguntas de opción múltiple basadas en el contenido del módulo. El sistema califica automáticamente y nunca muestra la respuesta correcta al estudiante.</p>
      ${dft.attempts_count ? `<p class="fsl-warn">Ya hay ${plural(dft.attempts_count, 'intento registrado', 'intentos registrados')}. Los cambios aplican a los próximos intentos; las notas anteriores se conservan.</p>` : ''}</div>
      <div class="fsl-grid">
        <div class="span2"><label class="field" for="fsl-q-title">Título</label><input class="fsl-input" id="fsl-q-title" maxlength="160" value="${esc(dft.title)}"></div>
        <div><label class="field" for="fsl-q-pass">Nota mínima para aprobar (%)</label><input class="fsl-input" id="fsl-q-pass" type="number" min="1" max="100" value="${dft.passing_score}"></div>
        <div><label class="field" for="fsl-q-max">Intentos permitidos</label><input class="fsl-input" id="fsl-q-max" type="number" min="1" max="20" value="${dft.max_attempts ?? ''}" placeholder="Vacío = ilimitados"></div>
        <div class="span2"><label class="field" for="fsl-q-ins">Instrucciones para el estudiante (opcional)</label><textarea class="fsl-input" id="fsl-q-ins" rows="2">${esc(dft.instructions)}</textarea></div>
        <label class="fsl-switch span2"><input type="checkbox" id="fsl-q-pub" ${dft.published ? 'checked' : ''}> Publicada (los estudiantes pueden rendirla)</label>
      </div>
      <h4 class="fsl-h4">Preguntas</h4>
      <div id="fsl-qlist"></div>
      <button class="secondary" onclick="FSL.qAdd()">＋ Agregar pregunta</button>
      <div class="actions">${dft.exists ? `<button class="secondary danger" style="margin-right:auto" onclick="FSL.deleteQuiz('${mid}')">Eliminar prueba</button>` : ''}<button class="secondary" onclick="FSL.close()">Cancelar</button><button class="primary" onclick="FSL.saveQuiz(this)">Guardar prueba</button></div>`, 'wide');
    bg.dataset.lock = '1';
    paintQuestions();
  };

  function paintQuestions() {
    const box = document.getElementById('fsl-qlist');
    if (!box) return;
    box.innerHTML = st.quizDraft.questions.map((q, i) => `
      <div class="fsl-q" data-i="${i}">
        <div class="fsl-q-head"><b>Pregunta ${i + 1}</b><button class="link danger" onclick="FSL.qRemove(${i})" ${st.quizDraft.questions.length <= 1 ? 'disabled' : ''}>Quitar</button></div>
        <textarea class="fsl-input fsl-q-prompt" rows="2" placeholder="Escribe la pregunta">${esc(q.prompt)}</textarea>
        <div class="fsl-opts">${q.options.map((o, j) => `
          <div class="fsl-opt ${q.correct_index === j ? 'correct' : ''}">
            <input type="radio" name="fsl-correct-${i}" value="${j}" ${q.correct_index === j ? 'checked' : ''} aria-label="Marcar opción ${j + 1} como correcta" onchange="FSL.qCollect();FSL.qPaint()">
            <input class="fsl-input fsl-opt-text" value="${esc(o)}" placeholder="Opción ${j + 1}">
            <button class="fsl-x" title="Quitar opción" aria-label="Quitar opción" onclick="FSL.optRemove(${i},${j})" ${q.options.length <= 2 ? 'disabled' : ''}>✕</button>
          </div>`).join('')}</div>
        <div class="fsl-q-foot"><button class="link" onclick="FSL.optAdd(${i})" ${q.options.length >= 6 ? 'disabled' : ''}>＋ Opción</button><button class="link" onclick="FSL.qTrueFalse(${i})">Verdadero / Falso</button><small>${q.correct_index == null ? '⚠ Marca el círculo de la respuesta correcta.' : '✓ Respuesta correcta marcada.'}</small></div>
      </div>`).join('');
  }
  function collect() {
    const d = st.quizDraft;
    if (!d || !document.getElementById('fsl-qlist')) return;
    d.title = document.getElementById('fsl-q-title').value;
    d.instructions = document.getElementById('fsl-q-ins').value;
    d.passing_score = document.getElementById('fsl-q-pass').value;
    d.max_attempts = document.getElementById('fsl-q-max').value;
    d.published = document.getElementById('fsl-q-pub').checked;
    document.querySelectorAll('#fsl-qlist .fsl-q').forEach((el) => {
      const i = Number(el.dataset.i), q = d.questions[i];
      q.prompt = el.querySelector('.fsl-q-prompt').value;
      q.options = [...el.querySelectorAll('.fsl-opt-text')].map((x) => x.value);
      const sel = el.querySelector(`input[name="fsl-correct-${i}"]:checked`);
      q.correct_index = sel ? Number(sel.value) : null;
    });
  }
  F.qCollect = collect;
  F.qPaint = paintQuestions;
  F.qAdd = () => { collect(); st.quizDraft.questions.push(blankQuestion()); paintQuestions(); document.querySelector('#fsl-qlist .fsl-q:last-child .fsl-q-prompt')?.focus(); };
  F.qRemove = (i) => { collect(); st.quizDraft.questions.splice(i, 1); paintQuestions(); };
  F.optAdd = (i) => { collect(); const q = st.quizDraft.questions[i]; if (q.options.length < 6) q.options.push(''); paintQuestions(); };
  F.optRemove = (i, j) => {
    collect();
    const q = st.quizDraft.questions[i];
    if (q.options.length <= 2) return;
    q.options.splice(j, 1);
    if (q.correct_index === j) q.correct_index = null; else if (q.correct_index > j) q.correct_index--;
    paintQuestions();
  };
  F.qTrueFalse = (i) => { collect(); const q = st.quizDraft.questions[i]; q.options = ['Verdadero', 'Falso']; if (q.correct_index > 1) q.correct_index = null; paintQuestions(); };

  F.saveQuiz = async (btn) => {
    collect();
    const d = st.quizDraft;
    const pass = Number(d.passing_score);
    const max = String(d.max_attempts).trim() === '' ? null : Number(d.max_attempts);
    if (!Number.isInteger(pass) || pass < 1 || pass > 100) { toast('La nota mínima debe ser un número entero entre 1 y 100.', 'err'); return; }
    if (max !== null && (!Number.isInteger(max) || max < 1 || max > 20)) { toast('Los intentos deben estar entre 1 y 20, o vacío para ilimitados.', 'err'); return; }
    for (let i = 0; i < d.questions.length; i++) {
      const q = d.questions[i];
      if (!q.prompt.trim()) { toast(`Escribe el enunciado de la pregunta ${i + 1}.`, 'err'); return; }
      if (q.options.some((o) => !o.trim())) { toast(`La pregunta ${i + 1} tiene opciones vacías: complétalas o quítalas.`, 'err'); return; }
      if (q.correct_index == null) { toast(`Marca la respuesta correcta de la pregunta ${i + 1}.`, 'err'); return; }
    }
    busy(btn, true);
    try {
      await rpc('teacher_save_quiz', {
        p_module_id: d.module_id,
        p_quiz: {
          title: d.title.trim(), instructions: d.instructions.trim(), passing_score: pass, max_attempts: max, published: d.published,
          questions: d.questions.map((q) => ({ prompt: q.prompt.trim(), options: q.options.map((o) => o.trim()), correct_index: q.correct_index, points: 1 })),
        },
      });
    } catch (e) { busy(btn, false); toast(friendly(e), 'err'); return; }
    F.close();
    toast('Prueba guardada.');
    await renderCoursesNew();
  };
  F.deleteQuiz = async (mid) => {
    if (!confirm('¿Eliminar esta prueba? Se borrarán también los intentos y notas de los estudiantes. No se puede deshacer.')) return;
    try { await rpc('teacher_delete_quiz', { p_module_id: mid }); }
    catch (e) { toast(friendly(e), 'err'); return; }
    F.close();
    toast('Prueba eliminada.');
    await renderCoursesNew();
  };

  // ---------------------------------------------------------------- certificado PDF
  let logoCache;
  async function loadLogo() {
    if (logoCache !== undefined) return logoCache;
    try {
      const img = new Image();
      img.src = 'fundacion-sin-limites-logo.png';
      await img.decode();
      // Reduce el logo (≈ 300 px de alto) para que el PDF pese poco
      const scale = Math.min(1, 300 / img.naturalHeight);
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.naturalWidth * scale); cv.height = Math.round(img.naturalHeight * scale);
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fafcf8'; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      logoCache = { data: cv.toDataURL('image/jpeg', 0.92), ratio: img.naturalWidth / img.naturalHeight };
    } catch { logoCache = null; }
    return logoCache;
  }

  F.certificate = async (cid, btn) => {
    if (!window.jspdf?.jsPDF) { toast('No se cargó el generador de PDF. Revisa tu conexión a internet.', 'err'); return; }
    busy(btn, true, 'Generando…');
    let c;
    try { c = await rpc('issue_course_certificate', { p_course_id: cid }); }
    catch (e) { busy(btn, false); toast(friendly(e), 'err'); return; }
    try { await buildCertificate(c); }
    catch (e) { toast('No se pudo generar el PDF: ' + e.message, 'err'); }
    busy(btn, false);
    if (document.getElementById('cursos')?.classList.contains('show')) renderCoursesNew();
  };

  async function buildCertificate(c) {
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
    const W = 297, H = 210, CX = W / 2;
    const green = [24, 116, 93], ink = [30, 48, 42], muted = [105, 120, 112], blue = [33, 79, 155];
    const mods = c.modules || [];
    const frame = () => {
      pdf.setFillColor(250, 252, 248); pdf.rect(0, 0, W, H, 'F');
      pdf.setDrawColor(...green); pdf.setLineWidth(1.4); pdf.rect(8, 8, W - 16, H - 16);
      pdf.setDrawColor(164, 214, 104); pdf.setLineWidth(0.5); pdf.rect(11.5, 11.5, W - 23, H - 23);
      pdf.setFillColor(...blue); pdf.triangle(8, 8, 38, 8, 8, 38, 'F');
      pdf.setFillColor(130, 201, 80); pdf.triangle(W - 8, H - 8, W - 38, H - 8, W - 8, H - 38, 'F');
    };
    const table = (rows, y, startIndex = 0) => {
      const x0 = 38, x1 = W - 38, cols = [x0, x0 + 12, x1 - 70, x1 - 38];
      pdf.setFillColor(...green); pdf.rect(x0, y - 5, x1 - x0, 7, 'F');
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(9); pdf.setTextColor(255, 255, 255);
      pdf.text('N°', cols[0] + 3, y); pdf.text('Módulo aprobado', cols[1] + 2, y); pdf.text('Prueba', cols[2] + 2, y); pdf.text('Aprobado el', cols[3] + 2, y);
      y += 7;
      pdf.setFont('helvetica', 'normal'); pdf.setTextColor(...ink);
      rows.forEach((m, k) => {
        if (k % 2 === 0) { pdf.setFillColor(238, 246, 240); pdf.rect(x0, y - 4.6, x1 - x0, 6.6, 'F'); }
        const title = pdf.splitTextToSize(m.title || '', cols[2] - cols[1] - 4)[0];
        pdf.text(String(startIndex + k + 1), cols[0] + 3, y);
        pdf.text(title, cols[1] + 2, y);
        pdf.text(m.score != null ? `${m.score}%` : 'Sin prueba', cols[2] + 2, y);
        pdf.text(m.completed_at ? new Date(m.completed_at).toLocaleDateString('es-EC') : '—', cols[3] + 2, y);
        y += 6.6;
      });
      return y;
    };

    frame();
    const logo = await loadLogo();
    if (logo) { const h = 20, w = Math.min(h * logo.ratio, 60); pdf.addImage(logo.data, 'JPEG', CX - w / 2, 15, w, h); }
    pdf.setTextColor(...green); pdf.setFont('helvetica', 'bold'); pdf.setFontSize(11);
    pdf.text('FUNDACIÓN SIN LÍMITES', CX, 42, { align: 'center', charSpace: 1.2 });
    pdf.setTextColor(...ink); pdf.setFont('times', 'bold'); pdf.setFontSize(27);
    pdf.text('CERTIFICADO DE APROBACIÓN', CX, 55, { align: 'center' });
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11); pdf.setTextColor(...muted);
    pdf.text('Se otorga el presente certificado a', CX, 66, { align: 'center' });
    pdf.setFont('times', 'bolditalic'); pdf.setFontSize(25); pdf.setTextColor(...blue);
    pdf.text(c.student_name || 'Estudiante', CX, 79, { align: 'center' });
    pdf.setDrawColor(...green); pdf.setLineWidth(0.4); pdf.line(CX - 75, 82.5, CX + 75, 82.5);
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(11); pdf.setTextColor(...muted);
    pdf.text(`por haber completado y aprobado ${mods.length === 1 ? 'el módulo' : `los ${mods.length} módulos`} del curso`, CX, 90, { align: 'center' });
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(15); pdf.setTextColor(...ink);
    const courseLines = pdf.splitTextToSize(c.course_title || 'Curso', 220).slice(0, 2);
    pdf.text(courseLines, CX, 98, { align: 'center' });
    let y = 98 + courseLines.length * 6.5 + 4;

    const fitsOnFirstPage = mods.length <= 6;
    if (fitsOnFirstPage) y = table(mods, y + 2);
    else {
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10); pdf.setTextColor(...muted);
      pdf.text(`El detalle de los ${mods.length} módulos aprobados y sus calificaciones consta en la página 2.`, CX, y + 4, { align: 'center' });
    }

    // Pie: firmas, promedio y código
    const fy = 178;
    pdf.setDrawColor(...ink); pdf.setLineWidth(0.3);
    pdf.line(45, fy, 115, fy); pdf.line(W - 115, fy, W - 45, fy);
    pdf.setFont('helvetica', 'bold'); pdf.setFontSize(10); pdf.setTextColor(...ink);
    pdf.text(c.teacher_name || 'Docente del curso', 80, fy + 5, { align: 'center' });
    pdf.text('Fundación Sin Límites', W - 80, fy + 5, { align: 'center' });
    pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8.5); pdf.setTextColor(...muted);
    pdf.text(c.teacher_title ? `${c.teacher_title} · Docente del curso` : 'Docente del curso', 80, fy + 9.5, { align: 'center' });
    pdf.text('Coordinación académica', W - 80, fy + 9.5, { align: 'center' });
    if (c.final_score != null) {
      pdf.setFont('helvetica', 'bold'); pdf.setFontSize(18); pdf.setTextColor(...green);
      pdf.text(`${c.final_score}%`, CX, fy - 1, { align: 'center' });
      pdf.setFont('helvetica', 'normal'); pdf.setFontSize(8); pdf.setTextColor(...muted);
      pdf.text('Promedio de las pruebas', CX, fy + 4, { align: 'center' });
    }
    pdf.setFontSize(8.5); pdf.setTextColor(...muted);
    pdf.text(`Emitido el ${fmtDate(c.issued_at)}  ·  Código de verificación: ${c.code}`, CX, H - 15, { align: 'center' });

    if (!fitsOnFirstPage) {
      let page = 0;
      for (let k = 0; k < mods.length; k += 20) {
        pdf.addPage(); page++; frame();
        pdf.setFont('helvetica', 'bold'); pdf.setFontSize(14); pdf.setTextColor(...ink);
        pdf.text('Detalle de módulos aprobados', CX, 26, { align: 'center' });
        pdf.setFont('helvetica', 'normal'); pdf.setFontSize(10); pdf.setTextColor(...muted);
        pdf.text(`${c.student_name} · ${c.course_title}`, CX, 33, { align: 'center', maxWidth: 220 });
        table(mods.slice(k, k + 20), 45, k);
        pdf.setFontSize(8.5);
        pdf.text(`Código de verificación: ${c.code}${page > 1 ? ' · continuación' : ''}`, CX, H - 15, { align: 'center' });
      }
    }
    pdf.save(`Certificado-${safeFile(c.course_title || 'curso')}-${c.code}.pdf`);
  }

  // ---------------------------------------------------------------- Mi perfil: avance y certificados
  async function renderProfileProgressNew() {
    const box = document.getElementById('profile-progress');
    if (!box || !currentUser || !db()) return;
    document.getElementById('student-certificates')?.remove();
    if (staff()) {
      box.innerHTML = `<h3>Mis cursos como docente</h3><p>Gestiona módulos, actividades y pruebas, y revisa el avance de tus estudiantes desde <button class="link" onclick="showPage('cursos')">Cursos y módulos →</button></p>`;
      return;
    }
    box.innerHTML = '<h3>Mi avance y certificados</h3><p class="fsl-note">Cargando progreso…</p>';
    const { data: en, error } = await db().from('enrollments').select('course_id,courses(id,title)').eq('student_id', currentUser.id);
    if (error) { box.innerHTML = `<h3>Mi avance y certificados</h3><p class="error-text">${esc(error.message)}</p>`; return; }
    const courses = (en || []).map((e) => e.courses).filter(Boolean);
    if (!courses.length) { box.innerHTML = '<h3>Mi avance y certificados</h3><p>Aún no tienes cursos matriculados. <button class="link" onclick="showPage(\'cursos\')">Ver cursos disponibles →</button></p>'; return; }
    const cards = await Promise.all(courses.map(async (c) => {
      let p;
      try { p = await rpc('course_progress', { p_course_id: c.id }); }
      catch (e) { return `<div class="item-card"><b>${esc(c.title)}</b><p class="error-text">${esc(friendly(e))}</p></div>`; }
      return `<div class="item-card fsl-pcard"><div class="fsl-pcard-head">${ring(p.percent)}<div><b>${esc(c.title)}</b><small>${p.modules_completed}/${p.modules_total} módulos aprobados · ${p.items_done}/${p.items_total} requisitos</small></div>
        ${p.certificate_ready ? `<button class="primary" onclick="FSL.certificate('${c.id}',this)">Descargar certificado</button>` : '<span class="badge">🔒 Certificado pendiente</span>'}</div>
        <ul class="fsl-plist">${(p.modules || []).map((m, i) => `<li class="${m.completed ? 'ok' : ''}"><span>${m.completed ? '✓' : ''}</span>Módulo ${i + 1}: ${esc(m.title)}${m.best_score != null ? ` <em>${m.best_score}%</em>` : ''}</li>`).join('')}</ul></div>`;
    }));
    box.innerHTML = '<h3>Mi avance y certificados</h3>' + cards.join('');
  }

  // ---------------------------------------------------------------- reemplazos globales
  window.renderCourses = renderCoursesNew;
  window.renderProfileProgress = renderProfileProgressNew;
  window.renderStudentCertificates = async function () {};
  window.downloadCertificate = (cid) => F.certificate(cid);
  window.toggleActivity = (aid, _mid, checked) => F.toggle(aid, checked);
  F.toast = toast;
})();
