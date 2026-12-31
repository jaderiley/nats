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
  for (const [name, fn] of Object.entries(cases)) {
    try { await fn(); console.log('ok  ', name); } catch (e) { bad++; console.log('FAIL', name, '-', String(e.message).split('\n')[0]); }
  }
  console.log(bad ? `FAILED (${bad})` : `PASS (${Object.keys(cases).length} cases)`);
  process.exit(bad ? 1 : 0);
})();
