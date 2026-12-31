/* Study, replayed on the fake phones and cloud of lifts-sync.test.js.
   Run: node tests/study.test.js  (APP=<old app.js> shows the cases failing) */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const { server, phone, settle } = require('./lifts-sync.test.js');
const APP = fs.readFileSync(process.env.APP || path.join(__dirname, '..', 'study', 'app.js'), 'utf8');
const j = (v) => JSON.parse(JSON.stringify(v));
const open = async (p) => { const t = p.open(APP); await settle(); t.run('leafBurst = () => {}'); return t; };
const plant = (t, name) => { t.run(`$('#plant-name').value = ${JSON.stringify(name)}; plantGo()`); return t.run('STATE.subjects[STATE.subjects.length - 1].id'); };
const garden = (t) => j(t.run('subjects().map(s => s.name)')).sort();
const cloud = (srv) => srv.study_state.data.subjects.filter((s) => !s.archived).map((s) => s.name).sort();
const reopen = async (p) => { p.close(); p.online = true; const t = await open(p); await settle(60); return t; };
// a focus session of so many minutes, started now
const focus = (t, id, min) => t.run(`startFocus('${id}'); ACTIVE.accumMs = ${min * 60e3}; finishFocus()`);
const cases = {};

cases['a new phone whose first read failed does not replace the garden in the cloud'] = async () => {
  const srv = server(), A = phone(srv, 'A'), a = await open(A);
  plant(a, 'Anatomy'); plant(a, 'Maths'); a.run('goalAdj(-60)'); await settle();
  const B = phone(srv, 'B'); B.online = false; const b = await open(B);
  plant(b, 'History'); await settle();
  const b2 = await reopen(B), a2 = await reopen(A);
  for (const g of [cloud(srv), garden(b2), garden(a2)]) assert.deepStrictEqual(g, ['Anatomy', 'History', 'Maths']);
  assert.strictEqual(b2.run('STATE.goalMin'), 480, 'her goal stays');
};
cases['phone and laptop both change the garden offline: every change is kept'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A);
  const maths = plant(a, 'Maths'), psych = plant(a, 'Psych'); await settle();
  const b = await open(B);
  A.offline(); B.offline();
  plant(a, 'Art'); a.run(`$('#edit-name').value = 'Maths P2'; saveSubjectEdit('${maths}')`);
  plant(b, 'Biology'); b.run(`archiveSubject('${psych}')`); b.run('goalAdj(30)'); await settle();
  await reopen(A); await reopen(B); const a2 = await reopen(A), b2 = await reopen(B);
  for (const g of [cloud(srv), garden(a2), garden(b2)]) assert.deepStrictEqual(g, ['Art', 'Biology', 'Maths P2']);
  for (const t of [a2, b2]) { assert.strictEqual(t.run('STATE.goalMin'), 570); assert.strictEqual(t.run('PENDING.length'), 0); }
};
cases['two devices saving at the same moment: neither is lost'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), b = await open(B);
  plant(a, 'Art'); plant(b, 'Biology'); await settle(80);
  assert.deepStrictEqual(cloud(srv), ['Art', 'Biology']);
};
cases['a change made while a save is in the air is not lost, and nothing is sent twice for nothing'] = async () => {
  const srv = server(), A = phone(srv, 'A'), a = await open(A);
  let go; const gate = new Promise((r) => { go = r; });
  srv.hook = ({ method, url }) => (method !== 'GET' && url.includes('study_state') ? { before: gate } : {});
  plant(a, 'Art'); await settle(); plant(a, 'Biology'); go(); srv.hook = null; await settle(80);
  assert.deepStrictEqual(cloud(srv), ['Art', 'Biology']); assert.strictEqual(a.run('PENDING.length'), 0);
  const n = srv.writes.length; a.run('pull()'); await settle(); await reopen(A);
  assert.strictEqual(srv.writes.length, n);
};

cases['a session the cloud refused stays in the garden'] = async () => {
  const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 20); await settle();
  srv.hook = ({ method, url }) => (method === 'POST' && url.includes('study_sessions') ? { status: 400 } : {});
  focus(a, id, 33); await settle(); a.run('pull()'); await settle();
  assert.strictEqual(a.run('allTimeMin()'), 53);
  srv.hook = null; a.run('retrySync()'); await settle(60);
  assert.strictEqual(srv.study_sessions.size, 2);
};
cases['Finish while a slow read is still answering: the session stays'] = async () => {
  const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 20); await settle();
  let go; const gate = new Promise((r) => { go = r; });
  srv.hook = ({ method, url }) => (method === 'GET' && url.includes('study_sessions') ? { after: gate } : {});
  a.run('pull()'); await settle(); focus(a, id, 33); await settle(); go(); await settle();
  assert.strictEqual(srv.study_sessions.size, 2); assert.strictEqual(a.run('allTimeMin()'), 53);
};

cases['two tabs, no internet: both sessions are kept and a running timer is not wiped'] = async () => {
  const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'); await settle();
  const b = await open(A); A.offline();
  focus(a, id, 20); b.deliver(); focus(b, id, 33); a.deliver();
  assert.strictEqual(JSON.parse(A.store.get('ns_sessions')).length, 2);
  assert.strictEqual(JSON.parse(A.store.get('ns_pending')).filter((p) => p.t === 'session').length, 2);
  a.run(`startFocus('${id}')`); b.deliver(); b.run('goalAdj(30)');
  assert(A.store.has('ns_active'), 'timer still running');
  A.reconnect(); await settle(80); assert.strictEqual(srv.study_sessions.size, 2);
};

// the app dies with the timer on, after 20 minutes on screen, and is opened again later
const died = async (strict, laterH) => {
  const A = phone(server(), 'A'), a = await open(A), id = plant(a, 'Maths'); a.run(`toggleStrict(${strict})`); await settle();
  a.run(`startFocus('${id}')`); A.close();
  const s = JSON.parse(A.store.get('ns_active')), t0 = Date.now() - laterH * 3600e3;
  s.startedAt = new Date(t0).toISOString(); s.lastResume = t0; s.seenAt = t0 + 20 * 60e3; A.store.set('ns_active', JSON.stringify(s));
  return open(A);
};
cases['flat battery on strict: only the time on screen counts'] = async () => {
  const t = await died(true, 10); assert.strictEqual(Math.round(t.run('elapsedMs()') / 60e3), 20); assert.strictEqual(t.run('ACTIVE.running'), false);
  assert.strictEqual((await died(true, 50)).run('allTimeMin()'), 20);
};
cases['not strict: a locked phone keeps counting, but a session forgotten for days never earns more than 14 hours'] = async () => {
  assert.strictEqual(Math.round((await died(false, 3)).run('elapsedMs()') / 60e3), 180);
  assert.strictEqual((await died(false, 82)).run('allTimeMin()'), 840);
};

// a device as the version before the merge left it: no note of what the cloud last said, and a plain queue
const before = (p, change = () => {}) => {
  p.close(); p.online = true; p.store.delete('ns_base');
  const s = JSON.parse(p.store.get('ns_state')), q = JSON.parse(p.store.get('ns_pending') || '[]'); change(s, q);
  p.store.set('ns_state', JSON.stringify(s)); p.store.set('ns_pending', JSON.stringify(q));
};
const cloudSays = (srv, ageMs, change) => { const r = srv.study_state; change(r.data); r.updated_at = r.data.updatedAt = new Date(Date.now() - ageMs).toISOString(); };
const both = (srv, t) => [srv.study_state.data.goalMin, srv.study_state.data.strict, t.run('STATE.goalMin'), t.run('STATE.strict')];
const HOUR = 3600e3;
const oldLaptop = async (change, queue) => {
  const srv = server(), A = phone(srv, 'A'), a = await open(A);
  const maths = plant(a, 'Maths'), psych = plant(a, 'Psych'); await settle();
  before(A, (s, q) => { s.updatedAt = new Date(Date.now() - 9 * HOUR).toISOString(); change(s); if (queue) q.push({ t: 'state' }); });
  return { srv, A, maths, psych };
};
cases['first start after the update: a laptop with old settings takes over the cloud, even where that is the starting value'] = async () => {
  const { srv, A, maths, psych } = await oldLaptop((s) => { s.goalMin = 480; s.strict = false; });
  cloudSays(srv, HOUR, (d) => { d.goalMin = 540; d.strict = true; d.subjects[0].name = 'Maths P2'; d.subjects[1].archived = true; });
  const t = await open(A); await settle(60);
  assert.deepStrictEqual(both(srv, t), [540, true, 540, true]);
  for (const g of [cloud(srv), garden(t)]) assert.deepStrictEqual(g, ['Maths P2'], 'renamed and tucked away on the other device');
  assert.strictEqual(t.run('PENDING.length'), 0);
};
cases['first start after the update: a change made before the first answer changes only that'] = async () => {
  const { srv, A } = await oldLaptop((s) => { s.goalMin = 480; s.strict = false; });
  cloudSays(srv, HOUR, (d) => { d.goalMin = 540; d.strict = true; });
  A.online = false; let t = await open(A); t.run('goalAdj(-30)'); await settle();
  t = await reopen(A);
  assert.deepStrictEqual(both(srv, t), [450, true, 450, true]);
};
cases['first start after the update: this device really is newer, so its settings go up'] = async () => {
  for (const queued of [false, true]) {
    const { srv, A } = await oldLaptop((s) => { s.goalMin = 480; s.strict = false; s.subjects[0].name = 'Maths P2'; s.updatedAt = new Date(Date.now() - HOUR).toISOString(); }, queued);
    cloudSays(srv, 5 * HOUR, (d) => { d.goalMin = 540; d.strict = true; });
    const t = await open(A); await settle(60);
    assert.deepStrictEqual(both(srv, t), [480, false, 480, false], 'waiting: ' + queued);
    assert.deepStrictEqual(cloud(srv), ['Maths P2', 'Psych']);
  }
};
cases['first start after the update: a change still waiting in an older garden goes up, the rest follows the cloud'] = async () => {
  const { srv, A, maths } = await oldLaptop((s) => { s.goalMin = 480; s.subjects.push({ id: 'new', name: 'Art', seed: 'x' }); }, true);
  cloudSays(srv, HOUR, (d) => { d.subjects[0].name = 'Maths P2'; });
  const t = await open(A); await settle(60);
  assert.deepStrictEqual(cloud(srv), ['Art', 'Maths P2', 'Psych']); assert.deepStrictEqual(garden(t), ['Art', 'Maths P2', 'Psych']);
  assert.strictEqual(t.run('PENDING.length'), 0);
};

cases['a change saved while a slow read is answering is not put back by that read'] = async () => {
  for (const [slow, when] of [['study_sessions', 'after'], ['study_state', 'after']]) {
    const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'); await settle();
    let go, held = false; const gate = new Promise((r) => { go = r; });
    srv.hook = ({ method, url }) => (!held && method === 'GET' && url.includes(slow) ? (held = true, { [when]: gate }) : {});
    a.run('pull()'); await settle();
    a.run(`$('#edit-name').value = 'Maths P2'; saveSubjectEdit('${id}')`); a.run('goalAdj(-30)'); await settle(60);
    go(); await settle();
    assert.strictEqual(a.run('STATE.subjects[0].name'), 'Maths P2', slow); assert.strictEqual(a.run('STATE.goalMin'), 510, slow);
    assert.strictEqual(srv.study_state.data.goalMin, 510); assert.strictEqual(a.run('PENDING.length'), 0);
  }
};

cases['a session sent or refused while another tab saves leaves the queue, and is refused once'] = async () => {
  for (const status of [0, 400]) {
    const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'); await settle();
    const b = await open(A); await settle();
    let go; const gate = new Promise((r) => { go = r; });
    srv.hook = ({ method, url }) => (method === 'POST' && url.includes('study_sessions') ? { before: gate, status } : {});
    focus(a, id, 20); await settle(); b.deliver(); b.run('goalAdj(30)'); await settle(); a.deliver();
    go(); await settle(80); a.deliver(); b.deliver(); await settle(40);
    assert.strictEqual(JSON.parse(A.store.get('ns_failed') || '[]').length, status ? 1 : 0, 'refused entries');
    assert.strictEqual(JSON.parse(A.store.get('ns_pending')).length, 0, 'waiting');
    assert.strictEqual(srv.study_state.data.goalMin, 570);
  }
};

cases['a timer already running at the update is noted from then on'] = async () => {
  const A = phone(server(), 'A'), a = await open(A), id = plant(a, 'Maths'); a.run(`startFocus('${id}')`); await settle(); A.close();
  const s = JSON.parse(A.store.get('ns_active')); delete s.seenAt; A.store.set('ns_active', JSON.stringify(s));
  const b = await open(A); b.run(`location.hash = '#focus/${id}'`); b.timers.forEach((f) => f());
  assert(Date.now() - JSON.parse(A.store.get('ns_active')).seenAt < 5e3);
};

// ── a wrong session taken out ──
const mins = (t) => t.run('allTimeMin()');
const lastId = (t) => t.run('SESSIONS[SESSIONS.length - 1].id');
cases['a removed session is gone from the garden, the totals and the cloud, on every device'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 60); focus(a, id, 33); await settle(60); const b = await open(B); assert.strictEqual(mins(b), 93);
  a.run(`removeSession('${lastId(a)}')`); await settle(60); b.run('pull()'); await settle(60);
  for (const t of [a, b]) { assert.strictEqual(mins(t), 60); assert.strictEqual(t.run(`totalMin('${id}')`), 60); assert.strictEqual(t.run('todayMin()'), 60); assert.strictEqual(t.run('PENDING.length'), 0); }
  assert.strictEqual(srv.study_sessions.size, 1);
  assert.strictEqual(JSON.parse(B.store.get('ns_sessions')).length, 1, 'the hub reads this');
};
cases['a removed session does not come back from a device that never heard its save arrived'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), id = plant(a, 'Maths'); await settle();
  srv.hook = ({ phone: p, method, url }) => (p === 'A' && method === 'POST' && url.includes('study_sessions') ? { lose: true } : {});
  focus(a, id, 33); const wrong = lastId(a); await settle(60); A.offline(); srv.hook = null;
  const b = await open(B); b.run(`removeSession('${wrong}')`); await settle(60);
  assert.strictEqual(srv.study_sessions.size, 0);
  A.reconnect(); await settle(60); await reopen(A); const b2 = await reopen(B), a2 = await reopen(A);
  assert.strictEqual(srv.study_sessions.size, 0); assert.strictEqual(mins(a2), 0); assert.strictEqual(mins(b2), 0);
  for (const t of [a2, b2]) assert.strictEqual(t.run('PENDING.length'), 0);
};
cases['the only session removed: another phone does not take the empty cloud for a fault and put it back'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 33); await settle(60); const b = await open(B);
  a.run(`removeSession('${lastId(a)}')`); await settle(60); b.run('pull()'); await settle(); b.run('flush()'); await settle(60);
  assert.strictEqual(srv.study_sessions.size, 0); assert.strictEqual(mins(b), 0);
};
cases['removed offline, while the other device adds one and renames the tree: all of it is kept'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 60); focus(a, id, 33); const wrong = lastId(a); await settle(60); const b = await open(B);
  A.offline(); B.offline(); a.run(`removeSession('${wrong}')`);
  focus(b, id, 10); b.run(`$('#edit-name').value = 'Maths P2'; saveSubjectEdit('${id}')`); await settle();
  await reopen(B); await reopen(A); const b2 = await reopen(B), a2 = await reopen(A);
  for (const t of [a2, b2]) { assert.strictEqual(mins(t), 70); assert.deepStrictEqual(garden(t), ['Maths P2']); assert.strictEqual(t.run('PENDING.length'), 0); }
  assert.strictEqual(srv.study_sessions.size, 2);
};
cases['two sessions removed on two devices offline: both stay removed'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 60); const one = lastId(a); focus(a, id, 33); const two = lastId(a); focus(a, id, 5); await settle(60); const b = await open(B);
  A.offline(); B.offline(); a.run(`removeSession('${one}')`); b.run(`removeSession('${two}')`);
  await reopen(A); await reopen(B); const a2 = await reopen(A), b2 = await reopen(B);
  for (const t of [a2, b2]) { assert.strictEqual(mins(t), 5); assert.strictEqual(t.run(`Object.keys(getSubject('${id}').removed).length`), 2); }
};
cases['Undo puts the session back everywhere, once, offline or not, however often it is tapped'] = async () => {
  for (const off of [false, true]) {
    const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), id = plant(a, 'Maths'); await settle();
    focus(a, id, 33); await settle(60); const b = await open(B), was = j(a.run('SESSIONS[0]'));
    if (off) A.offline();
    a.run(`removeSession('${was.id}')`); if (!off) await settle(60); a.run('undoRemove(); undoRemove()'); await settle(60);
    if (off) { A.reconnect(); await settle(60); } b.run('pull()'); await settle(60);
    for (const t of [a, b]) { const s = j(t.run('SESSIONS')); assert.strictEqual(s.length, 1); assert.deepStrictEqual({ ...s[0], id: 0 }, { ...was, id: 0 }); }
    assert.strictEqual(srv.study_sessions.size, 1); assert.strictEqual(a.run('PENDING.length'), 0);
  }
};
cases['the same session removed and put back on two devices counts once'] = async () => {
  for (const first of [true, false]) { // Undo before the other heard of it, or after
    const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), id = plant(a, 'Maths'); await settle();
    focus(a, id, 33); await settle(60); const b = await open(B), x = lastId(a);
    a.run(`removeSession('${x}')`); b.run(`removeSession('${x}')`); a.run('undoRemove()'); if (!first) { await settle(80); b.run('pull()'); await settle(60); }
    b.run('undoRemove()'); await settle(80); for (const t of [a, b, a, b]) { t.run('pull()'); await settle(60); t.run('flush()'); await settle(60); }
    assert.strictEqual(srv.study_sessions.size, 1); for (const t of [a, b]) { assert.strictEqual(mins(t), 33); assert.strictEqual(t.run('PENDING.length + FAILED.length'), 0); }
    const now = lastId(a); assert.match(now, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, 'an id the cloud takes'); assert.notStrictEqual(now, x);
    // again and again: every time a row that is not among the removed ones
    for (let i = 0; i < 3; i++) { a.run(`removeSession('${lastId(a)}'); undoRemove()`); await settle(60); } a.run('pull()'); await settle(60);
    assert.strictEqual(srv.study_sessions.size, 1); assert.strictEqual(mins(a), 33);
  }
};
cases['the note of a removal is in the cloud before the delete, whatever was changed after it'] = async () => {
  for (const status of [503, 400]) {
    const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'); await settle();
    focus(a, id, 33); await settle(60); A.offline(); a.run(`removeSession('${lastId(a)}')`); a.run('goalAdj(30)'); await settle();
    const seen = []; srv.hook = ({ method, url }) => { if (method === 'DELETE') seen.push(Object.keys(srv.study_state.data.subjects[0].removed || {}).length); return url.includes('study_state') && method !== 'GET' ? { status } : {}; };
    A.reconnect(); await settle(80); assert.strictEqual(srv.study_sessions.size, 1, 'waits for its note'); assert.notStrictEqual(a.run('syncState()'), 'ok');
    const h = srv.hook; srv.hook = (r) => { h(r); return {}; }; a.run('retrySync()'); await settle(80);
    assert.strictEqual(srv.study_sessions.size, 0); assert(seen.length && seen.every((n) => n === 1)); assert.strictEqual(a.run('syncState()'), 'ok');
  }
};
cases['every Undo stays within reach: after a second removal, and after another message'] = async () => {
  const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 60); const one = lastId(a); focus(a, id, 33); const two = lastId(a); focus(a, id, 5); await settle(60);
  const button = () => (a.run("$('#toast').className.includes('has-undo') ? $('#toast').innerHTML : ''").match(/<button[^>]*>([^<]*)/) || [])[1];
  a.run(`removeSession('${one}')`); assert.strictEqual(button(), 'Undo'); a.run("toast('Saved')"); assert.strictEqual(button(), 'Undo 1h');
  a.run(`removeSession('${two}')`); a.run('undoRemove()'); assert.strictEqual(mins(a), 38); assert.strictEqual(button(), 'Undo 1h');
  a.run('undoRemove()'); assert.strictEqual(mins(a), 98); assert.strictEqual(button(), undefined);
  await settle(80); assert.strictEqual(srv.study_sessions.size, 3);
  a.run(`removeSession('${lastId(a)}')`); a.run("UNDO.forEach((u) => { u.until = 0; }); toast('Saved')"); assert.strictEqual(button(), undefined, 'over after its time');
};
// a database that says yes to a delete and does nothing, or refuses it
const deaf = (srv, how) => {
  const real = srv.handle, seen = [];
  srv.handle = (m, u, h, b) => (m === 'DELETE' && how === 'ignored' ? [204, null] : real(m, u, h, b));
  srv.hook = ({ method }) => { seen.push(method); return method === 'DELETE' && how === 'refused' ? { status: 403 } : {}; };
  return seen;
};
cases['a cloud that ignores or refuses the delete: a few tries, it stays hidden here, no warning'] = async () => {
  for (const how of ['ignored', 'refused']) {
    const srv = server(), A = phone(srv, 'A'); let a = await open(A), id = plant(a, 'Maths'); await settle();
    focus(a, id, 60); focus(a, id, 33); await settle(60); const seen = deaf(srv, how), dels = () => seen.filter((m) => m === 'DELETE').length;
    a.run(`removeSession('${lastId(a)}')`); await settle(80);
    for (let i = 0; i < 6; i++) { if (i === 1) { A.close(); a = await open(A); await settle(60); } a.run('pull()'); await settle(60); a.run('flush()'); await settle(60); }
    assert.strictEqual(dels(), 3, how); assert.strictEqual(mins(a), 60); assert.strictEqual(a.run('PENDING.length + FAILED.length'), 0, how);
    assert.strictEqual(a.run('syncWarning()'), ''); assert.strictEqual(a.run('syncState()'), 'ok');
  }
};
cases['another tab saves a session while this one asks, reads or sends: it is kept'] = async () => {
  for (const what of ['tuck away', 'discard', 'read', 'remove', 'undo']) {
    const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'), two = plant(a, 'Art'); await settle();
    focus(a, id, 5); await settle(60); const b = await open(A); await settle(60);
    const add = () => b.run(`{ const row = { id: 'other', subject_id: '${id}', started_at: '', minutes: 20, distractions: 0, logged_at: todayISO() }; SESSIONS.push(row); PENDING.push({ t: 'session', row }); persistAll(); }`);
    a.run('globalThis').__add = add; a.run('confirm = () => { __add(); return true; }'); A.offline();
    if (what === 'tuck away') a.run(`archiveSubject('${two}')`);
    if (what === 'discard') { a.run(`startFocus('${id}')`); b.deliver(); a.run('discardFocus()'); }
    if (what === 'remove') { add(); a.run(`removeSession('${lastId(a)}')`); }
    if (what === 'undo') { a.run(`removeSession('${lastId(a)}')`); b.deliver(); add(); a.run('undoRemove()'); }
    A.online = true;
    if (what === 'read') { let go; const gate = new Promise((r) => { go = r; }); srv.hook = ({ method }) => (method === 'GET' ? { after: gate } : {}); a.run('pull()'); await settle(); add(); srv.hook = null; go(); await settle(60); }
    assert(JSON.parse(A.store.get('ns_sessions')).some((s) => s.id === 'other'), what + ': on the phone');
    a.run('flush()'); await settle(80); assert(srv.study_sessions.has('other'), what + ': in the cloud');
  }
};
cases['removed while a slow read is answering, or after the cloud refused it: gone for good'] = async () => {
  const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 60); focus(a, id, 33); const wrong = lastId(a); await settle(60);
  let go; const gate = new Promise((r) => { go = r; });
  srv.hook = ({ method, url }) => (method === 'GET' && url.includes('study_sessions') ? { after: gate } : {});
  a.run('pull()'); await settle(); a.run(`removeSession('${wrong}')`); await settle(60); go(); srv.hook = null; await settle(60);
  assert.strictEqual(mins(a), 60);
  srv.hook = ({ method, url }) => (method === 'POST' && url.includes('study_sessions') ? { status: 400 } : {});
  focus(a, id, 7); await settle(60); a.run(`removeSession('${lastId(a)}')`); srv.hook = null; a.run('retrySync()'); await settle(80);
  assert.strictEqual(mins(a), 60); assert.strictEqual(srv.study_sessions.size, 1); assert.strictEqual(a.run('syncState()'), 'ok');
};
// v7, the version live before this one: it must not lose anything, and the two must not keep rewriting each other
const V7 = require('child_process').execSync('git show f2bf014:study/app.js', { cwd: path.join(__dirname, '..'), maxBuffer: 1e7 }).toString();
cases['a phone still on the version before (v7) keeps the removal, and the two settle'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 60); focus(a, id, 33); await settle(60);
  const old = B.open(V7); await settle(60); old.run('leafBurst = () => {}');
  a.run(`removeSession('${lastId(a)}')`); await settle(60);
  const round = async () => { for (const t of [old, a]) { t.run('pull()'); await settle(); t.run('flush()'); await settle(60); } };
  await round(); assert.strictEqual(mins(old), 60);
  old.run(`$('#edit-name').value = 'Maths P2'; saveSubjectEdit('${id}'); goalAdj(30)`); focus(old, id, 10); await settle(60); await round();
  for (const t of [old, a]) { assert.strictEqual(mins(t), 70); assert.deepStrictEqual(garden(t), ['Maths P2']); assert.strictEqual(t.run('STATE.goalMin'), 570); }
  assert.strictEqual(a.run(`Object.keys(getSubject('${id}').removed).length`), 1);
  const n = srv.writes.length; await round(); await round(); assert.strictEqual(srv.writes.length, n, 'no more writes');
};
// ── a tucked-away subject brought back ──
const tuck = (t, id) => t.run(`archiveSubject('${id}')`), back = (t, id) => t.run(`bringBack('${id}')`);
const tucked = (t) => j(t.run('tuckedAway().map(s => s.name)')).sort();
// every device reads and writes until nothing moves any more
const calm = async (srv, ...tabs) => {
  const round = async () => { const n = srv.writes.length; for (const t of tabs) { t.deliver(); t.run('pull()'); await settle(50); t.run('flush()'); await settle(50); } return srv.writes.slice(n); };
  let i = 0, w; while ((w = await round()).length) { if (process.env.SHOW && i > 1) console.log('round', i, w.join(', ')); assert(i++ < 8, 'still writing: ' + w.join(', ')); }
  assert.deepStrictEqual(await round(), [], 'no more writes');
};
const two = async () => { const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = await open(A), id = plant(a, 'Maths'); await settle();
  focus(a, id, 300); focus(a, id, 33); await settle(60); const b = await open(B); await settle(60); return { srv, A, B, a, b, id }; };
cases['a subject tucked away is in Settings and comes back with its tree, hours and sessions'] = async () => {
  const { srv, a, b, id } = await two(), was = j(a.run(`getSubject('${id}')`)), byId = (t) => j(t.run('SESSIONS')).sort((x, y) => (x.id < y.id ? -1 : 1)), ses = byId(a);
  assert(!a.run('viewSettings()').includes('Tucked away'), 'nothing to bring back: no card');
  tuck(a, id); await calm(srv, a, b);
  for (const t of [a, b]) { assert.deepStrictEqual(garden(t), []); assert.deepStrictEqual(tucked(t), ['Maths']); assert.match(t.run('viewSettings()'), /Tucked away[\s\S]*Maths[\s\S]*5h 33m[\s\S]*2 sessions[\s\S]*Bring back/); }
  back(b, id); await calm(srv, a, b);
  for (const t of [a, b]) { assert.deepStrictEqual(garden(t), ['Maths']); assert.deepStrictEqual(tucked(t), []); assert.strictEqual(t.run(`totalMin('${id}')`), 333); assert.deepStrictEqual(byId(t), ses);
    const now = j(t.run(`getSubject('${id}')`)); for (const k of Object.keys(was)) assert.deepStrictEqual(now[k], was[k], k); }
  tuck(a, id); await calm(srv, a, b); for (const t of [a, b]) assert.deepStrictEqual(tucked(t), ['Maths'], 'and away again');
};
cases['Undo right after tucking away, also after a removed session and another message'] = async () => {
  const { srv, a, b, id } = await two(), button = () => (a.run("$('#toast').className.includes('has-undo') ? $('#toast').innerHTML : ''").match(/<button[^>]*>([^<]*)/) || [])[1];
  a.run(`removeSession('${lastId(a)}')`); tuck(a, id); assert.strictEqual(button(), 'Undo'); a.run("toast('Saved')"); assert.strictEqual(button(), 'Undo Maths');
  a.run('undoRemove()'); assert.deepStrictEqual(garden(a), ['Maths']); assert.strictEqual(button(), 'Undo 33m');
  a.run('undoRemove(); undoRemove()'); assert.strictEqual(mins(a), 333); await calm(srv, a, b); assert.deepStrictEqual(garden(b), ['Maths']); assert.strictEqual(mins(b), 333);
  // brought back from Settings in the meantime: Undo does not tuck it away again
  tuck(a, id); back(a, id); a.run('undoRemove()'); assert.deepStrictEqual(garden(a), ['Maths']);
};
cases['tucked away on one phone, brought back on the other: both orders, offline in between'] = async () => {
  for (const order of ['AB', 'BA']) {
    const { srv, A, B, b, id } = await two();
    tuck(b, id); await settle(60); let a = await reopen(A); assert.deepStrictEqual(tucked(a), ['Maths']);
    // B stays behind with the old news and changes the name; A brings it back
    B.offline(); A.offline(); back(a, id); b.run(`getSubject('${id}').name = 'Maths P2'; saveState()`); await settle();
    let bb; if (order === 'AB') { a = await reopen(A); bb = await reopen(B); } else { bb = await reopen(B); a = await reopen(A); }
    await calm(srv, a, bb); for (const t of [a, bb]) { assert.deepStrictEqual(garden(t), ['Maths P2'], order); assert.strictEqual(mins(t), 333); }
  }
};
cases['both do the same at the same moment, or one does more: no flipping back'] = async () => {
  const { srv, A, B, a, b, id } = await two(); let x = a, y = b;
  const apart = async (f) => { A.offline(); B.offline(); f(); await settle(); x = await reopen(A); y = await reopen(B); await calm(srv, x, y); };
  await apart(() => { tuck(x, id); tuck(y, id); }); for (const t of [x, y]) assert.deepStrictEqual(tucked(t), ['Maths'], 'both away');
  await apart(() => { back(x, id); back(y, id); }); for (const t of [x, y]) assert.deepStrictEqual(garden(t), ['Maths'], 'both back');
  await apart(() => { tuck(x, id); back(x, id); tuck(y, id); }); for (const t of [x, y]) assert.deepStrictEqual(garden(t), ['Maths'], 'away and back wins from away');
  // two taps, or another tab was first
  const t2 = await open(A); await settle(60); back(x, id); x.run('globalThis').__f = () => tuck(t2, id); x.run('confirm = () => { __f(); return true; }'); tuck(x, id); await calm(srv, x, y);
  assert.deepStrictEqual(tucked(y), ['Maths']);
};
cases['the same session removed on two devices: they do not keep writing over each other'] = async () => {
  const { srv, A, B, a, b } = await two(), x = lastId(a); A.offline(); B.offline(); a.run(`removeSession('${x}')`); await new Promise((r) => setTimeout(r, 5)); b.run(`removeSession('${x}')`);
  const a2 = await reopen(A), b2 = await reopen(B); await calm(srv, a2, b2); for (const t of [a2, b2]) assert.strictEqual(mins(t), 300);
};
cases['the same subject planted anew in the meantime: both trees stay, each with its own hours'] = async () => {
  const { srv, a, b, id } = await two(); tuck(a, id); await calm(srv, a, b);
  const again = plant(b, 'Maths'); focus(b, again, 10); back(a, id); await calm(srv, a, b);
  for (const t of [a, b]) { assert.deepStrictEqual(garden(t), ['Maths', 'Maths']); assert.strictEqual(t.run(`totalMin('${id}')`), 333); assert.strictEqual(t.run(`totalMin('${again}')`), 10); }
};
// v8, the version live before this one: it only knows "tucked away", and keeps saying so
const V8 = require('child_process').execSync('git show d0a7882:study/app.js', { cwd: path.join(__dirname, '..'), maxBuffer: 1e7 }).toString();
cases['a phone still on v7 or v8 does not undo a bring-back, loses nothing, and follows once updated'] = async () => {
  for (const code of [V7, V8]) {
    const { srv, B, a, b, id } = await two(); B.close(); let old = B.open(code); await settle(60); old.run('leafBurst = () => {}');
    old.run(`archiveSubject('${id}')`); await calm(srv, old, a); assert.deepStrictEqual(tucked(a), ['Maths'], 'its own removal counts');
    back(a, id); await calm(srv, old, a, old); assert.deepStrictEqual(garden(a), ['Maths']); assert.strictEqual(mins(old), 333);
    const art = plant(old, 'Art'); focus(old, art, 7); old.run('goalAdj(30)'); await calm(srv, old, a);
    assert.deepStrictEqual(garden(a), ['Art', 'Maths']); assert.strictEqual(mins(a), 340); assert.strictEqual(a.run('STATE.goalMin'), 570);
    const now = await reopen(B); await calm(srv, now, a); assert.deepStrictEqual(garden(now), ['Art', 'Maths']);
    tuck(now, id); await calm(srv, now, a); assert.deepStrictEqual(tucked(a), ['Maths']);
  }
};
cases['a damaged count of tucking away counts as missing: nothing sticks or grows'] = async () => {
  for (const bad of ['"3"', '-1', '1.5', '1e300', 'null', '{}', 'true', '[5]']) for (const archived of [true, false]) {
    const { srv, a, b, id } = await two(); srv.study_state.data.subjects[0].tucks = JSON.parse(bad); if (archived) srv.study_state.data.subjects[0].archived = true;
    srv.study_state.updated_at = srv.study_state.data.updatedAt = new Date(Date.now() + 5).toISOString(); await calm(srv, a, b);
    for (const t of [a, b]) assert.deepStrictEqual(tucked(t), archived ? ['Maths'] : [], bad);
    for (let i = 0; i < 2; i++) { (a.run(`isTucked(getSubject('${id}'))`) ? back : tuck)(a, id); await calm(srv, a, b); assert.strictEqual(tucked(b).length, tucked(a).length, bad); assert.strictEqual(tucked(b).length, (archived ? 0 : 1) ^ i, bad); }
    assert(srv.study_state.data.subjects[0].tucks <= 3, bad); assert.strictEqual(mins(b), 333);
  }
};
cases['the app dies in the middle of Finish: the session counts once and still reaches the cloud, also with a timer of an older version'] = async () => {
  for (const [name, at] of [['before the queue', 'ns_pending'], ['before the timer goes', 'ns_active']]) for (const cloudTime of [false, true]) {
    const srv = server(), A = phone(srv, 'A'), a = await open(A), id = plant(a, 'Maths'); await settle(60); focus(a, id, 10); await settle(60); await new Promise((r) => setTimeout(r, 5));
    a.run(`startFocus('${id}'); ACTIVE.accumMs = 33 * 60e3; save(LS.active, ACTIVE)`); const timer = A.store.get('ns_active'), queue = A.store.get('ns_pending'); A.online = false;
    a.run('finishFocus()'); A.close(); A.store.set('ns_active', timer); if (at === 'ns_pending') A.store.set('ns_pending', queue);
    if (cloudTime) A.store.set('ns_sessions', JSON.stringify(JSON.parse(A.store.get('ns_sessions')).map((s) => ({ ...s, started_at: s.started_at.replace('Z', '+00:00') }))));
    const t = await reopen(A); t.run('if (ACTIVE) finishFocus()'); await settle(80); t.run('pull()'); await settle(60);
    assert.strictEqual(mins(t), 43, name); assert.strictEqual(srv.study_sessions.size, 2, name); assert.strictEqual(t.run('ACTIVE'), null); assert.strictEqual(t.run('PENDING.length'), 0);
  }
};
cases['random taps on three devices, one starting on v8: nothing is ever lost and all agree'] = async () => {
  for (let seed = Number(process.env.FROM || 1), end = seed + Number(process.env.SEEDS || 60); seed < end; seed++) {
    let r = seed * 7919; const rnd = (n) => { r = (r * 1103515245 + 12345) % 2147483648; return Math.floor((r / 2147483648) * n); };
    const srv = server(), ps = ['A', 'B', 'C'].map((n) => phone(srv, n)), tabs = [], code = [APP, APP, V8], trace = [];
    const start = async (i) => { ps[i].close(); tabs[i] = ps[i].open(code[i]); tabs[i].run('leafBurst = () => {}'); await settle(rnd(20)); };
    for (const i of [0, 1, 2]) { await start(i); await settle(40); }
    const planted = new Set(), away = new Set(), returned = new Set(), done = new Map(), gone = new Set();
    for (let k = 0; k < 40; k++) {
      const i = rnd(3), t = tabs[i], what = ['plant', 'tuck', 'tuck', 'back', 'back', 'undo', 'focus', 'focus', 'remove', 'rename', 'off', 'on', 'read', 'restart', 'update'][rnd(15)];
      const all = j(t.run('STATE.subjects')), one = all.length && all[rnd(all.length)].id; trace.push('ABC'[i] + ':' + what);
      const out = one && t.run(t.run('typeof isTucked') === 'function' ? `isTucked(getSubject('${one}'))` : `!!getSubject('${one}').archived`);
      if (what === 'plant' && planted.size < 5) planted.add(plant(t, 'S' + planted.size));
      if (what === 'tuck' && one && !out) { tuck(t, one); away.add(one); }
      if (what === 'back' && one && out && code[i] === APP) { back(t, one); returned.add(one); }
      if (what === 'undo') { const u = j(t.run('UNDO')).pop(); t.run('undoRemove()'); if (u && u.row) done.set(lastId(t), u.row.minutes); if (u && u.tucked) returned.add(u.tucked); }
      if (what === 'focus' && one && !out) { focus(t, one, 1 + rnd(50)); done.set(lastId(t), j(t.run('SESSIONS')).pop().minutes); }
      if (what === 'remove') { const s = j(t.run('SESSIONS')); if (s.length) { const x = s[rnd(s.length)].id; t.run(`removeSession('${x}')`); gone.add(x); } }
      if (what === 'rename' && one) t.run(`getSubject('${one}').name += '+'; saveState()`);
      if (what === 'off') ps[i].offline(); if (what === 'on') ps[i].reconnect(); if (what === 'read') t.run('pull()');
      if (what === 'restart') await start(i); if (what === 'update') { code[i] = APP; await start(i); }
      await settle(rnd(25));
    }
    for (const i of [0, 1, 2]) { code[i] = APP; ps[i].online = true; await start(i); await settle(60); } // all updated in the end
    const why = `seed ${seed}: ${trace.join(' ')}`;
    try { await calm(srv, ...tabs); } catch (e) { throw new Error(e.message.replace(/\s+/g, ' ') + ' ' + why); }
    const want = [...done.keys()].filter((id) => !gone.has(id)).sort(), first = j(tabs[0].run('[subjects().map(s => s.id).sort(), tuckedAway().map(s => s.id).sort()]'));
    for (const t of tabs) {
      assert.deepStrictEqual(j(t.run('SESSIONS.map(s => s.id)')).sort(), want, why); for (const [id, m] of done) if (!gone.has(id)) assert.strictEqual(t.run(`SESSIONS.find(s => s.id === '${id}').minutes`), m, why);
      assert.deepStrictEqual(j(t.run('STATE.subjects.map(s => s.id)')).sort(), [...planted].sort(), why); assert.deepStrictEqual(j(t.run('[subjects().map(s => s.id).sort(), tuckedAway().map(s => s.id).sort()]')), first, why);
      assert.strictEqual(t.run('PENDING.length + FAILED.length'), 0, why);
    }
    for (const id of planted) { if (!away.has(id)) assert(first[0].includes(id), why + ' never removed'); else if (!returned.has(id)) assert(first[1].includes(id), why + ' never brought back'); }
    for (const id of first[1]) back(tabs[seed % 3], id); await calm(srv, ...tabs);
    for (const t of tabs) assert.strictEqual(t.run('subjects().length'), planted.size, why + ' everything can come back'); ps.forEach((p) => p.close());
  }
};
cases['every session can be reached to remove it, not only the newest six'] = async () => {
  const A = phone(server(), 'A'), a = await open(A), id = plant(a, 'Maths'); for (let i = 1; i < 10; i++) focus(a, id, i);
  const n = () => (a.run(`viewSubject('${id}')`).match(/removeSession\(/g) || []).length;
  assert.strictEqual(n(), 6); a.run(`showAllSess('${id}')`); assert.strictEqual(n(), 9);
};
cases['a date of another year says so'] = async () => {
  const a = await open(phone(server(), 'A')), y = new Date().getFullYear();
  assert.strictEqual(a.run(`fmtDate('${y}-01-05')`), '5 Jan'); assert.strictEqual(a.run(`fmtDate('${y - 1}-12-31')`), `31 Dec ${y - 1}`);
};

/* run */
(async () => {
  let bad = 0;
  for (const [name, fn] of Object.entries(cases).filter(([n]) => !process.env.ONLY || n.includes(process.env.ONLY))) {
    try { await fn(); console.log('ok  ', name); } catch (e) { bad++; console.log('FAIL', name, '-', String(e.message).split('\n')[0]); }
  }
  console.log(bad ? `FAILED (${bad})` : `PASS (${Object.keys(cases).length} cases)`);
  process.exit(bad ? 1 : 0);
})();
