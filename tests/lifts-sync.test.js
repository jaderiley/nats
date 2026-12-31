/* Lifts sync, replayed on fake phones and tabs against a fake server.
   Run: node tests/lifts-sync.test.js  (SEEDS=500 for more random runs, CLOCK=00:05 or CLOCK=2026-12-30T23:55 to start at that time) */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const NEW = fs.readFileSync(process.env.APP || path.join(root, 'lifts', 'app.js'), 'utf8'); // APP=<old app.js> shows the cases failing
// the version on her phone before this change, to build real old storage
const OLD = execSync('git show 82f2e39:lifts/app.js', { cwd: root, maxBuffer: 1e7 }).toString();
const j = (v) => JSON.parse(JSON.stringify(v));
// every phone and the cloud share this clock; it runs on from the time it was set to.
const Real = Date; let OFF = 0;
const setClock = (s) => { OFF = s ? new Real(s).getTime() - Real.now() : 0; };
const START = process.env.CLOCK && (process.env.CLOCK.includes('T') ? process.env.CLOCK : new Real().toLocaleDateString('sv') + 'T' + process.env.CLOCK);
globalThis.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [Real.now() + OFF])); } static now() { return Real.now() + OFF; } };
setClock(START);

function server() {
  const s = { plan: null, study_state: null, logs: new Map(), sessions: new Map(), study_sessions: new Map(), hook: null, writes: [] };
  const pg = (iso) => new Date(iso).toISOString().replace('Z', '+00:00');
  // jsonb does not keep key order
  const jsonb = (v) => (Array.isArray(v) ? v.map(jsonb) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().reverse().map((k) => [k, jsonb(v[k])])) : v);
  s.handle = (method, url, headers, body) => {
    const u = new URL(url), table = u.pathname.split('/').pop(), prefer = headers.Prefer || '';
    if (table === 'nats_ok') return [200, true];
    const id = (u.searchParams.get('id') || '').replace('eq.', '');
    if (method !== 'GET') s.writes.push(`${method} ${table}`);
    if (table === 'plan' || table === 'study_state') { // one row each
      if (method === 'GET') return [200, s[table] ? [j(s[table])] : []];
      if (method === 'PATCH') {
        const want = (u.searchParams.get('updated_at') || '').replace('eq.', '');
        if (!s[table] || Date.parse(want) !== Date.parse(s[table].updated_at)) return [200, []];
        s[table] = { data: jsonb(body.data), updated_at: pg(body.updated_at) };
        return [200, [j(s[table])]];
      }
      if (s[table] && prefer.includes('ignore-duplicates')) return [201, []];
      s[table] = { data: jsonb(body[0].data), updated_at: pg(body[0].updated_at) };
      return [201, [j(s[table])]];
    }
    if (method === 'GET') { // like the real one: never more than 1000 rows
      const gt = (u.searchParams.get('id') || '').replace(/^gt\./, '');
      let rows = [...s[table].values()].filter((r) => !gt || r.id > gt);
      if (u.searchParams.get('order')) rows.sort((a, b) => (a.id < b.id ? -1 : 1));
      return [200, j(rows.slice(0, 1000))];
    }
    if (method === 'DELETE') { // only if the row still is what the other filters say
      const r = s[table].get(id), at = u.searchParams.get('completed_at'), n = u.searchParams.get('exercises_done');
      if (r && (!at || Date.parse(at.replace('eq.', '')) === Date.parse(r.completed_at)) && (!n || n === 'eq.' + r.exercises_done)) s[table].delete(id);
      return [204, null];
    }
    body.forEach((r) => s[table].set(r.id, j(r)));
    return [201, null];
  };
  return s;
}

function phone(srv, name, opts = {}) {
  const store = new Map(Object.entries(opts.key === false ? {} : { nats_device_key: '123456789012' }));
  const d = { name, srv, store, tabs: [], online: true, lock: Promise.resolve() };
  d.open = (code = NEW) => {
    const listeners = {}, timers = [];
    const el = () => ({ value: '', defaultValue: '', style: {}, hidden: false, textContent: '', innerHTML: '', className: '', focus() {}, getContext: () => ({}) });
    const tab = { listeners, timers, dead: false, el: {} };
    const emit = (type, e) => (listeners[type] || []).forEach((f) => f(e));
    const ctx = {
      console, URL, Date, AbortController, setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref(); return t; }, clearTimeout,
      setInterval: (f) => { timers.push(f); return timers.length; },
      crypto: require('crypto').webcrypto, encodeURIComponent,
      navigator: {
        get onLine() { return d.online; },
        locks: { request: (_n, f) => { const run = d.lock.then(() => (tab.dead ? null : f())); d.lock = run.catch(() => {}); return run; } },
      },
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { if (tab.dead) return; store.set(k, String(v)); d.tabs.filter((t) => t !== tab && !t.dead).forEach((t) => t.pendingEvents.push(k)); },
        removeItem: (k) => { if (tab.dead) return; store.delete(k); },
      },
      location: { hash: '', origin: 'http://x', replace(h) { this.hash = h; } },
      document: { querySelector: (q) => (tab.el[q] ||= el()), querySelectorAll: () => [], getElementById: (q) => (tab.el['#' + q] ||= el()), addEventListener: (t, f) => (listeners[t] ||= []).push(f), visibilityState: 'visible', activeElement: null },
      addEventListener: (t, f) => (listeners[t] ||= []).push(f),
      confirm: () => true, prompt: () => 'T', scrollTo() {},
      fetch: async (url, o = {}) => {
        const method = o.method || 'GET';
        const fail = () => { throw new TypeError('network'); };
        await null;
        if (!d.online || tab.dead) fail();
        const h = srv.hook && srv.hook({ phone: name, method, url }) || {};
        if (h.before) await h.before;
        if (!d.online || tab.dead) fail();
        if (h.status) return { ok: false, status: h.status, text: async () => 'no' };
        const [status, out] = srv.handle(method, url, o.headers || {}, o.body ? JSON.parse(o.body) : null);
        const text = out === null ? '' : JSON.stringify(out); // as the server saw it now
        if (h.after) await h.after;
        if (h.lose) fail(); // the server did it, the reply never arrived
        return { ok: true, status, text: async () => text, json: async () => JSON.parse(text) };
      },
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    tab.pendingEvents = [];
    tab.run = (src) => vm.runInContext(src, ctx);
    tab.deliver = () => { const ks = tab.pendingEvents.splice(0); if (!tab.dead) ks.forEach((key) => emit('storage', { key })); };
    tab.emit = emit;
    d.tabs.push(tab);
    tab.run(code);
    return tab;
  };
  d.offline = () => { d.online = false; d.tabs.forEach((t) => !t.dead && t.emit('offline')); };
  d.reconnect = () => { d.online = true; d.tabs.forEach((t) => !t.dead && t.emit('online')); };
  d.close = () => { d.tabs.forEach((t) => (t.dead = true)); d.tabs = []; d.lock = Promise.resolve(); };
  return d;
}
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

// read and write now; the old app had no single call for it
const SYNC = 'typeof sync === "function" ? sync() : pull().then(flush)';

// helpers that do what a tap does
const addEx = (t, day, name) => t.run(`(() => { const d = getDay('${day}'); d.exercises.push(mkEx(d, ${JSON.stringify(name)})); savePlan(); })()`);
const rmEx = (t, day, id) => t.run(`removeEx('${day}', '${id}')`);
const names = (t, day) => j(t.run(`getDay('${day}').exercises.map(e => e.name)`));
const serverNames = (srv, day) => srv.plan.data.days.find((x) => x.id === day).exercises.map((e) => e.name);
const ids = (t, what) => j(t.run(`${what}.map(r => r.id)`)).sort();
const finish = (t, day) => t.run(`addSession('${day}', 1).id`);
const log = (t, w) => { t.run(`addLog('leg-press', ${w}, null, todayISO())`); return t.run('LOGS[LOGS.length-1].id'); };
const conflicts = (d) => JSON.parse(d.store.get('nl_conflicts') || '[]');

/* two phones that already share a plan and history */
async function pair(code = NEW) {
  const srv = server();
  const A = phone(srv, 'A'), B = phone(srv, 'B');
  const a = A.open(code); await settle();
  addEx(a, 'sat', 'Seed move'); await settle();
  const b = B.open(code); await settle();
  return { srv, A, B, a, b };
}

const cases = {};
// a workout she ticked but never finished
const tick = (t, day, n) => { t.run(`confetti = () => {}; startSession('${day}')`); for (let i = 0; i < n; i++) t.run(`toggleDone(getDay('${day}').exercises[${i}].id)`); };
const workouts = (t) => j(t.run('SESSIONS.map(s => [s.day_id, s.exercises_done])'));
cases['use: ticked, never finished, opened the next day: the workout counts for when it was done'] = async () => {
  const A = phone(server(), 'A'), t = A.open(); await settle();
  tick(t, 'thu', 3); A.close();
  const a = JSON.parse(A.store.get('nl_active')); const past = 14 * 3600e3;
  a.startedAt -= past; if (a.lastAt) a.lastAt -= past;
  A.store.set('nl_active', JSON.stringify(a));
  const u = A.open(); await settle();
  assert.deepStrictEqual(workouts(u), [['thu', 3]]);
  assert(Math.abs(Date.parse(u.run('SESSIONS[0].completed_at')) - (Date.now() - past)) < 60e3, 'time it was done');
  assert(!A.store.has('nl_active')); A.close(); A.open(); await settle();
  assert.strictEqual(A.tabs[0].run('SESSIONS.length'), 1, 'counted once');
};
cases['use: the back button after Finish starts no second workout'] = async () => {
  const A = phone(server(), 'A'), t = A.open(); await settle();
  tick(t, 'thu', 1); t.run('finishSession()');
  t.run("location.hash = '#session/thu'; render()");
  assert(!A.store.has('nl_active'), 'no workout in progress');
  assert.strictEqual(t.run('location.hash'), '#day/thu');
};
cases['use: Finish with nothing ticked asks, and never counts as a workout'] = async () => {
  const A = phone(server(), 'A'), t = A.open(); await settle();
  t.run("confetti = () => {}; asked = 0; startSession('thu'); confirm = () => { asked++; return false; }; finishSession()");
  assert.strictEqual(t.run('asked'), 1); assert(A.store.has('nl_active'), 'still busy'); assert.strictEqual(t.run('location.hash'), '#session/thu');
  t.run('confirm = () => true; finishSession()');
  assert(!A.store.has('nl_active')); assert.strictEqual(t.run('SESSIONS.length'), 0); assert.strictEqual(t.run('location.hash'), '');
  t.run('confirm = () => { throw new Error("no question when something is ticked"); }'); tick(t, 'thu', 1); t.run('finishSession()');
  assert.deepStrictEqual(workouts(t), [['thu', 1]]);
};
cases['use: a finished workout opened again with every tick taken off: asks, then it is removed everywhere'] = async () => {
  const srv = server(), A = phone(srv, 'A'), t = A.open(); await settle();
  tick(t, 'mon', 1); t.run('finishSession()'); await settle(60);
  t.run("startSession('mon'); toggleDone(getDay('mon').exercises[0].id); confirm = () => false; finishSession()"); await settle(60);
  assert.deepStrictEqual(workouts(t), [['mon', 1]], 'said no: unchanged');
  t.run('confirm = () => true; finishSession()'); await settle(80);
  assert.strictEqual(t.run('SESSIONS.length'), 0); assert.strictEqual(srv.sessions.size, 0);
};
// phone A finished Monday with one tick and opened it again; B then ticks more
const unticked = async (n = 5) => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = A.open(); await settle();
  tick(a, 'mon', 1); a.run("finishSession(); startSession('mon')"); await settle(60);
  const b = B.open(); await settle(60);
  const more = async () => { b.run(`confetti = () => {}; startSession('mon'); for (let i = 1; i <= ${n}; i++) toggleDone(getDay('mon').exercises[i].id); finishSession()`); await settle(60); };
  const none = () => a.run("asked = said = ''; confirm = (m) => { asked = m; return true; }; { const was = toast; toast = (m) => { said += m; was(m); }; } toggleDone(getDay('mon').exercises[0].id); finishSession()");
  return { srv, A, B, a, b, more, none, cloud: () => [...srv.sessions.values()].map((s) => s.exercises_done) };
};
cases['use: every tick taken off here, more ticked on another device: that workout stays'] = async () => {
  for (const n of [5, 1]) { // also when the number is the same
    const { a, b, more, none, cloud } = await unticked(n); await more(); a.run('sync()'); await settle(60);
    none(); await settle(80); b.run('sync()'); await settle(60);
    assert.deepStrictEqual(cloud(), [n]); assert.strictEqual(a.run('SESSIONS.length'), 1); assert.strictEqual(b.run('SESSIONS.length'), 1);
    assert(/stays as it is/.test(a.run('asked')), a.run('asked')); assert.strictEqual(a.run('PENDING.length'), 0);
  }
};
cases['use: taken off while offline, or just before the other device saves: that workout stays, and it says so'] = async () => {
  for (const how of ['offline', 'unseen', 'between', 'other offline']) {
    const { srv, A, B, a, b, more, none, cloud } = await unticked();
    let go; const gate = new Promise((r) => { go = r; });
    if (how === 'offline') { A.offline(); await more(); none(); await settle(); assert.strictEqual(a.run('SESSIONS.length'), 0); A.reconnect(); }
    if (how === 'unseen') { await more(); none(); }
    if (how === 'between') { // read done, delete on its way
      srv.hook = ({ phone: p, method }) => (p === 'A' && method === 'DELETE' ? { before: gate } : {});
      none(); await settle(60); await more(); srv.hook = null; go();
    }
    if (how === 'other offline') { B.offline(); await more(); none(); await settle(80); assert.deepStrictEqual(cloud(), []); B.reconnect(); }
    await settle(100); a.run('sync()'); await settle(80); b.run('sync()'); await settle(60);
    assert.deepStrictEqual(cloud(), [5], how);
    for (const t of [a, b]) { assert.deepStrictEqual(workouts(t), [['mon', 5]], how); assert.strictEqual(t.run('PENDING.length'), 0, how); }
    if (how !== 'other offline') assert(/stays/.test(a.run('said')), how);
  }
};
cases['use: every tick taken off, nobody else touched it: removed, also offline, added to in between, and after a restart'] = async () => {
  const { srv, A, b, a, none, cloud } = await unticked(); finish(b, 'tue'); await settle(60);
  A.offline(); a.run("toggleDone(getDay('mon').exercises[1].id); finishSession(); startSession('mon'); toggleDone(getDay('mon').exercises[1].id)");
  none(); await settle(); assert.strictEqual(a.run('SESSIONS.length'), 0); assert(a.run('PENDING.length') > 0, 'says it still has to go');
  A.close(); A.online = true; const t = A.open(); await settle(100); b.run('sync()'); await settle(60);
  assert.deepStrictEqual(cloud(), [1]); for (const x of [t, b]) { assert.deepStrictEqual(workouts(x), [['tue', 1]]); assert.strictEqual(x.run('PENDING.length'), 0); }
};
// a database that says yes to a delete and does nothing, or refuses it
const deaf = (srv, how) => {
  const real = srv.handle, seen = [];
  srv.handle = (m, u, h, b) => (m === 'DELETE' && how === 'ignored' ? [204, null] : real(m, u, h, b));
  srv.hook = ({ method }) => { seen.push(method); return method === 'DELETE' && how === 'refused' ? { status: 403 } : {}; };
  return seen;
};
cases['use: another tab saves while the question is on the screen: nothing of it is lost'] = async () => {
  const start = async (sid) => {
    const srv = server(), A = phone(srv, 'A'), a = A.open(); await settle();
    if (sid) { tick(a, 'mon', 1); a.run('finishSession()'); await settle(60); }
    a.run("startSession('mon')"); const t2 = A.open(); await settle(60); A.offline(); t2.run('confetti = () => {}');
    const answer = async (other) => {
      a.run('globalThis').__other = () => other(t2);
      a.run(`said = ''; { const was = toast; toast = (m) => { said += m; was(m); }; } confirm = () => { __other(); return true; }; ${sid ? "toggleDone(getDay('mon').exercises[0].id);" : ''} finishSession()`);
      await settle(); a.deliver(); t2.deliver(); A.reconnect(); await settle(100);
    };
    return { srv, A, a, t2, answer };
  };
  let s = await start(true); await s.answer((t) => t.run("addLog('leg-press', 77, null, todayISO())"));
  assert.strictEqual(s.srv.logs.size, 1, 'the lift'); assert.strictEqual(s.a.run('LOGS.length'), 1); assert.strictEqual(s.srv.sessions.size, 0);
  // the workout itself grew meanwhile
  s = await start(true); await s.answer((t) => t.run("reloadRows(); ACTIVE = { dayId: 'mon', startedAt: Date.now(), done: getDay('mon').exercises.slice(0, 4).map((e) => e.id), sid: SESSIONS[0].id }; save(LS.active, ACTIVE); finishSession()"));
  assert.deepStrictEqual([...s.srv.sessions.values()].map((x) => x.exercises_done), [4]);
  s = await start(true); await s.answer((t) => t.run("reloadRows(); SESSIONS[0].exercises_done = 6; persistRows()"));
  assert.strictEqual(s.a.run('PENDING.length'), 0); assert.strictEqual(s.srv.sessions.size, 1); assert(/stays/.test(s.a.run('said')));
  // ticked in the other tab: those ticks are not thrown away
  s = await start(false); await s.answer((t) => t.run("ACTIVE = load(LS.active, null); toggleDone(getDay('mon').exercises[2].id)"));
  assert.strictEqual(JSON.parse(s.A.store.get('nl_active')).done.length, 1); assert.strictEqual(s.a.run('ACTIVE.done.length'), 1);
};
cases['use: a cloud that ignores or refuses the removal: a few tries, then the workout is shown again, no warning'] = async () => {
  for (const how of ['ignored', 'refused']) {
    const srv = server(), A = phone(srv, 'A'); let a = A.open(); await settle();
    finish(a, 'tue'); tick(a, 'mon', 1); a.run('finishSession()'); await settle(60); const seen = deaf(srv, how);
    a.run("said = ''; { const was = toast; toast = (m) => { said += m; was(m); }; } startSession('mon'); toggleDone(getDay('mon').exercises[0].id); finishSession()"); await settle(200);
    a.run('sync()'); await settle(100); const said = a.run('said');
    const n = seen.filter((m) => m === 'DELETE').length; assert(n >= 1 && n <= 3, how + ' deletes: ' + n);
    A.close(); a = A.open(); await settle(100); for (let i = 0; i < 3; i++) { a.run('sync()'); await settle(100); }
    assert.strictEqual(seen.filter((m) => m === 'DELETE').length, n, how); assert.strictEqual(a.run('SESSIONS.length'), 2, how);
    assert.strictEqual(a.run('PENDING.length + FAILED.length'), 0, how); assert.strictEqual(a.run('syncWarning()'), ''); assert(/couldn't be removed/.test(said), said);
  }
};
cases['use: the tries are kept when the app is closed in between'] = async () => {
  const srv = server(), A = phone(srv, 'A'); let a = A.open(); await settle();
  finish(a, 'tue'); tick(a, 'mon', 1); a.run('finishSession()'); await settle(60); const seen = deaf(srv, 'ignored'), h = srv.hook;
  let dels = 0; srv.hook = (r) => { h(r); if (r.method === 'DELETE') dels++; return dels && r.method === 'GET' ? { status: 503 } : {}; };
  a.run("startSession('mon'); toggleDone(getDay('mon').exercises[0].id); finishSession()"); await settle(100);
  assert.strictEqual(dels, 1); A.close(); srv.hook = h; a = A.open(); await settle(200);
  assert.strictEqual(seen.filter((m) => m === 'DELETE').length, 3); assert.strictEqual(a.run('SESSIONS.length'), 2); assert.strictEqual(a.run('PENDING.length'), 0);
};
cases['use: a removal without its record does not hold up the lifts behind it'] = async () => {
  const srv = server(), A = phone(srv, 'A'), a = A.open(); await settle(); const id = finish(a, 'tue'); await settle(60);
  a.run(`PENDING.push({ t: 'takeback', id: '${id}' }, { t: 'takeback', id: 'gone' }); save(LS.pending, PENDING); addLog('leg-press', 77, null, todayISO())`); await settle(150);
  assert.strictEqual(srv.logs.size, 1); assert.strictEqual(srv.sessions.size, 1); assert.strictEqual(a.run('SESSIONS.length'), 1); assert.strictEqual(a.run('PENDING.length + FAILED.length'), 0);
};
cases['use: nothing ticked here never touches the workout another device did today'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), t = A.open(); await settle();
  tick(t, 'mon', 3); t.run('finishSession()'); await settle(60); const before = j([...srv.sessions.values()]);
  const b = B.open(); await settle(60); b.run("confetti = () => {}; startSession('mon'); finishSession()"); await settle(60);
  assert.deepStrictEqual(j([...srv.sessions.values()]), before);
};
cases['use: a weight typed but not logged is there again after the app was closed, until it is logged'] = async () => {
  const A = phone(server(), 'A'); let t = A.open(); await settle();
  const type = (key, value, kind = 'text') => t.run(`keepDraft({ value: '${value}', type: '${kind}', dataset: { draft: '${key}' } })`);
  const again = async () => { A.close(); t = A.open(); await settle(); t.run('confetti = () => {}; CSS = { escape: (s) => s }'); };
  t.run("startSession('mon')"); type('q:leg-press', '42,5'); await again();
  const row = () => t.run("lastRenderKey = null; location.hash = '#session/mon'; render(); $('#app').innerHTML").match(/<div class="quicklog" id="ql-leg-press"[^>]*>[\s\S]*?<\/div>/)[0];
  assert(row().includes('value="42,5"'), 'value'); assert(row().includes('display:flex'), 'open, so it is seen');
  t.run('finishSession()'); t.run("startSession('mon')"); assert(row().includes('value="42,5"'), 'also after Finish');
  t.run("$('#qlw-leg-press').value = '42,5'; quickLog('leg-press')"); assert(row().includes('value="42.5"')); assert(row().includes('display:none'));
  // the page of one exercise: the date she picked stays with the weight
  type('w:leg-press', '50'); type('d:leg-press', '2026-01-02', 'date'); await again();
  const page = t.run("viewExercise('mon', 'leg-press')"); assert(page.includes('value="50"')); assert(page.includes('value="2026-01-02"'));
  type('w:leg-press', ''); assert(!t.run("viewExercise('mon', 'leg-press')").includes('value="2026-01-02"'), 'a date alone does not stay behind');
  type('w:leg-press', '"><b>'); assert(!t.run("viewExercise('mon', 'leg-press')").includes('"><b>'));
  t.run("$('#lw').value = '51'; $('#ld').value = ''; fullLog('mon', 'leg-press')"); assert.strictEqual(A.store.get('nl_drafts'), '{}');
  // a day later it is no longer what she was typing
  type('w:leg-press', '60'); const d = JSON.parse(A.store.get('nl_drafts')); d['w:leg-press'].at -= 25 * 3600e3; A.store.set('nl_drafts', JSON.stringify(d));
  assert(!t.run("viewExercise('mon', 'leg-press')").includes('value="60"'));
};
cases['use: an old date never comes back under a newly typed weight'] = async () => {
  const A = phone(server(), 'A'), t = A.open(); await settle();
  const type = (key, value, kind = 'text') => t.run(`keepDraft({ value: '${value}', type: '${kind}', dataset: { draft: '${key}' } })`);
  const date = () => t.run("viewExercise('mon', 'leg-press')").match(/id="ld"[^>]*value="([^"]*)"/)[1], today = t.run('todayISO()');
  type('d:leg-press', '2026-01-05', 'date'); type('w:leg-press', '40'); assert.strictEqual(date(), '2026-01-05');
  type('w:leg-press', ''); type('w:leg-press', '55'); assert.strictEqual(date(), today);
  // the date on the screen is what counts: chosen first, then the weight cleared and typed anew
  const box = `document.querySelector('#app [data-draft="d:leg-press"]')`;
  t.run(`${box}.value = '2026-01-06'`); type('w:leg-press', ''); type('w:leg-press', '56'); assert.strictEqual(date(), '2026-01-06');
  t.run(`${box}.value = todayISO()`); type('w:leg-press', '57'); assert.strictEqual(date(), today);
  // cardio: the date stays while one of the two is still there
  t.run(`document.querySelector('#app [data-draft="d:x"]').value = '2026-01-07'`); type('m:x', '20'); type('s:x', '900'); type('m:x', '');
  assert.strictEqual(t.run("draft('d:x')"), '2026-01-07'); type('s:x', ''); assert.strictEqual(t.run("draft('d:x')"), undefined);
};
cases['use: a weight typed on an earlier day says so, one of today does not'] = async () => {
  const t = phone(server(), 'A').open(); await settle();
  t.run("startSession('mon'); keepDraft({ value: '50', type: 'text', dataset: { draft: 'q:leg-press' } }); keepDraft({ value: '50', type: 'text', dataset: { draft: 'w:leg-press' } })");
  const both = () => [t.run("viewSession('mon')"), t.run("viewExercise('mon', 'leg-press')")].map((h) => /[Tt]yped (this )?yesterday/.test(h));
  assert.deepStrictEqual(both(), [false, false]);
  // the same moment, looked at after midnight
  t.run("{ const d = load(LS.drafts, {}); for (const k in d) d[k].at = new Date().setHours(0, 0, 0, 0) - 60e3; save(LS.drafts, d); }");
  if (new Date().getHours() < 23) assert.deepStrictEqual(both(), [true, true]);
};
// ── a typing slip in a weight ──
const lifter = async (...before) => { // a phone with these weights logged for leg press, one a day, the last one yesterday
  const srv = server(), A = phone(srv, 'A'), t = A.open(); await settle(); t.run('confetti = () => {}; CSS = { escape: (s) => s }');
  before.forEach((w, i) => t.run(`addLog('leg-press', ${w}, null, todayISO(new Date(Date.now() - ${before.length - i} * 864e5)))`)); await settle(60);
  return { srv, A, t, n: () => t.run("logsFor('leg-press').length") - before.length, last: () => Number(t.run("logsFor('leg-press')[0].weight")), asked: () => t.run("$('#ask-leg-press').innerHTML") };
};
const typeAnd = { quick: (t, w) => t.run(`location.hash = '#session/mon'; $('#qlw-leg-press').value = '${w}'; quickLog('leg-press')`), page: (t, w) => t.run(`location.hash = '#ex/mon/leg-press'; $('#lw').value = '${w}'; $('#ld').value = todayISO(); fullLog('mon', 'leg-press')`) };
const waits = (t) => t.run("isAsked('q:leg-press') || isAsked('w:leg-press')");
const age = (t) => t.run("{ const d = drafts(); for (const k in d) if (d[k].asked) d[k].asked -= 5000; save(LS.drafts, d); if (FINISH_TAP) FINISH_TAP.at -= 5000; }"); // a moment later, not a double tap
cases['use: 425 instead of 42.5 asks once, with the likely weight as a tap, and never blocks'] = async () => {
  for (const [where, put] of Object.entries(typeAnd)) {
    const key = (where === 'quick' ? 'q' : 'w') + ':leg-press';
    const start = async () => { const x = await lifter(37.5, 40); x.t.run("startSession('mon')"); return x; };
    let x = await start(); put(x.t, '425'); assert.strictEqual(x.n(), 0, where + ': not logged yet'); x.t.run(`askYes('leg-press', '${key}'); askGuess('leg-press', '${key}')`); assert.strictEqual(x.n(), 0, 'the second tap of a double tap is no answer'); assert.deepStrictEqual(j(x.t.run('ACTIVE.done')), [], 'not ticked either');
    assert.match(x.asked(), /425kg\? Last time it was 40kg[\s\S]*Not logged yet/); assert.match(x.asked(), /42\.5kg/);
    x.t.run(`ASK_AT = 0; askGuess('leg-press', '${key}')`); assert.strictEqual(x.last(), 42.5, where); assert.strictEqual(x.n(), 1); assert.strictEqual(waits(x.t), false); assert.strictEqual(x.t.run('liftingPower()'), 43);
    x = await start(); put(x.t, '425'); x.t.run(`ASK_AT = 0; askYes('leg-press', '${key}')`); assert.strictEqual(x.last(), 425, where + ': yes is yes'); assert.strictEqual(x.n(), 1);
    x.t.run(`ASK_AT = 0; askYes('leg-press', '${key}'); ASK_AT = 0; askGuess('leg-press', '${key}')`); assert.strictEqual(x.n(), 1, 'an answer given already does not count twice');
    // the same button again, a moment later, is a yes as well; a double tap is not
    x = await start(); put(x.t, '425'); put(x.t, '425'); assert.strictEqual(x.n(), 0, 'double tap'); age(x.t); put(x.t, '425'); assert.strictEqual(x.last(), 425); assert.strictEqual(x.n(), 1);
    // corrected by hand: the question is over; another slip asks again
    x = await start(); put(x.t, '425'); put(x.t, '42,5'); assert.strictEqual(x.last(), 42.5); assert.strictEqual(waits(x.t), false);
    x = await start(); put(x.t, '425'); put(x.t, '4250'); assert.strictEqual(x.n(), 0); assert.match(x.asked(), /4250kg\?[\s\S]*42\.5kg/);
    // nothing likely to offer: change it, or yes
    x = await start(); put(x.t, '99'); assert.strictEqual(x.n(), 0); assert(!/It's/.test(x.asked())); assert.match(x.asked(), /Change it/); x.t.run(`ASK_AT = 0; askGuess('leg-press', '${key}')`); assert.strictEqual(x.n(), 0); assert(waits(x.t), 'until she changes it');
  }
};
cases['use: a set waiting for its answer never goes without a word: other box, other screen, restart, and the number changed'] = async () => {
  const x = await lifter(40), { A } = x; let { t } = x; t.run("startSession('mon')"); typeAnd.quick(t, '425');
  const row = () => t.run("lastRenderKey = null; location.hash = '#session/mon'; render(); $('#app').innerHTML"), seen = (h) => /value="425"/.test(h) && /425kg\? Last time it was 40kg/.test(h);
  t.run("toggleQuick(getDay('mon').exercises.find(e => e.id !== 'leg-press').id)"); assert(waits(t), 'another box opened'); assert(seen(row()));
  // away and back, and the way out says so; also after another message
  t.run("lastRenderKey = '#session/mon'; $('#toast').hidden = true; location.hash = '#prs'; render()"); assert.match(t.run("$('#toast').textContent"), /425kg for Leg Press is not logged yet/i); assert(seen(row()));
  assert.match(t.run("viewDay('mon')"), /not logged yet/); assert(seen(t.run("viewExercise('mon', 'leg-press')")), 'on its own page as well');
  A.close(); t = A.open(); await settle(); t.run('confetti = () => {}; CSS = { escape: (s) => s }'); assert(seen(row()), 'after a restart');
  t.run("ASK_AT = 0; askYes('leg-press', 'q:leg-press')"); assert.strictEqual(t.run("Number(lastLog('leg-press').weight)"), 425); assert.strictEqual(waits(t), false); assert(!seen(row()));
  typeAnd.quick(t, '4250'); assert(waits(t)); t.run("keepDraft({ value: '42', type: 'text', dataset: { draft: 'q:leg-press' } })"); assert.strictEqual(waits(t), false, 'she is changing it');
};
cases['use: Finish goes to the question first; a second tap, or the answer, finishes'] = async () => {
  const done = (t) => t.run('SESSIONS.length');
  for (const how of ['again', 'answer', 'nothing ticked']) {
    const { t, n } = await lifter(40); t.run("startSession('mon')"); if (how !== 'nothing ticked') t.run("toggleDone(getDay('mon').exercises.find(e => e.id !== 'leg-press').id)"); typeAnd.quick(t, '425');
    let asks = 0; t.run('globalThis').__c = () => { asks++; return true; }; t.run('confirm = () => __c()');
    t.run('finishSession(); finishSession()'); assert.strictEqual(done(t), 0, how); assert(t.run('!!ACTIVE')); assert.strictEqual(asks, 0); assert.match(t.run("$('#ask-leg-press').innerHTML"), /Not logged yet\. Tap Finish again/);
    if (how === 'answer') { t.run("ASK_AT = 0; askGuess('leg-press', 'q:leg-press')"); t.run('finishSession()'); assert.strictEqual(n(), 1); } else { age(t); t.run('finishSession()'); assert.strictEqual(n(), 0); assert(waits(t), 'what she typed is still there'); }
    assert.strictEqual(done(t), how === 'nothing ticked' ? 0 : 1); assert.strictEqual(t.run('ACTIVE'), null);
  }
};
cases['use: taking the exercise away while a set of it waits says so first'] = async () => {
  for (const act of ["removeEx('mon', 'leg-press')", "toggleKind('mon', 'leg-press')", "applyTemplate('mon', 0)", "LIBRARY.push({ cat: 'x', items: ['Leg Press'] }); pickToggle('mon', LIBRARY.length - 1, 0)"]) {
    const { t } = await lifter(40); t.run("getDay('mon').exercises.find(e => e.id === 'leg-press').name = 'Leg Press'; startSession('mon')"); typeAnd.quick(t, '425');
    let said = ''; t.run('globalThis').__c = (m) => { said += m; return false; }; t.run('confirm = (m) => __c(m)'); t.run(act);
    assert.match(said, /425kg for Leg Press is not logged yet/, act); assert(t.run("!!getEx('mon', 'leg-press') && !isCardioEx(getEx('mon', 'leg-press'))"), act + ': no is no'); assert(waits(t));
  }
};
cases['use: a set with its own date waits on its page; in the workout it is not taken for one of today'] = async () => {
  const { t, n } = await lifter(40); t.run("keepDraft({ value: '425', type: 'text', dataset: { draft: 'w:leg-press' } }); { const d = drafts(); d['w:leg-press'].asked = 1; d['d:leg-press'] = { v: '2026-01-05', at: Date.now() }; save(LS.drafts, d); }");
  t.run("startSession('mon')"); assert.match(t.run("viewSession('mon')"), /425kg\?[\s\S]*this one is for 5 Jan/); assert(!/value="425"/.test(t.run("viewSession('mon')")), 'not in the box of today'); assert.match(t.run("viewExercise('mon', 'leg-press')"), /425kg\?[\s\S]*value="2026-01-05"/);
  t.run("location.hash = '#session/mon'; $('#qlw-leg-press').value = '42.5'; quickLog('leg-press')"); assert.strictEqual(n(), 1); assert(waits(t), 'the other set still waits'); assert.match(t.run("viewExercise('mon', 'leg-press')"), /425kg\?[\s\S]*value="2026-01-05"/);
};
cases['use: Finish sees every waiting set: one of the exercise page with a past date, also when the workout box holds something else'] = async () => {
  for (const answer of ['again', 'yes', 'guess', 'change']) {
    const { t, n } = await lifter(40); t.run("const type = (k, v, kind = 'text') => keepDraft({ value: v, type: kind, dataset: { draft: k + ':leg-press' } }); type('w', '425'); type('d', '2026-01-05', 'date'); location.hash = '#ex/mon/leg-press'; $('#lw').value = '425'; $('#ld').value = '2026-01-05'; fullLog('mon', 'leg-press')"); assert(waits(t));
    t.run("startSession('mon'); type('q', '41'); toggleDone(getDay('mon').exercises.find(e => e.id !== 'leg-press').id); $('#qlw-leg-press').value = '41'; finishSession()");
    assert(t.run('!!ACTIVE'), 'not finished yet'); assert.match(t.run("$('#ask-leg-press').innerHTML"), /425kg\?[\s\S]*this one is for 5 Jan( \d+)?\. Tap Finish again/);
    if (answer === 'again') { age(t); t.run('finishSession()'); assert.strictEqual(t.run('ACTIVE'), null); assert(waits(t)); continue; }
    t.run(`ASK_AT = 0; ${answer === 'yes' ? 'askYes' : 'askGuess'}('leg-press', 'w:leg-press')`);
    if (answer === 'change') continue;
    assert.strictEqual(n(), 1); const row = j(t.run("LOGS[LOGS.length - 1]")); assert.deepStrictEqual([row.weight, row.logged_at], [answer === 'yes' ? 425 : 42.5, '2026-01-05'], 'under its own day');
    assert.strictEqual(t.run("draft('q:leg-press')"), '41', 'what the workout box holds stays'); assert.strictEqual(t.run("ACTIVE.done.includes('leg-press')"), false, 'not a tick of today'); assert.strictEqual(waits(t), false);
  }
};
cases['use: two sets of one exercise wait, one here and one on its page: both are asked, each is logged once'] = async () => {
  const { t, n } = await lifter(40); t.run("startSession('mon')"); typeAnd.quick(t, '425'); t.run("{ const d = drafts(); d['w:leg-press'] = { v: '500', at: Date.now(), asked: 1 }; d['d:leg-press'] = { v: '2026-01-05', at: Date.now() }; save(LS.drafts, d); }");
  t.run('finishSession()'); assert.match(t.run("$('#ask-leg-press').innerHTML"), /425kg\?[\s\S]*500kg\?/);
  t.run("ASK_AT = 0; askYes('leg-press', 'q:leg-press')"); assert.strictEqual(n(), 1); assert(waits(t)); t.run("ASK_AT = 0; askYes('leg-press', 'w:leg-press'); ASK_AT = 0; askYes('leg-press', 'w:leg-press')"); assert.strictEqual(n(), 2); assert.strictEqual(waits(t), false);
};
cases['use: a day picked on the page for a set from the workout stays with it, and lasts as long'] = async () => {
  const { t } = await lifter(40); t.run("startSession('mon')"); typeAnd.quick(t, '425');
  t.run("location.hash = '#ex/mon/leg-press'; $('#lw').dataset = { draft: 'q:leg-press' }; keepDraft({ value: '2026-01-05', type: 'date', dataset: { draft: 'd:leg-press' } })");
  for (const view of ["viewExercise('mon', 'leg-press')", "viewSession('mon')"]) assert.match(t.run(view), /425kg\?[\s\S]*this one is for 5 Jan/, view); assert.match(t.run("viewExercise('mon', 'leg-press')"), /value="2026-01-05"/);
};
cases['use: a set that waited more than a day says once that it was dropped'] = async () => {
  const { t, A } = await lifter(40); t.run("startSession('mon')"); typeAnd.quick(t, '425'); const d = JSON.parse(A.store.get('nl_drafts')); for (const k in d) d[k].at -= 25 * 3600e3; A.store.set('nl_drafts', JSON.stringify(d));
  const said = () => t.run("$('#toast').hidden = true; $('#toast').textContent = ''; newDay(); $('#toast').textContent");
  assert.match(said(), /425kg for Leg Press waited a day and was not logged/i); assert.strictEqual(said(), ''); assert.strictEqual(waits(t), false);
};
cases['use: no question the first time, after bodyweight, after a warm-up, or for a normal step up'] = async () => {
  const quiet = [[[], 425], [[0], 60], [[60, 20], 62.5], [[60, 20], 60], [[2.5], 5], [[2], 6], [[5], 12.5], [[10], 25], [[20], 39], [[40], 80], [[40], 0], [[40], 4]];
  for (const [had, w] of quiet) for (const put of Object.values(typeAnd)) { const x = await lifter(...had); x.t.run("startSession('mon')"); put(x.t, String(w)); assert.strictEqual(x.n(), 1, `${had} then ${w}`); assert.strictEqual(x.last(), w); }
  const asks = [[[40], 425], [[40], 400], [[2], 20], [[7.5], 75], [[20], 100], [[60, 20], 200], [[40, 0], 425], [[60], 9999]];
  for (const [had, w] of asks) { const x = await lifter(...had); x.t.run("startSession('mon')"); typeAnd.quick(x.t, String(w)); assert.strictEqual(x.n(), 0, `${had} then ${w}`); }
};
cases['use: a wrong record taken out also corrects the PR, the lifting power, its line and the month, on both phones'] = async () => {
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = A.open(), b = B.open(); await settle(); for (const t of [a, b]) t.run('confetti = () => {}; CSS = { escape: (s) => s }');
  a.run("addLog('leg-press', 40, null, todayISO()); startSession('mon')"); typeAnd.quick(a, '425'); a.run("ASK_AT = 0; askYes('leg-press', 'q:leg-press')"); await settle(60); b.run(SYNC); await settle(60);
  for (const t of [a, b]) assert.strictEqual(t.run('liftingPower()'), 425);
  a.run("delLog(LOGS.find(l => Number(l.weight) === 425).id)"); typeAnd.page(a, '42.5'); assert.match(a.run("$('#toast').textContent"), /New PR — 42\.5kg/); await settle(60); b.run(SYNC); await settle(60);
  for (const t of [a, b]) {
    assert.strictEqual(Number(t.run("bestLog('leg-press').weight")), 42.5); assert.strictEqual(t.run('liftingPower()'), 43); assert.strictEqual(t.run("powerSeries().pop().total"), 42.5);
    assert.strictEqual(t.run("personalBests().find(b => b.id === 'leg-press').disp"), '42.5kg'); assert.strictEqual(t.run('monthlyRecap().prs'), 2); assert.strictEqual(t.run('monthlyRecap().volume'), 83);
  }
};
cases['use: a date of another year says so'] = async () => {
  const t = phone(server(), 'A').open(), y = new Date().getFullYear(); await settle();
  assert.strictEqual(t.run(`fmtDate('${y}-01-05')`), '5 Jan'); assert.strictEqual(t.run(`fmtDate('${y - 1}-12-31')`), `31 Dec ${y - 1}`);
};
cases['use: more than 1000 lifts all reach the phone'] = async () => {
  const srv = server();
  for (let i = 0; i < 2300; i++) srv.logs.set('r' + i, { id: 'r' + i, exercise_id: 'leg-press', logged_at: '2026-12-01', weight: 20, note: null, created_at: '' });
  const A = phone(srv, 'A'), t = A.open(); await settle(60);
  assert.strictEqual(t.run('LOGS.length'), 2300);
};
cases['use: steps typed as 1 500 or 1,500 are 1500'] = async () => {
  const A = phone(server(), 'A'), t = A.open(); await settle();
  for (const [min, steps] of [['25', '1500'], ['25', '1 500'], ['25,4', '1,500'], ['25', '1\u00a0500']]) {
    t.run(`confetti = () => {}; $('#cmin').value = '${min}'; $('#csteps').value = '${steps}'; $('#cd').value = '2026-12-30'; fullCardio('thu', 'x')`);
    assert.strictEqual(t.run('LOGS[LOGS.length - 1].note'), '{"min":25,"steps":1500}', steps);
  }
};
cases['use: Start again on the same day carries on; starting another day keeps the first'] = async () => {
  const A = phone(server(), 'A'), t = A.open(); await settle();
  tick(t, 'mon', 2); t.run("startSession('mon')");
  assert.strictEqual(t.run('ACTIVE.done.length'), 2, 'ticks kept');
  t.run("startSession('thu')");
  assert.deepStrictEqual(workouts(t), [['mon', 2]]);
  t.run("startSession('fri')"); // nothing ticked on Thursday: no workout
  assert.deepStrictEqual(workouts(t), [['mon', 2]]);
};
cases['use: back to a workout of earlier today: the ticks are there again and it stays one workout'] = async () => {
  const srv = server(), A = phone(srv, 'A'), t = A.open(); await settle();
  tick(t, 'mon', 2); t.run("startSession('tue')"); await settle();
  t.run("startSession('mon')");
  assert.strictEqual(t.run('ACTIVE.done.length'), 2, 'ticks shown again');
  t.run("toggleDone(getDay('mon').exercises[2].id); finishSession()"); await settle(60);
  const cloud = () => [...srv.sessions.values()].map((s) => [s.day_id, s.exercises_done]);
  for (const w of [workouts(t), cloud()]) assert.deepStrictEqual(w, [['mon', 3]]);
  // a tick taken off counts too, and only looking changes nothing
  t.run("startSession('mon'); toggleDone(getDay('mon').exercises[0].id); finishSession()"); await settle(60);
  for (const w of [workouts(t), cloud()]) assert.deepStrictEqual(w, [['mon', 2]]);
  t.run("startSession('mon'); startSession('tue')"); await settle(60);
  assert.deepStrictEqual(cloud(), [['mon', 2]]); assert.strictEqual(t.run('PENDING.length'), 0);
  // another device: it only knows the number, so the larger one stays
  const B = phone(srv, 'B'), b = B.open(); await settle(60);
  tick(b, 'mon', 1); b.run('finishSession()'); await settle(60); assert.deepStrictEqual(cloud(), [['mon', 2]]);
  tick(b, 'mon', 4); b.run('finishSession()'); await settle(60);
  assert.deepStrictEqual(cloud(), [['mon', 4]]);
  // undone, or on another date: a new workout
  t.run('sync()'); await settle(60); t.run("undoWorkout(SESSIONS[0].id)"); await settle(60);
  tick(t, 'mon', 1); t.run('finishSession()'); await settle(60); assert.deepStrictEqual(cloud(), [['mon', 1]]);
  t.run('SESSIONS[0].completed_at = new Date(Date.now() - 864e5).toISOString(); save(LS.sessions, SESSIONS)');
  tick(t, 'mon', 1); t.run('finishSession()'); assert.strictEqual(workouts(t).length, 2);
};
cases['use: a workout added to while its first save is on the way, offline, or refused: the newest number goes up'] = async () => {
  for (const how of ['slow', 'read', 'offline', 'refused']) {
    const srv = server(), A = phone(srv, 'A'), t = A.open(); await settle();
    let go; const gate = new Promise((r) => { go = r; });
    if (how === 'slow') srv.hook = ({ method, url }) => (method === 'POST' && url.includes('/sessions') ? { before: gate } : {});
    if (how === 'refused') srv.hook = ({ method, url }) => (method === 'POST' && url.includes('/sessions') ? { status: 400 } : {});
    tick(t, 'mon', 1); t.run('finishSession()'); await settle(60);
    if (how === 'read') srv.hook = ({ method, url }) => (method === 'GET' && url.includes('/sessions') ? { after: gate } : {});
    if (how === 'read') { t.run('sync()'); await settle(); }
    if (how === 'offline') A.offline();
    t.run("startSession('mon'); toggleDone(getDay('mon').exercises[1].id); finishSession()"); await settle();
    srv.hook = null; go(); if (how === 'offline') A.reconnect(); if (how === 'refused') t.run('retrySync()'); await settle(80);
    assert.deepStrictEqual([...srv.sessions.values()].map((s) => s.exercises_done), [2], how);
    assert.deepStrictEqual(workouts(t), [['mon', 2]], how); assert.strictEqual(t.run('PENDING.length + FAILED.length'), 0, how);
  }
};
cases['use: last week\'s workout still on the screen: it is saved for last week, a tick now is today\'s'] = async () => {
  for (const what of ['render()', "toggleDone(getDay('mon').exercises[2].id); finishSession()", 'finishSession()']) {
    const A = phone(server(), 'A'), t = A.open(); await settle();
    tick(t, 'mon', 2); t.run('ACTIVE.startedAt -= 7 * 864e5; ACTIVE.lastAt -= 7 * 864e5; save(LS.active, ACTIVE)');
    t.run("location.hash = '#session/mon'; " + what); await settle();
    const got = j(t.run('SESSIONS.map((s) => [Math.round((Date.now() - Date.parse(s.completed_at)) / 864e5), s.exercises_done])')).sort((x, y) => y[0] - x[0]);
    assert.deepStrictEqual(got, what.startsWith('toggle') ? [[7, 2], [0, 1]] : [[7, 2]], what);
    assert(!A.store.has('nl_active'), what);
  }
};
// ticked two and finished, opened again and ticked a third, then removed; the phone is opened hours later
const removedWhileOpen = async (by, [finished, ticked, removed, opened], then = () => {}) => {
  setClock(finished);
  const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), t = A.open(); await settle();
  tick(t, 'mon', 2); t.run('finishSession()'); await settle(60);
  t.run("startSession('mon')"); setClock(ticked); t.run("toggleDone(getDay('mon').exercises[2].id)");
  if (by.endsWith('closed')) A.close();
  setClock(removed);
  if (by === 'this phone') t.run('undoWorkout(SESSIONS[0].id)');
  else { const b = B.open(); await settle(60); b.run('undoWorkout(SESSIONS[0].id)'); await settle(60); if (A.tabs.length) t.run('sync()'); }
  await settle(60); A.close();
  setClock(opened); await then(A, B, srv);
  const u = A.open(); await settle(80);
  return { srv, A, B, u };
};
const NOON = ['2026-12-30T12:00:00', '2026-12-30T12:05:00', '2026-12-30T12:30:00', '2026-12-30T19:30:00'];
const MIDNIGHT = ['2026-12-30T23:50:00', '2026-12-31T00:05:00', '2026-12-31T00:10:00', '2026-12-31T08:00:00'];
cases['use: a removed workout stays removed, also when it was open again with a new tick'] = async () => {
  for (const [when, times] of [['noon', NOON], ['over midnight', MIDNIGHT]]) for (const by of ['this phone', 'laptop', 'laptop, phone closed']) {
    const { srv, u } = await removedWhileOpen(by, times), why = `${by}, ${when}`;
    assert.deepStrictEqual(workouts(u), [], why); assert.strictEqual(srv.sessions.size, 0, why); assert.strictEqual(u.run('PENDING.length'), 0, why);
  }
};
cases['use: removed over midnight, and the phone first opens without internet or beside other workouts: it stays removed'] = async () => {
  for (const other of [false, true]) {
    const { srv, A, u } = await removedWhileOpen('laptop, phone closed', MIDNIGHT, async (a, B) => { if (other) { finish(B.tabs[0], 'wed'); await settle(60); } a.online = false; });
    assert.strictEqual(workouts(u).length, 2, 'offline nothing is known yet, so nothing is lost');
    A.close(); const v = A.open(); await settle(60); A.reconnect(); await settle(80);
    assert.deepStrictEqual(workouts(v), other ? [['wed', 1]] : []); assert.strictEqual(srv.sessions.size, other ? 1 : 0); assert.strictEqual(v.run('PENDING.length + FAILED.length'), 0);
  }
};
cases['use: exercises done after midnight stay when only the workout of the evening before is removed later'] = async () => {
  for (const refused of [false, true]) {
    setClock(MIDNIGHT[0]); const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), t = A.open(); await settle();
    tick(t, 'mon', 2); t.run('finishSession()'); await settle(60);
    t.run("startSession('mon')"); setClock(MIDNIGHT[1]); t.run("toggleDone(getDay('mon').exercises[2].id)"); A.close();
    setClock(MIDNIGHT[3]); if (refused) srv.hook = ({ method, url }) => (method === 'POST' && url.includes('/sessions') ? { lose: true } : {});
    const u = A.open(); await settle(80); const b = B.open(); await settle(60);
    assert.deepStrictEqual(workouts(b).map((w) => w[1]).sort(), [1, 2], 'both days are there');
    b.run('undoWorkout(SESSIONS.find((s) => s.exercises_done === 2).id)'); await settle(60);
    srv.hook = null; u.run('sync()'); await settle(80);
    assert.deepStrictEqual(workouts(u), [['mon', 1]]); assert.deepStrictEqual([...srv.sessions.values()].map((s) => s.exercises_done), [1]);
  }
};
cases['use: a phone that was offline does not lower a workout that grew on the laptop since'] = async () => {
  for (const how of ['offline', 'refused']) {
    const srv = server(), A = phone(srv, 'A'), B = phone(srv, 'B'), a = A.open(); await settle();
    tick(a, 'mon', 1); a.run('finishSession()'); await settle(60);
    if (how === 'offline') A.offline(); else srv.hook = ({ phone: p, method, url }) => (p === 'A' && method === 'POST' && url.includes('/sessions') ? { status: 400 } : {});
    a.run("startSession('mon'); toggleDone(getDay('mon').exercises[1].id); finishSession()"); await settle(60);
    const b = B.open(); await settle(60); await new Promise((r) => setTimeout(r, 5));
    tick(b, 'mon', 4); b.run('finishSession()'); await settle(60);
    srv.hook = null; if (how === 'offline') A.reconnect(); else a.run('retrySync()'); await settle(80);
    assert.deepStrictEqual([...srv.sessions.values()].map((s) => s.exercises_done), [4], how);
    assert.deepStrictEqual(workouts(a), [['mon', 4]], how); assert.strictEqual(a.run('PENDING.length + FAILED.length'), 0, how);
  }
};
cases['use: a workout opened again and finished after midnight: each exercise counts once'] = async () => {
  for (const extra of [1, 0]) {
    const srv = server(), A = phone(srv, 'A'), t = A.open(); await settle();
    const clock = (s) => t.run(`(() => { const R = globalThis.RealDate || (globalThis.RealDate = Date), off = new R('${s}').getTime() - R.now(); globalThis.Date = class extends R { constructor(...a) { super(...(a.length ? a : [R.now() + off])); } static now() { return R.now() + off; } }; })()`);
    clock('2026-12-30T23:50:00'); tick(t, 'mon', 2); t.run('finishSession()');
    t.run("startSession('mon')"); clock('2026-12-31T00:05:00');
    if (extra) t.run("toggleDone(getDay('mon').exercises[2].id)");
    t.run('finishSession()'); await settle(60);
    assert.deepStrictEqual([...srv.sessions.values()].map((s) => s.exercises_done).sort(), extra ? [1, 2] : [2]);
    assert(!A.store.has('nl_active'));
  }
};
for (const way of ['reconnect', 'restart', 'backup']) {
  cases[`1 stale plan, different days (${way})`] = async () => {
    const { srv, A, a, b } = await pair();
    A.offline(); addEx(a, 'mon', 'Monday move'); await settle();
    addEx(b, 'tue', 'Tuesday move'); await settle();
    let t = a;
    if (way === 'restart') { A.close(); A.online = true; t = A.open(); }
    else if (way === 'backup') { A.online = true; t.run('retrySync()'); }
    else A.reconnect();
    await settle();
    for (const where of [serverNames(srv, 'mon'), names(t, 'mon')]) assert(where.includes('Monday move'), 'Monday kept');
    for (const where of [serverNames(srv, 'tue'), names(t, 'tue')]) assert(where.includes('Tuesday move'), 'Tuesday kept');
  };
}
cases['1 stale plan, same day, both kept and a true clash is saved'] = async () => {
  const { srv, A, a, b } = await pair();
  A.offline(); addEx(a, 'mon', 'From A'); a.run(`getDay('mon').focus = 'A focus'; savePlan()`); await settle(); await new Promise((r) => setTimeout(r, 5));
  addEx(b, 'mon', 'From B'); b.run(`getDay('mon').focus = 'B focus'; savePlan()`); rmEx(b, 'mon', 'leg-press'); await settle();
  A.reconnect(); await settle();
  const got = serverNames(srv, 'mon');
  assert(got.includes('From A') && got.includes('From B'), 'both additions');
  assert(!got.includes('Leg Press'), 'removal stays removed');
  assert.strictEqual(srv.plan.data.days[0].focus, 'B focus', 'newer of a real clash');
  assert(conflicts(A).length, 'the other version is kept');
};
cases['1 queue made by the old app is merged after the update'] = async () => {
  const { srv, A, a, b } = await pair(OLD);
  A.offline(); addEx(a, 'mon', 'Old offline move'); await settle(); await new Promise((r) => setTimeout(r, 5));
  addEx(b, 'tue', 'Tuesday move'); await settle();
  const id = finish(a, 'mon'); const lid = log(a, 40);
  A.close(); A.online = true; const t = A.open(); await settle();
  assert(srv.sessions.has(id) && srv.logs.has(lid), 'waiting rows went up');
  assert(ids(t, 'SESSIONS').includes(id) && ids(t, 'LOGS').includes(lid));
  assert(serverNames(srv, 'tue').includes('Tuesday move'), 'newer plan not overwritten');
  const kept = JSON.stringify(conflicts(A));
  assert(serverNames(srv, 'mon').includes('Old offline move') || kept.includes('Old offline move'), 'older edit still on the phone');
};
cases['1 a phone still on the old app overwrites; the next new phone puts it back'] = async () => {
  const srv = server();
  const A = phone(srv, 'A'), B = phone(srv, 'B');
  const b0 = B.open(OLD); await settle(); addEx(b0, 'sat', 'Seed'); await settle();
  const a = A.open(); await settle();
  B.offline(); addEx(b0, 'mon', 'Stale edit'); await new Promise((r) => setTimeout(r, 5));
  addEx(a, 'tue', 'Newer move'); await settle();
  B.reconnect(); await settle();
  assert(!serverNames(srv, 'tue').includes('Newer move'), 'the old app does overwrite');
  a.timers.forEach((f) => f()); a.run(SYNC); await settle();
  assert(serverNames(srv, 'tue').includes('Newer move'), 'put back');
};

cases['2 locked first start, reload, unlock: the real routine is not replaced'] = async () => {
  const { srv } = await pair();
  const before = JSON.stringify(srv.plan); srv.writes.length = 0;
  const C = phone(srv, 'C', { key: false });
  C.open(); await settle(); C.close();
  const c = C.open(); await settle();
  c.run(`(async () => { for (const k of '123456789012') await pinPress(k); })()`); await settle();
  assert.strictEqual(JSON.stringify(srv.plan), before);
  assert.deepStrictEqual(srv.writes, []);
  assert(names(c, 'sat').includes('Seed move'));
};
cases['2 first read fails on a new phone, it restarts: nothing replaced'] = async () => {
  const { srv } = await pair();
  const before = JSON.stringify(srv.plan); srv.writes.length = 0;
  const C = phone(srv, 'C'); C.offline(); C.open(); await settle(); C.close();
  C.online = true; const c = C.open(); await settle();
  assert.strictEqual(JSON.stringify(srv.plan), before);
  assert(names(c, 'sat').includes('Seed move'));
};
cases['2 starter plan already stuck in an old queue is dropped'] = async () => {
  const { srv } = await pair();
  const C = phone(srv, 'C', { key: false });
  C.open(OLD); await settle(); C.close();
  assert(C.store.get('nl_pending').includes('plan'), 'old app queued the starter');
  C.store.set('nats_device_key', '123456789012');
  const c = C.open(); await settle();
  assert(serverNames(srv, 'sat').includes('Seed move'));
  assert(names(c, 'sat').includes('Seed move'));
};
cases['2 editing the starter before the first read keeps the real routine and the edit'] = async () => {
  const { srv } = await pair();
  const C = phone(srv, 'C'); C.offline(); const c = C.open(); await settle();
  addEx(c, 'tue', 'Early edit'); await settle(); C.reconnect(); await settle();
  assert(serverNames(srv, 'sat').includes('Seed move') && serverNames(srv, 'tue').includes('Early edit'));
};

for (const way of ['reconnect', 'restart', 'backup']) {
  cases[`3 lost reply, undone elsewhere, retried (${way})`] = async () => {
    const { srv, A, a, b } = await pair();
    srv.hook = (r) => (r.phone === 'A' && r.method === 'POST' && r.url.includes('/sessions') ? { lose: true } : null);
    const id = finish(a, 'mon'); await settle();
    assert(srv.sessions.has(id));
    A.offline(); srv.hook = null;
    b.run(SYNC); await settle(); b.run(`undoWorkout('${id}')`); await settle();
    let t = a;
    for (let i = 0; i < 2; i++) {
      if (way === 'restart') { A.close(); A.online = true; t = A.open(); }
      else if (way === 'backup') { A.online = true; t.run('retrySync()'); }
      else A.reconnect();
      await settle();
    }
    assert(!srv.sessions.has(id), 'stays off the server');
    assert(!ids(t, 'SESSIONS').includes(id), 'stays off the phone');
    assert.strictEqual(t.run('sessionsThisWeek().length'), 0);
  };
}
cases['3 rejected add then Undo stays gone after Back up'] = async () => {
  const { srv, a } = await pair();
  srv.hook = (r) => (r.method === 'POST' && r.url.includes('/sessions') ? { status: 400 } : null);
  const id = finish(a, 'mon'); await settle();
  assert.strictEqual(a.run('FAILED.length'), 1);
  a.run(SYNC); await settle();
  assert(ids(a, 'SESSIONS').includes(id), 'a refused row stays on the phone');
  a.run(`undoWorkout('${id}')`); await settle(); srv.hook = null;
  a.run('retrySync()'); await settle();
  assert(!srv.sessions.has(id) && !ids(a, 'SESSIONS').includes(id));
};
cases['3 undoing the only session: a stale phone does not upload it again'] = async () => {
  const { srv, A, a, b } = await pair();
  const id = finish(a, 'mon'); await settle(); b.run(SYNC); await settle();
  A.offline(); b.run(`undoWorkout('${id}')`); await settle();
  A.reconnect(); await settle();
  assert.strictEqual(srv.sessions.size, 0); assert.deepStrictEqual(ids(a, 'SESSIONS'), []);
};

for (const order of ['session first', 'log first']) {
  cases[`4 two offline tabs, ${order}: both changes arrive once`] = async () => {
    const { srv, A, a } = await pair();
    const a2 = A.open(); await settle();
    A.offline();
    let sid, lid;
    // the second tab has not yet heard about the first one's write
    if (order === 'session first') { sid = finish(a, 'mon'); lid = log(a2, 20); addEx(a, 'mon', 'Tab one'); addEx(a2, 'tue', 'Tab two'); }
    else { lid = log(a2, 20); sid = finish(a, 'mon'); addEx(a2, 'tue', 'Tab two'); addEx(a, 'mon', 'Tab one'); }
    await settle(); A.close(); A.online = true; A.open(); await settle();
    assert.deepStrictEqual([...srv.sessions.keys()], [sid]);
    assert.deepStrictEqual([...srv.logs.keys()], [lid]);
    assert(serverNames(srv, 'mon').includes('Tab one') && serverNames(srv, 'tue').includes('Tab two'), 'both plan edits');
  };
}

for (const action of ['undo', 'finish', 'both']) {
  cases[`5 slow start-up read, ${action} meanwhile`] = async () => {
    const { srv, A, a } = await pair();
    const old = finish(a, 'mon'), other = finish(a, 'tue'); await settle(); A.close();
    let release; const gate = new Promise((r) => (release = r));
    srv.hook = (r) => (r.method === 'GET' && r.url.includes('/plan') ? { after: gate } : null);
    const t = A.open(); await settle();
    if (action !== 'finish') t.run(`undoWorkout('${old}')`);
    if (action !== 'undo') finish(t, 'wed');
    await settle(); release(); srv.hook = null; await settle(60);
    assert.deepStrictEqual(ids(t, 'SESSIONS'), [...srv.sessions.keys()].sort());
    assert.strictEqual(srv.sessions.has(old), action === 'finish');
    assert(srv.sessions.has(other));
    assert.strictEqual(srv.sessions.size, action === 'finish' ? 3 : action === 'undo' ? 1 : 2);
  };
}

cases['6 reconnect reads; a failed refresh is not shown as backed up'] = async () => {
  const { srv, A, a, b } = await pair();
  const mon = finish(a, 'mon'); log(a, 5); await settle(); b.run(SYNC); await settle();
  A.offline();
  b.run(`undoWorkout('${mon}')`); finish(b, 'tue'); log(b, 15); await settle();
  srv.hook = (r) => (r.phone === 'A' ? { status: 503 } : null);
  A.reconnect(); await settle();
  assert.strictEqual(a.run('syncState()'), 'pending');
  assert(/old weights/.test(a.run('syncWarning()')), 'says it may be stale');
  srv.hook = null; a.timers.forEach((f) => f()); await settle();
  assert.strictEqual(a.run('syncState()'), 'ok');
  assert.strictEqual(a.run(`lastLog('leg-press').weight`), 15);
  assert.strictEqual(a.run('SESSIONS[0].day_id'), 'tue');
};

cases['7 plan reply lost, then removed again offline: stays removed'] = async () => {
  const { srv, A, a } = await pair();
  srv.hook = (r) => (r.phone === 'A' && r.method === 'PATCH' ? { lose: true } : null);
  addEx(a, 'mon', 'Short lived'); await settle();
  assert(serverNames(srv, 'mon').includes('Short lived'));
  A.offline(); srv.hook = null;
  rmEx(a, 'mon', 'short-lived'); await settle(); A.reconnect(); await settle();
  assert(!serverNames(srv, 'mon').includes('Short lived'));
};
cases['7 plan reply lost, another phone removes it, then this phone comes back'] = async () => {
  const { srv, A, a, b } = await pair();
  srv.hook = (r) => (r.phone === 'A' && r.method === 'PATCH' ? { lose: true } : null);
  addEx(a, 'mon', 'Short lived'); await settle();
  A.offline(); srv.hook = null; addEx(a, 'tue', 'Still waiting');
  b.run(SYNC); await settle(); rmEx(b, 'mon', 'short-lived'); await settle();
  A.close(); A.online = true; A.open(); await settle();
  assert(!serverNames(srv, 'mon').includes('Short lived'), 'stays removed');
  assert(serverNames(srv, 'tue').includes('Still waiting'));
};
cases['7 two phones writing the plan at the same moment'] = async () => {
  const { srv, a, b } = await pair();
  let release; const gate = new Promise((r) => (release = r));
  srv.hook = (r) => (r.method === 'PATCH' ? { before: gate } : null);
  addEx(a, 'mon', 'Same time A'); addEx(b, 'mon', 'Same time B'); await settle();
  release(); srv.hook = null; await settle(80);
  const got = serverNames(srv, 'mon');
  assert(got.includes('Same time A') && got.includes('Same time B'));
};
cases['7 an edit typed while a write is in the air is not lost'] = async () => {
  const { srv, a } = await pair();
  let release; const gate = new Promise((r) => (release = r));
  srv.hook = (r) => (r.method === 'PATCH' ? { after: gate } : null);
  addEx(a, 'mon', 'First'); await settle();
  addEx(a, 'mon', 'Second'); release(); srv.hook = null; await settle(80);
  assert(serverNames(srv, 'mon').includes('Second') && names(a, 'mon').includes('Second'));
  assert.strictEqual(a.run('PENDING.length'), 0);
};

cases['7 one side reordering keeps its order exactly'] = async () => {
  const { srv, a } = await pair();
  addEx(a, 'sat', 'Second'); await settle();
  a.run(`getDay('sat').exercises.unshift({ id: 'first', name: 'First' }); savePlan()`); await settle();
  assert.deepStrictEqual(serverNames(srv, 'sat'), ['First', 'Seed move', 'Second']);
};

/* ── random interleavings ── */
cases['killed between saving the merge base and the plan: the other phone keeps its change'] = async () => {
  for (const at of ['nl_plan', 'nl_plan_base']) {
    const { srv, A, a, b } = await pair();
    A.offline(); addEx(a, 'mon', 'A move'); await settle();
    addEx(b, 'tue', 'B move'); await settle();
    a.run(`const _s = localStorage.setItem.bind(localStorage); localStorage.setItem = (k, v) => { if (k === (typeof LS === 'object' && '${at}' === 'nl_plan_base' ? LS.base : LS.plan) && !window.done) { window.done = 1; throw new Error('killed'); } _s(k, v); }`);
    A.reconnect(); await settle();
    assert(a.run('window.done'), 'the kill never happened');
    A.close(); const t = A.open(); await settle(); t.run(SYNC); await settle();
    assert(serverNames(srv, 'tue').includes('B move'), `${at}: B move reverted`);
    assert(serverNames(srv, 'mon').includes('A move'), `${at}: A move lost`);
  }
};
async function random(seed) {
  let x = seed * 2654435761 % 2147483647 || 1;
  const rnd = (n) => (x = (x * 48271) % 2147483647) % n;
  const pick = (a) => a[rnd(a.length)];
  const srv = server();
  const phones = ['A', 'B', 'C'].map((n) => phone(srv, n));
  for (const p of phones) { p.open(); await settle(); }
  phones[0].open(); await settle();
  const gates = [];
  srv.hook = (r) => {
    const k = rnd(20);
    if (k === 0) return { lose: true };
    if (k === 1) return { status: 503 };
    if (k < 6) { let go; const g = new Promise((res) => (go = res)); gates.push(go); return k < 4 ? { before: g } : { after: g }; }
    return null;
  };
  const made = { logs: new Set(), sessions: new Set() }, gone = new Set(), added = new Set(), removed = new Set();
  const trace = [];
  for (let step = 0; step < 60; step++) {
    const p = pick(phones);
    const t = p.tabs.length ? pick(p.tabs) : p.open();
    if (rnd(3)) t.deliver();
    const what = pick(['log', 'session', 'del', 'undo', 'add', 'add', 'rm', 'offline', 'online', 'online', 'restart', 'sync', 'release', 'release', 'release', 'tick']);
    trace.push(`${p.name}:${what}`);
    if (what === 'log') made.logs.add(log(t, rnd(100)));
    else if (what === 'session') made.sessions.add(finish(t, pick(['mon', 'tue', 'wed'])));
    else if (what === 'del' || what === 'undo') {
      t.run('reloadRows()');
      const have = ids(t, what === 'del' ? 'LOGS' : 'SESSIONS');
      if (have.length) { const id = pick(have); gone.add(id); t.run(`${what === 'del' ? 'deleteLog' : 'deleteSession'}('${id}')`); }
    } else if (what === 'add') { t.run('reloadPlan()'); const n = `X${seed} ${step}`; addEx(t, pick(['mon', 'tue']), n); added.add(n); }
    else if (what === 'rm') {
      t.run('reloadPlan()');
      const day = pick(['mon', 'tue']);
      const mine = j(t.run(`getDay('${day}').exercises.filter(e => e.name.startsWith('X'))`));
      if (mine.length) { const e = pick(mine); removed.add(e.name); rmEx(t, day, e.id); }
    } else if (what === 'offline') p.offline();
    else if (what === 'online') p.reconnect();
    else if (what === 'restart') { p.close(); p.open(); }
    else if (what === 'sync') t.run(SYNC);
    else if (what === 'tick') t.timers.forEach((f) => f());
    else if (gates.length) gates.splice(rnd(gates.length), 1)[0]();
    await settle(rnd(4));
  }
  srv.hook = null;
  for (let i = 0; i < 4; i++) {
    gates.splice(0).forEach((g) => g());
    for (const p of phones) { if (!p.tabs.length) p.open(); p.online = true; p.tabs.forEach((t) => t.deliver()); p.tabs[0].run(SYNC); await settle(80); }
  }
  const why = `seed ${seed}: ${trace.join(' ')}`;
  const plan = ['mon', 'tue'].flatMap((d) => serverNames(srv, d));
  for (const n of added) assert.strictEqual(plan.includes(n), !removed.has(n), `${why}\nexercise ${n}`);
  for (const [table, set] of Object.entries(made)) {
    const want = [...set].filter((id) => !gone.has(id)).sort();
    assert.deepStrictEqual([...srv[table].keys()].sort(), want, `${why}\nserver ${table}`);
    for (const p of phones) assert.deepStrictEqual(ids(p.tabs[0], table.toUpperCase()), want, `${why}\n${p.name} ${table}`);
  }
  for (const p of phones) {
    for (const d of ['mon', 'tue']) assert.deepStrictEqual(names(p.tabs[0], d).sort(), serverNames(srv, d).sort(), `${why}\n${p.name} ${d}`);
    assert.strictEqual(p.tabs[0].run('PENDING.length'), 0, `${why}\n${p.name} queue`);
    p.close();
  }
}

if (require.main !== module) module.exports = { server, phone, settle };
else (async () => {
  let bad = 0;
  for (const [name, fn] of Object.entries(cases).filter(([n]) => !process.env.ONLY || n.includes(process.env.ONLY))) {
    setClock(START);
    try { await fn(); console.log('ok  ', name); } catch (e) { bad++; console.log('FAIL', name, '-', String(e.message).split('\n')[0]); }
  }
  setClock(START);
  const seeds = Number(process.env.SEEDS || 150), from = Number(process.env.FROM || 1);
  let failed = [];
  for (let s = from; s < from + seeds; s++) {
    try { await random(s); } catch (e) { failed.push(s); if (failed.length === 1) console.log(e.message.slice(0, 2500)); }
  }
  console.log(`random interleavings: ${seeds - failed.length}/${seeds} ok${failed.length ? ' failed seeds ' + failed.slice(0, 15) : ''}`);
  console.log(bad || failed.length ? `FAILED (${bad} cases, ${failed.length} seeds)` : `PASS (${Object.keys(cases).length} cases)`);
  process.exit(bad || failed.length ? 1 : 0);
})();
