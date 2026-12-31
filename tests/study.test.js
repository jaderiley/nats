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

/* run */
(async () => {
  let bad = 0;
  for (const [name, fn] of Object.entries(cases)) {
    try { await fn(); console.log('ok  ', name); } catch (e) { bad++; console.log('FAIL', name, '-', String(e.message).split('\n')[0]); }
  }
  console.log(bad ? `FAILED (${bad})` : `PASS (${Object.keys(cases).length} cases)`);
  process.exit(bad ? 1 : 0);
})();
