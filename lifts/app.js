/* ═══════════════════════ Nats Lifts ═══════════════════════
   Single-file app: hash router, localStorage-first storage,
   background sync to Supabase. Built with love by Jade. */

'use strict';

/* ── config ── */
const SB_URL = 'https://vvwcoixzelxabsoopfgi.supabase.co';
const SB_KEY = 'sb_publishable_medZIxUFr1VOZMti1HUybQ_u4aWIRfl';
const LS = { plan: 'nl_plan', logs: 'nl_logs', sessions: 'nl_sessions', pending: 'nl_pending', active: 'nl_active', synced: 'nl_last_sync', failed: 'nl_failed', base: 'nl_plan_base', deleted: 'nl_deleted', conflicts: 'nl_conflicts', device: 'nl_device', ticks: 'nl_ticks', drafts: 'nl_drafts', own: 'nl_own' };

/* ── default plan (Monday is Nats' real list; Tue–Fri are sensible
      starters — everything is editable in the app) ── */
const EPOCH = '1970-01-01T00:00:00.000Z'; // a freshly-seeded default must LOSE to any real remote plan
function defaultPlan() {
  const ex = (names) => names.map((n) => ({ id: slug(n), name: n }));
  return {
    updatedAt: EPOCH,
    days: [
      { id: 'mon', label: 'Monday', short: 'Mon', emoji: '🍑', focus: 'Glute Focus', minMin: 60, maxMin: 150,
        exercises: ex(['Hip Thrusts & KAS Glute Bridges', 'Glute Extensions', 'Hip Abduction ×3', 'Smith Machine RDL',
          'Smith Machine Elevated Reverse Lunges', 'Smith Machine Bulgarian Squats', 'Step Ups', 'Kick Backs', 'Leg Press']) },
      { id: 'tue', label: 'Tuesday', short: 'Tue', emoji: '💪', focus: 'Upper Body — Pull & Push', minMin: 60, maxMin: 90,
        exercises: ex(['Lat Pulldown', 'Seated Cable Row', 'Assisted Pull-Ups', 'Bicep Curls', 'Shoulder Press',
          'Chest Press', 'Lateral Raises', 'Tricep Pushdowns']) },
      { id: 'wed', label: 'Wednesday', short: 'Wed', emoji: '🦵', focus: 'Lower Body — Everything Legs', minMin: 60, maxMin: 120,
        exercises: ex(['Barbell Squats', 'Leg Press', 'Leg Extensions', 'Hamstring Curls', 'Hip Adduction',
          'Walking Lunges', 'Calf Raises']) },
      { id: 'thu', label: 'Thursday', short: 'Thu', emoji: '🔥', focus: 'Weighted Abs + Cardio', minMin: 45, maxMin: 75,
        exercises: ex(['Cable Crunches', 'Weighted Decline Sit-Ups', 'Russian Twists', 'Hanging Knee Raises',
          'Weighted Plank', 'StairMaster 20–30 min']) },
      { id: 'fri', label: 'Friday', short: 'Fri', emoji: '⚡', focus: 'Glutes / Legs', minMin: 60, maxMin: 120,
        exercises: ex(['Hip Thrusts', 'Sumo Squats', 'Romanian Deadlifts', 'Hip Abduction', 'Walking Lunges',
          'Glute Kickbacks', 'Hamstring Curls']) },
      { id: 'sat', label: 'Saturday', short: 'Sat', emoji: '✨', focus: 'Your Pick', minMin: 45, maxMin: 90,
        note: 'Set a focus and add exercises 💗', exercises: [] },
      { id: 'sun', label: 'Sunday', short: 'Sun', emoji: '🌿', focus: 'Rest / Your Pick', minMin: 45, maxMin: 90,
        note: 'Rest day, or a bonus session — your call 💗', exercises: [] },
    ],
    templates: [], // Nats' own saved templates (built-ins live in TEMPLATES)
  };
}

/* Which curated emojis show in the day emoji picker */
const DAY_EMOJIS = ['🍑', '🦵', '💪', '🔥', '⚡', '✨', '🏋️', '🏃‍♀️', '🌸', '🌿', '💗', '🫀', '🥇', '🌙', '☀️', '💎', '🧘‍♀️', '🦶'];

/* Cardio / non-weight exercises are logged as time + steps → pace (steps/min). */
function looksCardio(name) { return /stair|treadmill|elliptical|cycl|spin bike|rowing machine|stepper|jog|\brun\b/i.test(String(name)); }
const isCardioEx = (e) => e && e.kind === 'cardio';
function cardioOf(l) {
  try { const o = JSON.parse(l.note); if (o && (o.min != null || o.steps != null)) { const min = Number(o.min) || 0, steps = Number(o.steps) || 0; return { min, steps, pace: min ? steps / min : 0 }; } } catch { }
  return null;
}
const fmtPace = (p) => Math.round(p) + ' spm';
const fmtDur = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`);

/* ── tiny helpers ── */
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2));
const todayISO = (d = new Date()) => { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (iso) => { const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number); return `${d} ${MONTHS[m - 1]}${y === new Date().getFullYear() ? '' : ' ' + y}`; };
const fmtDateFull = (iso) => { const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
const fmtW = (w) => (Number(w) === 0 ? 'BW' : String(Number(w)) + 'kg'); // 0 = bodyweight / empty bar
const parseW = (s) => parseFloat(String(s).replace(',', '.'));
const parseCount = (s) => parseInt(String(s).replace(/[\s.,]/g, ''), 10); // "1 500" and "1,500" are 1500, not 1

function mondayOf(date) {
  const d = new Date(date); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

/* ── local state ── */
const load = (k, fb) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? fb; } catch { return fb; } };
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

/* Storage is shared by every open tab, so memory is only a copy of it: each change
   re-reads first, applies itself, then writes, all in one synchronous step. */
let PLAN = load(LS.plan, null);
let PLAN_SEEN = load(LS.plan, null); // the stored plan as this tab last read or wrote it
let ACTIVE = load(LS.active, null); // {dayId, startedAt, done:[]}
let LOGS, SESSIONS, PENDING, FAILED, DELETED, BASE;
// FAILED = ops the cloud permanently rejected (quarantined, never lost)
// DELETED = ids she removed {id: when}; shared through the plan row so no phone re-adds them
// BASE = the plan this phone and the cloud last agreed on, for merging edits
let SYNC_STATE = navigator.onLine ? 'pending' : 'offline';

const isAdd = (op) => op.t === 'log' || op.t === 'session';
const isDel = (op) => op.t === 'dellog' || op.t === 'delsession';
const opKey = (op) => `${op.t}:${op.row ? op.row.id : op.id || ''}`;
function bury(ids) {
  for (const id in ids) if (!DELETED[id]) DELETED[id] = ids[id];
  const all = Object.keys(DELETED);
  if (all.length > 2000) all.sort((a, b) => DELETED[a].localeCompare(DELETED[b])).slice(0, all.length - 2000).forEach((id) => delete DELETED[id]);
}
function reloadRows() {
  LOGS = load(LS.logs, []);
  SESSIONS = load(LS.sessions, []);
  PENDING = load(LS.pending, []);
  FAILED = load(LS.failed, []);
  DELETED = load(LS.deleted, {});
  BASE = load(LS.base, null);
  // a delete queued by an older version of the app has no tombstone yet
  PENDING.forEach((p) => { if (isDel(p)) bury({ [p.id]: new Date().toISOString() }); });
}
function reloadPlan() {
  const p = load(LS.plan, null);
  if (p) { PLAN = p; PLAN_SEEN = clone(p); }
}
function storePlan() { save(LS.plan, PLAN); PLAN_SEEN = clone(PLAN); }
// Order matters if the phone dies halfway: the record of the change goes first.
function persistRows() { save(LS.deleted, DELETED); save(LS.pending, PENDING); save(LS.failed, FAILED); save(LS.logs, LOGS); save(LS.sessions, SESSIONS); }

/* ── plan merge ── */
const clone = (v) => (v === undefined || v === null ? v : JSON.parse(JSON.stringify(v)));
// the database reorders object keys, so compare with keys sorted
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((n) => [n, x[n]])) : x));
const same = (a, b) => canon(a) === canon(b);
const content = (p) => ({ days: p.days, templates: p.templates || [] });
const ts = (iso) => Date.parse(iso || '') || 0;
const nextStamp = (...after) => new Date(Math.max(Date.now(), ...after.map((a) => (a ? ts(a) + 1 : 0)))).toISOString();

// one value: whoever changed it wins; if both did, the newer edit wins and we note it
function pick3(base, mine, theirs, m) {
  if (same(mine, theirs) || same(theirs, base)) return mine;
  if (same(mine, base)) return theirs;
  m.lost = true;
  return m.mineNewer ? mine : theirs;
}
function mergeFields(base, mine, theirs, m, skip) {
  const out = {};
  for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    if (k === skip) continue;
    const v = pick3((base || {})[k], mine[k], theirs[k], m);
    if (v !== undefined) out[k] = v;
  }
  return out;
}
// a list: additions from both sides stay, removals from either side stick
function mergeList(base, mine, theirs, keyOf, item, m) {
  // only one side touched it: take that side exactly, order included
  if (same(theirs, base)) return mine || [];
  if (same(mine, base)) return theirs || [];
  const index = (list) => { const seen = {}; return new Map((list || []).map((x) => { const k = keyOf(x); seen[k] = (seen[k] || 0) + 1; return [`${k}#${seen[k]}`, x]; })); };
  const B = index(base), M = index(mine), T = index(theirs);
  const common = (A, C) => [...A.keys()].filter((k) => C.has(k));
  const iMoved = !same(common(M, B), common(B, M));
  const order = new Set(iMoved ? [...M.keys(), ...T.keys()] : [...T.keys(), ...M.keys()]);
  const out = [];
  for (const k of order) {
    const b = B.get(k), x = M.get(k), y = T.get(k);
    if (x && y) out.push(item(b, x, y, m));
    else if (!b) out.push(x || y);
    else if (!same(x || y, b)) { m.lost = true; out.push(x || y); } // edited here, removed there: keep it
  }
  return out;
}
function mergeDay(base, mine, theirs, m) {
  const day = mergeFields(base, mine, theirs, m, 'exercises');
  day.exercises = mergeList(base && base.exercises, mine.exercises, theirs.exercises, (e) => e.id, (b, x, y) => mergeFields(b, x, y, m), m);
  return day;
}
const isStarter = (p) => same(content(migratePlan(clone(p))), content(migratePlan(defaultPlan())));
function mergePlan(base, mine, theirs, mineNewer) {
  const m = { mineNewer, lost: false };
  mine = migratePlan(clone(mine)); theirs = migratePlan(clone(theirs));
  if (!base) {
    // Nothing to compare against (a queue left by the older app). The untouched
    // starter plan is never an edit; otherwise the newer whole plan wins.
    if (isStarter(mine)) return { plan: theirs, lost: false };
    return { plan: mineNewer ? mine : theirs, lost: !same(content(mine), content(theirs)) };
  }
  base = migratePlan(clone(base));
  const plan = mergeFields(base, mine, theirs, m, 'days');
  plan.days = mergeList(base.days, mine.days, theirs.days, (d) => d.id, mergeDay, m);
  plan.templates = mergeList(base.templates, mine.templates, theirs.templates, (t) => t.name, (b, x, y) => pick3(b, x, y, m), m);
  plan.templatesSeeded = !!(mine.templatesSeeded || theirs.templatesSeeded);
  return { plan, lost: m.lost };
}
// the plan that lost a clash is kept on the phone and goes out with "Download my data"
function keepConflict(plan) {
  const list = load(LS.conflicts, []);
  list.push({ at: new Date().toISOString(), plan });
  save(LS.conflicts, list.slice(-10));
  toast('Your plan was changed in two places. Kept the newest change 💗');
}

reloadRows();

// names this phone inside the plan row, so it can tell later that a write whose
// reply never arrived did get there, even after another phone has written since
const ME = load(LS.device, null) || uuid();
save(LS.device, ME);

/* ── data accessors ── */
const getDay = (id) => PLAN.days.find((d) => d.id === id);
const getEx = (dayId, exId) => { const d = getDay(dayId); return d && d.exercises.find((e) => e.id === exId); };
function logsFor(exId) {
  return LOGS.filter((l) => l.exercise_id === exId)
    .sort((a, b) => (b.logged_at + (b.created_at || '')).localeCompare(a.logged_at + (a.created_at || '')));
}
function bestLog(exId) {
  const ls = logsFor(exId); if (!ls.length) return null;
  return ls.reduce((m, l) => (Number(l.weight) > Number(m.weight) ? l : m), ls[0]);
}
// cardio logs carry {min,steps} in note; "best" = fastest pace (steps/min)
function cardioLogs(exId) { return logsFor(exId).map((l) => ({ l, c: cardioOf(l) })).filter((x) => x.c); }
function bestCardio(exId) {
  const cs = cardioLogs(exId); if (!cs.length) return null;
  return cs.reduce((m, x) => (x.c.pace > m.c.pace ? x : m), cs[0]);
}
// One pass over LOGS → best weight and best cardio pace per exercise id.
// Shared by lifting power + the personal-bests shelf so neither re-scans per exercise.
function bestByExercise() {
  const wbest = {}, cbest = {};
  for (const l of LOGS) {
    const c = cardioOf(l);
    if (c) { const cur = cbest[l.exercise_id]; if (!cur || c.pace > cur.pace) cbest[l.exercise_id] = { pace: c.pace, date: l.logged_at }; }
    else { const w = Number(l.weight) || 0; const cur = wbest[l.exercise_id]; if (!cur || w > cur.w) wbest[l.exercise_id] = { w, date: l.logged_at }; }
  }
  return { wbest, cbest };
}
// "Lifting power" — her combined strength: the heaviest she's hit on each lift, added up.
// Deduped by id (a lift on two days isn't double-counted); bodyweight (0) adds nothing.
function liftingPower(best) {
  best = best || bestByExercise();
  return Math.round(Object.values(best.wbest).reduce((s, x) => s + x.w, 0));
}
// Lifting power over time, one cumulative point per day she logged (bests are
// monotonic, so the line only rises) — feeds the sparkline under the power card.
function powerSeries() {
  const wl = LOGS.filter((l) => cardioOf(l) === null).slice()
    .sort((a, b) => (a.logged_at + (a.created_at || '')).localeCompare(b.logged_at + (b.created_at || '')));
  const best = {}, out = []; let lastDate = null, total = 0; // running total, adjusted by delta
  for (const l of wl) {
    const w = Number(l.weight) || 0; const prev = best[l.exercise_id];
    if (prev === undefined) { best[l.exercise_id] = w; total += w; }
    else if (w > prev) { best[l.exercise_id] = w; total += w - prev; }
    const date = String(l.logged_at).slice(0, 10);
    if (date === lastDate) out[out.length - 1].total = total; else { out.push({ date, total }); lastDate = date; }
  }
  return out;
}
// Her current best on every lift she trains, newest-achieved first (the "trophy shelf").
function personalBests() {
  const { wbest, cbest } = bestByExercise();
  const seen = new Set(), out = [];
  for (const d of PLAN.days) for (const e of d.exercises) {
    if (seen.has(e.id)) continue; seen.add(e.id);
    if (isCardioEx(e)) { const b = cbest[e.id]; if (b) out.push({ id: e.id, dayId: d.id, name: e.name, cardio: true, disp: fmtPace(b.pace), date: b.date }); }
    else { const b = wbest[e.id]; if (b && b.w > 0) out.push({ id: e.id, dayId: d.id, name: e.name, cardio: false, disp: fmtW(b.w), date: b.date }); }
  }
  out.sort((a, b) => ('' + b.date).localeCompare('' + a.date));
  return out;
}
// Most recent completed session for a day (for the "last trained" hint on day cards).
function lastSessionFor(dayId) {
  let best = null;
  for (const s of SESSIONS) if (s.day_id === dayId && (!best || s.completed_at > best.completed_at)) best = s;
  return best;
}
function agoLabel(iso) {
  const t = new Date(iso), n = new Date();
  const days = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  if (days < 14) return 'last week';
  return `${Math.floor(days / 7)}w ago`;
}
function sparkline(vals) {
  const W = 300, H = 46, pad = 5;
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const x = (i) => pad + (vals.length === 1 ? (W - 2 * pad) / 2 : (i / (vals.length - 1)) * (W - 2 * pad));
  const y = (v) => pad + (1 - (v - min) / span) * (H - 2 * pad);
  const line = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = `${line} L${x(vals.length - 1).toFixed(1)},${H} L${x(0).toFixed(1)},${H} Z`;
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ED5C86" stop-opacity="0.28"/><stop offset="100%" stop-color="#ED5C86" stop-opacity="0"/></linearGradient></defs>
    <path d="${area}" fill="url(#sg)"/>
    <path d="${line}" fill="none" stroke="#ED5C86" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="${x(vals.length - 1).toFixed(1)}" cy="${y(vals[vals.length - 1]).toFixed(1)}" r="3.5" fill="#ED5C86" stroke="#fff" stroke-width="1.5"/>
  </svg>`;
}
function sessionsThisWeek() {
  const mon = mondayOf(new Date());
  return SESSIONS.filter((s) => new Date(s.completed_at) >= mon);
}
function dayDoneThisWeek(dayId) { return sessionsThisWeek().some((s) => s.day_id === dayId); }
function thisWeekSession(dayId) { return sessionsThisWeek().find((s) => s.day_id === dayId) || null; }
function weekStreak() {
  const weekMs = 7 * 864e5, mon = mondayOf(new Date());
  const key = (d) => +mondayOf(d); // DST-safe week bucket (Monday 00:00)
  const weeks = new Set(SESSIONS.map((s) => key(new Date(s.completed_at)))); // one pass
  let streak = weeks.has(key(mon)) ? 1 : 0; // this week counts if started; a miss doesn't break it yet
  for (let w = 1; w < 520; w++) { if (weeks.has(key(new Date(+mon - w * weekMs)))) streak++; else break; }
  return streak;
}
function lastLog(exId) { const ls = logsFor(exId); return ls.length ? ls[0] : null; }
function inThisMonth(iso) {
  const now = new Date(); const s = String(iso).length > 10 ? todayISO(new Date(iso)) : String(iso); // a time is stored in UTC: 00:30 on the 1st is still last month there
  return Number(s.slice(0, 4)) === now.getFullYear() && Number(s.slice(5, 7)) === now.getMonth() + 1;
}
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function monthlyRecap() {
  const now = new Date();
  const monthLogs = LOGS.filter((l) => inThisMonth(l.logged_at));
  const monthSessions = SESSIONS.filter((s) => inThisMonth(s.completed_at));
  const volume = Math.round(monthLogs.reduce((sum, l) => sum + (Number(l.weight) || 0), 0));
  // new PRs this month = entries that set a new all-time best for their exercise
  const sorted = LOGS.slice().sort((a, b) => (a.logged_at + (a.created_at || '')).localeCompare(b.logged_at + (b.created_at || '')));
  const bestSoFar = {}; let prs = 0;
  sorted.forEach((l) => {
    const w = Number(l.weight); const prev = bestSoFar[l.exercise_id];
    const isNewBest = (prev === undefined || w > prev) && w > 0;
    if (prev === undefined || w > prev) bestSoFar[l.exercise_id] = w;
    if (isNewBest && inThisMonth(l.logged_at)) prs++;
  });
  const dayCount = {};
  monthSessions.forEach((s) => { dayCount[s.day_id] = (dayCount[s.day_id] || 0) + 1; });
  let favDay = null, favN = 0;
  for (const id in dayCount) if (dayCount[id] > favN) { favN = dayCount[id]; favDay = id; }
  return { monthName: MONTH_NAMES[now.getMonth()], workouts: monthSessions.length, prs, volume, favDay,
    hasData: monthSessions.length > 0 || monthLogs.length > 0 };
}
function funComparison(kg) {
  const items = [[6000, 'elephant', '🐘'], [2300, 'rhino', '🦏'], [1500, 'hippo', '🦛'], [500, 'horse', '🐎'],
    [450, 'grand piano', '🎹'], [190, 'lion', '🦁'], [90, 'baby panda', '🐼'], [25, 'bulldog', '🐶'], [4, 'house cat', '🐱']];
  for (const [w, label, emoji] of items) {
    if (kg >= w) { const n = Math.round(kg / w); return `that's ~${n} ${label}${n > 1 ? 's' : ''} ${emoji}`; }
  }
  return kg > 0 ? 'every kg counts 💪' : '';
}
const HOME_MESSAGES = [
  'Proud of you, Nats 💗 — Jade', 'Every rep is future-you saying thank you 💪',
  'Strong is the goal — but you\'re already there ✨', 'Go get that pump 🍑',
  'Consistency is your superpower 🔥', 'You vs you. Beat yesterday 📈',
  'Small progress is still progress 💗', 'Show up for yourself today 🌸',
  'Jade believes in you — now go lift 😘', 'Discipline looks good on you ✨',
  'One more than last time 💪', 'Your glutes called — they\'re ready 🍑',
  'Make today count, gorgeous 💗', 'Progress over perfection, always 🌷',
];
function homeMessage() {
  const now = new Date();
  const dayOfYear = Math.floor((now - new Date(now.getFullYear(), 0, 0)) / 864e5);
  return HOME_MESSAGES[dayOfYear % HOME_MESSAGES.length];
}
function bump(id, delta) {
  const el = document.getElementById(id); if (!el) return;
  let v = parseW(el.value); if (!Number.isFinite(v)) v = 0;
  v = Math.max(0, Math.round((v + delta) * 100) / 100);
  el.value = String(v); // no focus() — steppers exist to avoid the keyboard
  keepDraft(el);
}
/* Typed but not logged yet: kept on this phone for a day, so a redraw or a phone that
   closes the app doesn't lose it. Fields carry data-draft="<field>:<exercise id>". */
const drafts = () => Object.fromEntries(Object.entries(load(LS.drafts, {})).filter(([, d]) => Date.now() - d.at < 864e5));
const draft = (key) => (drafts()[key] || {}).v;
function keepDraft(el) {
  const key = el && el.dataset && el.dataset.draft; if (!key) return;
  dropOldSets();
  const all = drafts();
  const was = all[key], still = was && was.asked && parseW(was.v) === parseW(el.value); // the question is about this number only
  if (!el.value.trim() || (el.type === 'date' && el.value === todayISO())) delete all[key]; else all[key] = { v: el.value, at: Date.now(), ...(still && { asked: was.asked }) };
  // the page of one exercise: the date kept is the one on the screen next to it, and goes when nothing typed is left
  const [field, exId] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)], day = `d:${exId}`;
  if (['w', 'm', 's'].includes(field)) {
    const box = document.querySelector(`#app [data-draft="${day}"]`), on = box && box.value;
    if (!['w', 'm', 's'].some((f) => all[`${f}:${exId}`]) || on === todayISO()) delete all[day];
    else if (on) all[day] = { v: on, at: Date.now() };
  }
  // a day picked for a set that came from the workout: from now on it is one of this page, with its own date
  if (field === 'd' && all[day] && !all[`w:${exId}`] && (all[`q:${exId}`] || {}).asked) {
    all[`w:${exId}`] = all[`q:${exId}`]; delete all[`q:${exId}`];
    const box = $('#lw'); if (box && box.dataset) box.dataset.draft = `w:${exId}`;
  }
  save(LS.drafts, all);
  if ((was && was.asked && !still) || (field === 'd' && isAsked(`w:${exId}`))) drawAsk(exId);
}
// logged: what was typed for it goes, but not another set of it that still waits for an answer
function dropDrafts(exId, key) {
  dropOldSets();
  const all = drafts(), stays = (k) => k !== key && all[k] && all[k].asked;
  for (const f of ['q', 'w', 'qm', 'qs', 'm', 's', 'd']) if (!stays(`${f === 'd' ? 'w' : f}:${exId}`)) delete all[`${f}:${exId}`];
  save(LS.drafts, all);
}
// typed before midnight, looked at after it: say so, it would be logged under today
const fromYesterday = (...keys) => keys.some((k) => draft(k) && todayISO(new Date(drafts()[k].at)) !== todayISO());
const draftAttrs = (key, value = '') => `data-draft="${key}" value="${esc(draft(key) ?? value)}"`;
// a date she picked only comes back together with what she typed for it
const dateAttrs = (exId, ...fields) => `data-draft="d:${exId}" value="${esc((fields.some((f) => draft(`${f}:${exId}`)) && draft(`d:${exId}`)) || todayISO())}"`;

/* ── "425kg? Last time it was 40kg" ──
   A slip like 425 for 42.5 would become her record. Far above the last time asks once,
   right under the box; tapping Log again, or Yes, logs it as typed. The question is a mark on
   what she typed (`asked` on the draft), so it is there again after another screen or a restart. */
// null = nothing odd. Measured against the last real weight, and her best: after a warm-up set her normal weight is no surprise
function oddWeight(exId, w) {
  const had = logsFor(exId).map((l) => Number(l.weight)).filter((x) => x > 0); if (!had.length) return null;
  const last = had[0], far = w > 2 * last && w - last >= 20, tenfold = w >= 10 && w >= 9 * last;
  if (!(far || tenfold) || w <= 1.5 * Math.max(...had)) return null;
  // the decimal point forgotten, or a 0 too many: only offered when it is close to last time
  const guess = [10, 100].map((n) => Math.round((w / n) * 100) / 100).find((g) => g >= last / 2 && g <= last * 1.5);
  return { last, guess };
}
const isAsked = (key) => !!(drafts()[key] || {}).asked;
// what the box of this screen holds: q = in the workout, w = on the exercise's page. A set still waiting on the
// other one is taken over, except one with its own date in the workout, where all is today: that keeps only its question
function boxKey(exId, own) {
  const mine = `${own}:${exId}`, other = `${own === 'q' ? 'w' : 'q'}:${exId}`;
  return !draft(mine) && isAsked(other) && !(own === 'q' && draft(`d:${exId}`)) ? other : mine;
}
const keyOf = (el, own) => (el.dataset && el.dataset.draft) || own; // the box as it is drawn
// the sets waiting for an answer among these exercises, as "425kg for Leg Press"
const waitingFor = (exs) => exs.flatMap((e) => [...new Set(['q', 'w'].filter((f) => !isCardioEx(e) && isAsked(`${f}:${e.id}`)).map((f) => parseW(draft(`${f}:${e.id}`))))]
  .map((w) => `${fmtW(w)} for ${e.name}`));
const notLogged = (exs) => { const l = waitingFor(exs); return l.length ? `${l.join(' and ')} ${l.length > 1 ? 'are' : 'is'} not logged yet` : ''; };
const loseNote = (exs) => { const t = notLogged(exs); return t ? `\n${t}.` : ''; };
// true = the question is on the screen, so don't log yet
function askFirst(key, exId, w, el) {
  const d = drafts()[key];
  if (d && d.asked && parseW(d.v) === w) { const twice = Date.now() - d.asked <= 700; if (twice) showAsk(exId); return twice; } // a double tap is no answer
  if (!oddWeight(exId, w)) return false;
  keepDraft(el); // with the date next to it
  const all = drafts(), now = Date.now(); all[key] = { v: String(el.value), at: now, asked: now };
  if (all[`d:${exId}`]) all[`d:${exId}`].at = now; // the day she picked lasts as long as the set
  save(LS.drafts, all);
  showAsk(exId);
  return true;
}
const dayOf = (key) => (key[0] === 'w' && draft(`d:${key.slice(2)}`)) || todayISO();
function askHTML(exId, key) {
  const w = parseW(draft(key)), { last, guess } = oddWeight(exId, w) || {}, day = dayOf(key), args = `'${exId}','${key}'`;
  return `<div class="ask"><p>${fmtW(w)}?${last ? ` Last time it was ${fmtW(last)} 💗` : ''}<small>Not logged yet${day === todayISO() ? '' : `, this one is for ${fmtDate(day)}`}${FINISH_TAP ? '. Tap Finish again to leave it out.' : ''}</small></p>
    <button type="button" class="yes" onclick="askGuess(${args})">${guess ? `It's ${fmtW(guess)}` : 'Change it'}</button>
    <button type="button" onclick="askYes(${args})">Yes, ${fmtW(w)}</button></div>`;
}
// every set of this exercise that waits, on whichever screen it was typed
const asksHTML = (exId) => [`q:${exId}`, `w:${exId}`].filter(isAsked).map((key) => askHTML(exId, key)).join('');
const askBox = (exId) => `<div id="ask-${exId}">${asksHTML(exId)}</div>`;
function drawAsk(exId) { const el = $(`#ask-${CSS.escape(exId)}`); if (el) el.innerHTML = asksHTML(exId); return el; }
/* The second tap of a double tap on Log can land on an answer, as the question scrolls in under
   the finger. So no answer counts until it has been there, and still, for a moment. */
let ASK_AT = 0, ASK_MOVES = false; // when it last appeared or moved; our own scroll is on its way
const tooSoon = () => Date.now() - ASK_AT <= 700;
function askMoved() { if (!ASK_MOVES) return; if (tooSoon()) ASK_AT = Date.now(); else ASK_MOVES = false; }
function showAsk(exId) { ASK_AT = Date.now(); const el = drawAsk(exId); if (el) intoView(el); }
// all of it on the screen: under the progress bar that stays at the top, above the keyboard
function intoView(el) {
  if (!el.getBoundingClientRect) return;
  const r = el.getBoundingClientRect(), vv = window.visualViewport, bar = $('.session-bar');
  const top = (vv ? vv.offsetTop : 0) + (bar ? 10 + bar.offsetHeight : 0) + 10, bottom = (vv ? vv.offsetTop + vv.height : innerHeight) - 14;
  const by = r.bottom > bottom ? Math.min(r.bottom - bottom, Math.max(0, r.top - top)) : Math.min(0, r.top - top); if (!by) return;
  const page = document.documentElement;
  if (by > page.scrollHeight - innerHeight - window.scrollY && document.activeElement) document.activeElement.blur(); // no room to scroll above the keyboard: close it
  ASK_MOVES = true;
  window.scrollBy({ top: by, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
const inWorkout = () => location.hash.startsWith('#session/');
const boxOf = (exId) => $(inWorkout() ? `#qlw-${CSS.escape(exId)}` : '#lw');
// answers go through the box it was typed in; the set of the other screen has none here and is logged by itself, under its own day
const isHere = (el, exId, key) => keyOf(el, `${inWorkout() ? 'q' : 'w'}:${exId}`) === key;
const logNow = (exId) => (inWorkout() ? quickLog(exId) : fullLog(location.hash.split('/')[1], exId));
function askYes(exId, key) {
  if (tooSoon()) return;
  const el = boxOf(exId), all = drafts();
  if (!isAsked(key)) { render(); return; } // answered in another tab
  if (!isHere(el, exId, key)) { logSet(exId, parseW(all[key].v), dayOf(key), key, true); return; }
  el.value = all[key].v; all[key].asked = 1; save(LS.drafts, all);
  logNow(exId);
}
function askGuess(exId, key) {
  if (tooSoon()) return;
  const el = boxOf(exId), here = isHere(el, exId, key);
  if (!isAsked(key)) { render(); return; }
  const { guess } = oddWeight(exId, parseW(draft(key))) || {};
  if (guess && !here) { logSet(exId, guess, dayOf(key), key, true); return; }
  if (guess) { el.value = String(guess); logNow(exId); return; }
  if (!here && inWorkout()) { location.hash = `#ex/${ACTIVE.dayId}/${exId}`; return; } // it has its own day: change it on its page
  if (!here) { const all = drafts(); el.value = all[key].v; all[`w:${exId}`] = all[key]; delete all[key]; save(LS.drafts, all); drawAsk(exId); }
  const box = inWorkout() && $(`#ql-${CSS.escape(exId)}`); if (box) box.style.display = 'flex';
  el.focus(); if (el.select) el.select(); // still not logged until she changes it, so the question stays
}
// one set into the log, with all that goes with it. alone = it came from the other screen: what is typed in the box here stays
function logSet(exId, w, date, key, alone) {
  if (date > todayISO()) { toast('That date is still to come. Check the year 😊'); return; }
  const isPR = addLog(exId, w, null, date);
  if (alone) { const all = drafts(); delete all[key]; if (key[0] === 'w') delete all[`d:${exId}`]; save(LS.drafts, all); } else dropDrafts(exId, key);
  const row = !alone && inWorkout() && $(`#ql-${CSS.escape(exId)}`); if (row) row.style.display = 'none'; // this one is done: close it, the others stay open
  if (isPR && w > 0) { confetti(); toast(`New PR — ${fmtW(w)}! 🎉`); } else toast(`Logged ${fmtW(w)} ✓`);
  if (inWorkout() && date === todayISO()) { freshActive(); if (ACTIVE && !ACTIVE.done.includes(exId)) { ACTIVE.done.push(exId); saveActive(); } }
  render();
}
// drafts last a day. A set that waited that long goes too, but not without a word
function dropOldSets() {
  if (LOCKED) return;
  const now = drafts(), old = Object.entries(load(LS.drafts, {})).filter(([k, d]) => d.asked && !now[k]); if (!old.length) return;
  save(LS.drafts, now);
  sayNext(() => old.map(([k, d]) => { const e = PLAN.days.flatMap((x) => x.exercises).find((x) => x.id === k.slice(2)); return `${fmtW(parseW(d.v))}${e ? ` for ${e.name}` : ''} waited a day and was not logged`; }).join('. '));
  old.forEach(([k]) => drawAsk(k.slice(2)));
}
function sayNext(text) { // after the message that is on the screen
  const say = () => { const t = text(); if (t) toast(t); };
  if ($('#toast').hidden) say(); else setTimeout(say, 2500);
}
// leaving a screen with such a set on it, or coming back to one: say so, after any other message
function exsOn(hash) {
  const [route, a, b] = String(hash || '').replace(/^#\/?/, '').split('/'), d = getDay(a);
  return !d ? [] : route === 'session' ? d.exercises : route === 'ex' ? d.exercises.filter((e) => e.id === b) : [];
}
function sayNotLogged(...hashes) {
  const exs = [...new Set(hashes.flatMap(exsOn))];
  if (notLogged(exs)) sayNext(() => notLogged(exs));
}
let FINISH_TAP = null; // {what, at}: Finish was tapped with these sets still waiting

/* ── mutations (always local-first, then queued for sync) ── */
function savePlan() {
  reloadRows();
  const stored = load(LS.plan, null);
  // first edit on a plan that was never synced: remember what it looked like before
  if (!BASE && stored && stored.updatedAt === EPOCH) { BASE = { plan: stored, stamp: EPOCH }; save(LS.base, BASE); }
  // another tab saved since we read: keep its change as well as ours
  if (stored && PLAN_SEEN && !same(content(stored), content(PLAN_SEEN))) {
    const r = mergePlan(PLAN_SEEN, PLAN, stored, true);
    PLAN = r.plan; if (r.lost) keepConflict(stored);
  }
  PLAN.updatedAt = nextStamp(stored && stored.updatedAt, BASE && BASE.stamp);
  PENDING = PENDING.filter((p) => p.t !== 'plan').concat([{ t: 'plan' }]);
  save(LS.pending, PENDING); storePlan(); flush();
}
function addLog(exId, weight, reps, dateISO) {
  const row = { id: uuid(), exercise_id: exId, logged_at: dateISO, weight, reps: reps || null, sets: null, note: null, created_at: new Date().toISOString() };
  reloadRows();
  const prevBest = bestLog(exId);
  LOGS.push(row);
  PENDING.push({ t: 'log', row });
  persistRows(); flush();
  return !prevBest || Number(weight) > Number(prevBest.weight); // is PR?
}
function addCardioLog(exId, minutes, steps, dateISO) {
  const row = { id: uuid(), exercise_id: exId, logged_at: dateISO, weight: null, reps: null, sets: null, note: JSON.stringify({ min: minutes, steps }), created_at: new Date().toISOString() };
  reloadRows();
  const prevBest = bestCardio(exId);
  LOGS.push(row);
  PENDING.push({ t: 'log', row });
  persistRows(); flush();
  const pace = minutes ? steps / minutes : 0;
  return !prevBest || pace > prevBest.c.pace; // faster pace = PR
}
function remove(id, t) {
  reloadRows();
  bury({ [id]: new Date().toISOString() });
  const isIt = (p) => p && p.row && p.row.id === id;
  PENDING = PENDING.filter((p) => !isIt(p)).concat([{ t, id }]);
  FAILED = FAILED.filter((f) => !isIt(f.op));
  LOGS = LOGS.filter((l) => l.id !== id);
  SESSIONS = SESSIONS.filter((s) => s.id !== id);
  persistRows(); flush();
}
function deleteLog(id) { remove(id, 'dellog'); }
function addSession(dayId, done, at, of) {
  const row = { id: uuid(), day_id: dayId, completed_at: new Date(at || Date.now()).toISOString(), duration_min: null, exercises_done: done };
  reloadRows();
  SESSIONS.push(row);
  PENDING.push({ t: 'session', row, ...(of && { of }) });
  persistRows(); flush();
  return row;
}
// One workout per day and date: going back to it adds to it. Which exercises were ticked is
// kept on this phone only; without that (another device did it) the larger number stays.
function todaysWorkout(dayId, at) {
  const on = (t) => todayISO(new Date(t));
  const row = SESSIONS.find((s) => s.day_id === dayId && on(s.completed_at) === on(at));
  const t = row && load(LS.ticks, {})[row.id];
  return { row, ticks: t && t.length === row.exercises_done ? t : null };
}
// of = the finished workout these ticks were added to, when the app saves them by itself: see reconcile
function saveWorkout(a, at, of) {
  reloadRows();
  const { row: old, ticks } = todaysWorkout(a.dayId, at);
  // opened again before midnight, saved after it: what that workout already counts stays there
  const first = a.sid && !(old && old.id === a.sid) && SESSIONS.find((s) => s.id === a.sid);
  if (first) {
    const had = load(LS.ticks, {})[a.sid] || [];
    a = { ...a, done: a.done.filter((id) => !had.includes(id)) };
    if (!a.done.length) return first;
  }
  const done = old && !(ticks && a.sid === old.id) ? [...new Set([...(ticks || []), ...a.done])] : a.done;
  const mine = !old || isOwn(old);
  let row;
  if (old) {
    row = { ...old, exercises_done: ticks ? done.length : Math.max(old.exercises_done || 0, done.length),
      completed_at: new Date(Math.max(ts(old.completed_at), at)).toISOString() };
    const isIt = (p) => p && p.t === 'session' && p.row.id === row.id;
    SESSIONS = SESSIONS.map((s) => (s.id === row.id ? row : s));
    PENDING = PENDING.filter((p) => !isIt(p)).concat([{ t: 'session', row }]);
    FAILED = FAILED.filter((f) => !isIt(f.op));
    persistRows(); flush();
  } else row = addSession(a.dayId, done.length, at, of);
  const own = load(LS.own, {}), was = own[row.id] || []; delete own[row.id];
  save(LS.own, Object.fromEntries(Object.entries(own).slice(-9).concat(mine ? [[row.id, was.concat([stampOf(row)]).slice(-9)]] : [])));
  if (row.exercises_done === done.length) save(LS.ticks, Object.fromEntries(Object.entries(load(LS.ticks, {})).filter(([id]) => id !== row.id).slice(-9).concat([[row.id, done]])));
  return row;
}
function deleteSession(id) { remove(id, 'delsession'); }
/* Every tick taken off again: the workout goes, but only while it is one this phone alone wrote.
   LS.own = how it looked each time we saved it {id: [[time, number]]}. The cloud deletes it only if it
   still looks like that, and it gets no tombstone: what another device adds, now or later, stays. */
const stampOf = (s) => [ts(s.completed_at), s.exercises_done];
const isIn = (list, s) => (list || []).some((x) => same(x, stampOf(s)));
const isOwn = (s) => isIn(load(LS.own, {})[s.id], s);
// asked = the workout as it was when she was asked; false = it changed since, so it stays
function takeBack(asked) {
  reloadRows();
  const row = SESSIONS.find((s) => s.id === asked.id), own = load(LS.own, {})[asked.id];
  if (!row || !same(stampOf(row), stampOf(asked)) || !isIn(own, row)) return false;
  const isIt = (p) => p && p.t === 'session' && p.row.id === row.id;
  PENDING = PENDING.filter((p) => !isIt(p)).concat([{ t: 'takeback', id: row.id, own }]);
  FAILED = FAILED.filter((f) => !isIt(f.op));
  SESSIONS = SESSIONS.filter((s) => s.id !== row.id);
  persistRows(); flush();
  return true;
}
const TAKE_TRIES = 3; // a cloud that keeps the row anyway: stop asking and show it again
// what the cloud shows now: gone = done; as we left it = hide it, the delete still has to go; added to = it stays
function checkTakeBacks(sesRows) {
  const hide = new Set();
  PENDING = PENDING.filter((p) => {
    if (p.t !== 'takeback') return true;
    const r = (sesRows || []).find((x) => x.id === p.id);
    const ours = r && isIn(p.own, r);
    if (ours && !(p.tries >= TAKE_TRIES)) { hide.add(p.id); return true; }
    if (r) toast(ours || !p.own ? 'That workout couldn\'t be removed, so it stays 💗' : 'That workout stays: it was added to on another device 💗');
    return !r && !p.tries && !!p.own;
  });
  return hide;
}

/* ── sync engine (Supabase PostgREST, no SDK) ── */
/* Device key (2026-10-10). The publishable key above is public, so on its own it
   opens nothing: every table's RLS policy calls public.nats_ok(), which checks the
   x-nats-key header against a hash held in the database. The key itself lives only
   in this device's localStorage (entered once on the lock screen), never in code.
   Shared with /study/ (same origin, same storage key). */
const DK_LS = 'nats_device_key';
let DEVICE_KEY = (() => { try { return localStorage.getItem(DK_LS) || ''; } catch { return ''; } })();

async function sb(path, opts = {}) {
  // No key yet: behave like "offline" (status 0 = transient) so nothing queued is
  // quarantined or dropped; it all goes up once the key is entered.
  if (!DEVICE_KEY) { const e = new Error('sb no device key'); e.status = 0; throw e; }
  // a request that hangs would hold the sync lock for every tab
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20e3);
  try {
    const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
      cache: 'no-store',
      signal: ctl.signal,
      ...opts,
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'x-nats-key': DEVICE_KEY, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(`sb ${res.status} ${body.slice(0, 200)}`);
      err.status = res.status; // callers need this to tell "retry later" from "never"
      throw err;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  } finally { clearTimeout(timer); }
}

// the cloud answers with at most 1000 rows at a time, so ask until there are no more
async function sbAll(table) {
  const all = [];
  for (let last = null; ;) {
    const page = (await sb(`${table}?select=*&order=id&limit=1000${last === null ? '' : `&id=gt.${encodeURIComponent(last)}`}`)) || [];
    all.push(...page);
    const end = page.length ? page[page.length - 1].id : null;
    if (page.length < 1000 || end === last) return all;
    last = end;
  }
}

/* A 4xx (other than a timeout or a rate-limit) means the cloud will NEVER accept
   this exact row. Retrying it forever head-of-line blocks everything queued behind
   it — which is exactly what happened between 2026-07-17 and 2026-08-11: one cardio
   log with a null weight silently froze every workout after it. Permanent failures
   now get quarantined so the rest of the queue keeps moving, and they are surfaced. */
const isPermanent = (e) => e && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429;

function pushOp(op) {
  if (op.t === 'log') return sb('logs', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify([op.row]) });
  if (op.t === 'dellog') return sb(`logs?id=eq.${op.id}`, { method: 'DELETE' });
  if (op.t === 'session') return sb('sessions', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify([op.row]) });
  if (op.t === 'delsession') return sb(`sessions?id=eq.${op.id}`, { method: 'DELETE' });
  if (op.t === 'takeback') return Promise.all((op.own || []).map(([at, n]) => sb(`sessions?id=eq.${op.id}&completed_at=eq.${encodeURIComponent(new Date(at).toISOString())}&exercises_done=eq.${n}`, { method: 'DELETE' })));
  return Promise.resolve();
}

function syncState() {
  if (!navigator.onLine) return 'offline';
  if (FAILED.length) return 'error';
  return PENDING.length || READ_FAILED ? 'pending' : 'ok';
}

/* One sync = read the cloud, fold it into what is on the phone, then write. Never
   write blind: the plan row is only changed if it is still the one we just read. */
let READ_FAILED = false, LAST_READ = 0, running = null, again = false;
const withLock = (fn) => (navigator.locks ? navigator.locks.request('nl-sync', fn) : fn());
const unsent = (row) => Object.keys(DELETED).filter((id) => !((row && row.data && row.data.deleted) || {})[id]);

function mergeRows(local, remote, kind) {
  const delKind = kind === 'log' ? 'dellog' : 'delsession';
  // the same workout was added to later on another device: ours is the older one, so it doesn't go up
  const newest = new Map((remote || []).map((r) => [r.id, ts(r.completed_at)]));
  const outdated = (p) => p && p.t === 'session' && kind === 'session' && ts(p.row.completed_at) < newest.get(p.row.id);
  PENDING = PENDING.filter((p) => !outdated(p)); FAILED = FAILED.filter((f) => !outdated(f.op));
  const waiting = FAILED.map((f) => f.op).concat(PENDING).filter((p) => p && p.t === kind).map((p) => p.row);
  const rows = remote || [];
  // SAFETY: an empty cloud table against a phone full of history is never
  // "she deleted everything" — it's a rotated key, a wiped table, or a
  // restored project. Keep the phone's copy (it's the real record) and push
  // it back up, rather than deleting her training history to match.
  if (!rows.length && local.length) {
    const queued = new Set(waiting.map((r) => r.id));
    const keep = local.filter((r) => !DELETED[r.id]);
    keep.forEach((r) => { if (!queued.has(r.id)) PENDING.push({ t: kind, row: r }); });
    return keep;
  }
  const map = new Map();
  rows.forEach((r) => map.set(r.id, r));
  waiting.forEach((r) => map.set(r.id, r)); // not up yet, so newer than what the cloud has
  // a row someone removed but an old retry put back: take it out again
  rows.forEach((r) => { if (DELETED[r.id] && !PENDING.some((p) => p.t === delKind && p.id === r.id)) PENDING.push({ t: delKind, id: r.id }); });
  return [...map.values()].filter((r) => !DELETED[r.id]);
}

function reconcile(row, logRows, sesRows) {
  reloadRows(); reloadPlan(); // after the reads: anything done meanwhile counts
  if (row && row.data) {
    bury(row.data.deleted || {});
    const theirs = migratePlan(clone(row.data));
    delete theirs.deleted; delete theirs.writes;
    theirs.updatedAt = row.updated_at;
    // a write of ours that got there but whose reply we missed is what we both knew last
    if (BASE && BASE.sent) {
      const got = (row.data.writes || {})[ME] === BASE.sent.stamp || ts(BASE.sent.stamp) === ts(row.updated_at);
      if (got) BASE = { plan: BASE.sent.plan, stamp: BASE.sent.stamp };
      else delete BASE.sent;
    }
    const dirty = PENDING.some((p) => p.t === 'plan');
    // older than what we last agreed on = something overwrote it blind
    const overwritten = BASE && ts(row.updated_at) < ts(BASE.stamp);
    const adopt = () => { PLAN = theirs; BASE = { plan: theirs, stamp: row.updated_at }; };
    if (overwritten) {
      if (!same(content(theirs), content(PLAN))) {
        keepConflict(theirs);
        if (!dirty) PENDING.push({ t: 'plan' });
        PLAN.updatedAt = nextStamp(BASE.stamp);
      }
    } else if (dirty) {
      const r = mergePlan(BASE && BASE.plan, PLAN, theirs, ts(PLAN.updatedAt) > ts(row.updated_at));
      if (r.lost) keepConflict(ts(PLAN.updatedAt) > ts(row.updated_at) ? theirs : PLAN);
      const newer = PLAN.updatedAt;
      PLAN = r.plan;
      if (same(content(PLAN), content(theirs))) { PENDING = PENDING.filter((p) => p.t !== 'plan'); adopt(); }
      else { PLAN.updatedAt = nextStamp(newer, row.updated_at); BASE = { plan: theirs, stamp: row.updated_at }; }
    } else if (BASE ? ts(row.updated_at) > ts(BASE.stamp) : ts(row.updated_at) >= ts(PLAN.updatedAt) || isStarter(PLAN)) {
      adopt();
    }
    storePlan(); save(LS.base, BASE); // plan first: killed in between, the next sync merges again. The other way round it undid the other phone's change
  }
  // ticks after midnight on a workout that another device had already removed: they go with it, as before midnight.
  // Only this first read counts: once both workouts are in the cloud, removing one leaves the other
  PENDING.forEach((p) => { if (p.of && DELETED[p.of]) bury({ [p.row.id]: new Date().toISOString() }); delete p.of; });
  // rows of a deleted id never go up again
  PENDING = PENDING.filter((p) => !(isAdd(p) && DELETED[p.row.id]));
  FAILED = FAILED.filter((f) => !(f.op && f.op.row && DELETED[f.op.row.id]));
  LOGS = mergeRows(LOGS, logRows, 'log');
  const hide = checkTakeBacks(sesRows);
  SESSIONS = mergeRows(SESSIONS, sesRows, 'session').filter((s) => !hide.has(s.id));
  persistRows();
}

/* Write the plan row (her plan and/or the deleted ids). false = someone else
   wrote first, so read again. */
async function writePlan(row) {
  const dirty = PENDING.some((p) => p.t === 'plan');
  if (row && !dirty && !unsent(row).length) return true;
  const sending = !row || dirty;
  const plan = sending ? clone(PLAN) : clone(row.data);
  const stamp = !row ? plan.updatedAt : dirty ? nextStamp(row.updated_at, PLAN.updatedAt) : new Date(ts(row.updated_at) + 1).toISOString();
  plan.updatedAt = stamp; delete plan.deleted; delete plan.writes;
  const writes = { ...((row && row.data.writes) || {}) };
  if (sending) writes[ME] = stamp;
  const data = { ...plan, deleted: DELETED, writes };
  if (BASE && sending) { BASE.sent = { plan, stamp }; save(LS.base, BASE); }
  const headers = { Prefer: 'return=representation' };
  let wrote;
  if (row) {
    wrote = await sb(`plan?id=eq.1&updated_at=eq.${encodeURIComponent(row.updated_at)}`, { method: 'PATCH', headers, body: JSON.stringify({ data, updated_at: stamp }) });
  } else {
    headers.Prefer += ',resolution=ignore-duplicates'; // create only, never replace
    wrote = await sb('plan', { method: 'POST', headers, body: JSON.stringify([{ id: 1, data, updated_at: stamp }]) });
  }
  if (!wrote || !wrote.length) { if (BASE && BASE.sent) { delete BASE.sent; save(LS.base, BASE); } return false; }
  reloadRows(); reloadPlan();
  if (sending || (BASE && ts(BASE.stamp) === ts(row.updated_at))) {
    BASE = { plan: sending ? plan : BASE.plan, stamp };
    save(LS.base, BASE);
    if (same(content(PLAN), content(BASE.plan))) {
      PLAN.updatedAt = stamp; storePlan();
      PENDING = PENDING.filter((p) => p.t !== 'plan');
    } else if (PENDING.some((p) => p.t === 'plan')) { PLAN.updatedAt = nextStamp(PLAN.updatedAt, stamp); storePlan(); }
  }
  FAILED = FAILED.filter((f) => !(f.op && f.op.t === 'plan'));
  save(LS.pending, PENDING); save(LS.failed, FAILED);
  return true;
}

function quarantine(op, e) {
  FAILED.push({ op, status: e.status, why: String(e.message || ''), at: new Date().toISOString() });
  if (FAILED.length > 200) FAILED.splice(0, FAILED.length - 200);
  save(LS.failed, FAILED);
}

async function syncRound() {
  let planRows, logRows, sesRows;
  try {
    // rows first, plan second: a row already gone always has its tombstone by then
    [logRows, sesRows] = await Promise.all([sbAll('logs'), sbAll('sessions')]);
    planRows = await sb('plan?id=eq.1&select=data,updated_at');
  } catch (e) { READ_FAILED = true; throw e; }
  READ_FAILED = false; LAST_READ = Date.now();
  const row = (planRows && planRows[0]) || null;
  reconcile(row, logRows, sesRows);
  const shared = new Set(Object.keys((row && row.data && row.data.deleted) || {}));
  const sent = Object.keys(DELETED);
  try {
    if (!(await writePlan(row))) return false;
    sent.forEach((id) => shared.add(id));
  } catch (e) {
    if (!isPermanent(e)) throw e;
    // refused for good: keep the edit queued, say so, and don't block the lifts behind it
    if (!FAILED.some((f) => f.op && f.op.t === 'plan')) quarantine({ t: 'plan' }, e);
    sent.forEach((id) => shared.add(id));
  }
  for (const op of PENDING.filter((p) => p.t !== 'plan')) {
    reloadRows();
    const key = opKey(op);
    if (!PENDING.some((p) => opKey(p) === key)) continue;
    if (isDel(op) && !shared.has(op.id)) continue; // tombstone goes up first, next round
    try {
      await pushOp(op);
      reloadRows();
    } catch (e) {
      if (!isPermanent(e)) throw e; // transient (offline, 5xx) — keep the queue, retry later
      reloadRows();
      if (op.t === 'takeback') op.tries = TAKE_TRIES; else quarantine(op, e); // refused: the workout comes back, nothing is lost
    }
    // sent, but was it still ours by then? The next read tells
    if (op.t === 'takeback') { PENDING = PENDING.map((p) => (opKey(p) === key ? { ...p, tries: (op.tries || 0) + 1 } : p)); save(LS.pending, PENDING); continue; }
    // the same workout with more ticks may have been queued meanwhile: that one still has to go
    PENDING = PENDING.filter((p) => opKey(p) !== key || canon(p) !== canon(op));
    save(LS.pending, PENDING);
  }
  reloadRows();
  const planStuck = FAILED.some((f) => f.op && f.op.t === 'plan');
  return !PENDING.some((p) => p.t !== 'plan' || !planStuck);
}

async function runSync() {
  try {
    for (let i = 0; i < TAKE_TRIES + 2; i++) if (await syncRound()) break;
    if (!PENDING.length && !FAILED.length) save(LS.synced, new Date().toISOString());
    return true;
  } catch {
    return false; /* transient — the queue is intact and will be retried */
  }
}

function sync() {
  if (LOCKED || !DEVICE_KEY || !navigator.onLine) { setSync(syncState()); return Promise.resolve(); }
  if (running) { again = true; return running; }
  setSync('pending');
  running = (async () => {
    const before = snapshot();
    let ok;
    do { again = false; ok = await withLock(runSync); } while (again && ok);
    running = null;
    setSync(syncState());
    if (snapshot() !== before) refreshView();
  })().catch(() => { running = null; });
  return running;
}
const flush = () => sync();
const snapshot = () => canon([content(PLAN), LOGS.map((l) => l.id).sort(), SESSIONS.map((s) => s.id).sort()]);
// redraw with what just arrived, but never under her fingers
function refreshView() {
  if (LOCKED) return;
  const typing = Array.from(document.querySelectorAll('#app input')).some((i) => i === document.activeElement || i.value !== i.defaultValue);
  if (typing || document.querySelector('.quicklog[style*="flex"]')) { updateSyncBar(); return; }
  render();
}

/* A phone keeps the app open for days. On a new day, show today and move the date
   box along, so a lift is not saved under yesterday. */
let SHOWN_DAY = todayISO();
function newDay() {
  dropOldSets();
  const was = SHOWN_DAY; SHOWN_DAY = todayISO();
  if (SHOWN_DAY === was) return;
  document.querySelectorAll('#app input[type=date]').forEach((i) => { if (i.value === was) i.value = i.defaultValue = SHOWN_DAY; });
  refreshView();
}

/* Re-queue everything the cloud once rejected and try the whole lot again.
   Used by the "Back up now" button — after a server-side fix (like weight becoming
   nullable) the previously-doomed rows go straight through. */
function requeueFailed() {
  reloadRows();
  FAILED.forEach((f) => { if (f && f.op && !PENDING.some((p) => opKey(p) === opKey(f.op))) PENDING.push(f.op); });
  FAILED = []; save(LS.pending, PENDING); save(LS.failed, FAILED);
}
async function retrySync() {
  requeueFailed();
  toast('Backing up…');
  await sync();
  render();
  toast(syncState() === 'ok' ? 'All backed up ✓' : 'Still trying — your data is safe on this phone 💗');
}

function setSync(state) {
  SYNC_STATE = state;
  const dot = $('.sync-dot');
  if (dot) dot.className = 'sync-dot' + (state === 'ok' ? '' : ' ' + state);
  updateSyncBar();
}

/* ── the honest sync banner ──
   A coloured dot is not a warning. If her training log has stopped reaching the
   cloud, she gets told in plain words, above everything, with a way out. */
const daysSince = (iso) => (iso ? Math.floor((Date.now() - Date.parse(iso)) / 864e5) : null);
function syncWarning() {
  const stale = daysSince(load(LS.synced, null));
  if (FAILED.length) return `⚠️ ${FAILED.length} ${FAILED.length === 1 ? 'entry' : 'entries'} couldn't back up to the cloud. Nothing is lost — it's all still on this phone.`;
  if (!navigator.onLine && PENDING.length) return `📴 Offline — ${PENDING.length} change${PENDING.length === 1 ? '' : 's'} saved on this phone, they'll back up automatically.`;
  if (PENDING.length && stale !== null && stale >= 2) return `⚠️ Not backed up for ${stale} days. ${PENDING.length} change${PENDING.length === 1 ? '' : 's'} waiting.`;
  if (PENDING.length && stale === null && LOGS.length) return '⚠️ Never backed up to the cloud yet.';
  if (READ_FAILED && navigator.onLine) return "⚠️ Couldn't check the cloud just now, so this phone may be showing old weights.";
  return '';
}
function updateSyncBar() {
  const el = document.getElementById('syncbar'); if (!el) return;
  const msg = LOCKED ? '' : syncWarning();
  if (!msg) { el.hidden = true; el.innerHTML = ''; return; }
  el.innerHTML = `<span>${esc(msg)}</span><button onclick="location.hash='#settings'">Fix ›</button>`;
  el.hidden = false;
}

/* ── toast & confetti ── */
let toastTimer = null;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2400);
}
function confetti() {
  const cv = $('#confetti'); const ctx = cv.getContext('2d');
  cv.width = innerWidth; cv.height = innerHeight; cv.hidden = false;
  const colors = ['#ED5C86', '#FF8E6E', '#FFD166', '#4CB98F', '#9B8CFF'];
  const parts = Array.from({ length: 90 }, () => ({
    x: Math.random() * cv.width, y: -20 - Math.random() * cv.height * 0.4,
    vx: (Math.random() - 0.5) * 3, vy: 2.5 + Math.random() * 3.5,
    size: 5 + Math.random() * 6, rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.25,
    color: colors[(Math.random() * colors.length) | 0],
  }));
  const t0 = Date.now();
  (function tick() {
    ctx.clearRect(0, 0, cv.width, cv.height);
    parts.forEach((p) => {
      p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.fillStyle = p.color; ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
      ctx.restore();
    });
    if (Date.now() - t0 < 2000) requestAnimationFrame(tick);
    else { ctx.clearRect(0, 0, cv.width, cv.height); cv.hidden = true; }
  })();
}

/* ── shared UI bits ── */
function header() {
  return `<div class="top">
    <div class="brand">Nats <span class="heart">Lifts</span></div>
    <div class="top-actions">
      <span class="sync-dot${SYNC_STATE === 'ok' ? '' : ' ' + SYNC_STATE}" title="sync status"></span>
      <button class="icon-btn" onclick="location.hash='#settings'" aria-label="Settings">⚙️</button>
    </div>
  </div>`;
}
function backRow(title, sub, backHash, extraBtn = '') {
  return `<div class="back-row">
    <button class="back-btn" onclick="location.hash='${backHash}'" aria-label="Back">←</button>
    <div class="grow"><h1>${title}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}</div>
    ${extraBtn}
  </div>`;
}
function lastBadge(e) {
  if (waitingFor([e]).length) return '<span class="last none">not logged yet</span>';
  if (isCardioEx(e)) {
    const cs = cardioLogs(e.id);
    if (!cs.length) return `<span class="last none">—</span>`;
    const [cur, prev] = cs;
    let arrow = '';
    if (prev) { const d = cur.c.pace - prev.c.pace; arrow = d > 0.5 ? ' <span class="trend-up">↑</span>' : d < -0.5 ? ' <span class="trend-down">↓</span>' : ' <span class="trend-same">→</span>'; }
    return `<span class="last">${fmtPace(cur.c.pace)}${arrow}</span>`;
  }
  const ls = logsFor(e.id);
  if (!ls.length) return `<span class="last none">—</span>`;
  const [cur, prev] = ls;
  let arrow = '';
  if (prev) {
    const diff = Number(cur.weight) - Number(prev.weight);
    arrow = diff > 0 ? ' <span class="trend-up">↑</span>' : diff < 0 ? ' <span class="trend-down">↓</span>' : ' <span class="trend-same">→</span>';
  }
  return `<span class="last">${fmtW(cur.weight)}${arrow}</span>`;
}

/* ── view: home ── */
function viewHome() {
  const today = new Date();
  const jsDay = today.getDay(); // 0 Sun … 6 Sat
  const todayId = jsDay === 6 ? 'sat' : jsDay === 0 ? 'sun' : ['mon', 'tue', 'wed', 'thu', 'fri'][jsDay - 1];
  const goalDays = Math.max(1, PLAN.days.filter((d) => d.exercises.length).length);
  const doneCount = new Set(sessionsThisWeek().map((s) => s.day_id)).size;
  const streak = weekStreak();
  const dateStr = `${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][jsDay]}, ${today.getDate()} ${MONTHS[today.getMonth()]}`;

  const cards = PLAN.days.map((d) => {
    const done = dayDoneThisWeek(d.id);
    const isToday = d.id === todayId;
    const nEx = d.exercises.length;
    const meta = `${d.minMin}–${d.maxMin} min · ${nEx} exercise${nEx === 1 ? '' : 's'}`;
    const last = lastSessionFor(d.id);
    const rightSlot = done ? '<span class="done-tick">✅</span>'
      : last ? `<span class="last-ago">${agoLabel(last.completed_at)}</span>` : '';
    return `<button class="day-card${isToday ? ' today' : ''}" onclick="location.hash='#day/${d.id}'">
      ${isToday ? '<span class="today-chip">Today</span>' : ''}
      <span class="emoji">${d.emoji}</span>
      <span class="info">
        <span class="dayname">${esc(d.label)}</span>
        <span class="focus" style="display:block">${esc(d.focus)}</span>
        <span class="meta">${meta}</span>
      </span>
      ${rightSlot}
      <span class="chev">›</span>
    </button>`;
  }).join('');

  const power = liftingPower();
  const powerComp = funComparison(power);
  const series = powerSeries();
  const spark = series.length >= 2 ? sparkline(series.map((p) => p.total)) : '';
  const powerCard = power > 0 ? `
  <button class="power fade-in" onclick="location.hash='#prs'">
    <div class="power-top">💪 Lifting power</div>
    <div class="power-num">${power.toLocaleString()}<span>kg</span></div>
    <div class="power-sub">combined across your lifts${powerComp ? ` — ${powerComp}` : ''}</div>
    ${spark}
    <div class="power-foot">🏆 tap for your personal bests ›</div>
  </button>` : '';

  const r = monthlyRecap();
  const favEmoji = r.favDay ? (getDay(r.favDay) || {}).emoji || '—' : '—';
  const favLabel = r.favDay ? (getDay(r.favDay) || {}).short || '' : 'none yet';
  const recapCard = r.hasData ? `
  <div class="recap fade-in">
    <div class="recap-title">🗓️ ${r.monthName} so far</div>
    <div class="recap-stats">
      <div><b>${r.workouts}</b><span>workouts</span></div>
      <div><b>${r.prs}</b><span>new PRs 🏆</span></div>
      <div><b>${favEmoji}</b><span>fav day · ${esc(favLabel)}</span></div>
    </div>
  </div>` : '';

  return `${header()}
  <div class="hero fade-in">
    <div class="hi">Hey Nats 💗</div>
    <div class="date">${dateStr}</div>
    <div class="msg">${esc(homeMessage())}</div>
    <div class="stats">
      <div class="stat"><b>${SESSIONS.length}</b><span>workouts done</span></div>
      <div class="stat"><b>${streak}</b><span>week streak 🔥</span></div>
      <div class="stat"><b>${LOGS.length}</b><span>weights logged</span></div>
    </div>
    <div class="weekbar">
      <div class="lbl"><span>This week</span><span>${doneCount} / ${goalDays} days</span></div>
      <div class="bar"><i style="width:${Math.min(100, (doneCount / goalDays) * 100)}%"></i></div>
    </div>
  </div>
  ${powerCard}
  ${recapCard}
  ${cards}`;
}

/* ── view: day ── */
function viewDay(dayId) {
  const d = getDay(dayId); if (!d) { location.hash = ''; return ''; }
  const meta = `${d.minMin}–${d.maxMin} min · ${d.exercises.length} exercises`;
  const rows = d.exercises.map((e, i) => `
    <button class="ex-row" onclick="location.hash='#ex/${d.id}/${e.id}'">
      <span class="num">${i + 1}</span>
      <span class="name">${esc(e.name)}${isCardioEx(e) ? ' <span class="cardio-tag">cardio</span>' : ''}</span>
      ${lastBadge(e)}
      <span class="chev">›</span>
    </button>`).join('');
  const doneSess = thisWeekSession(dayId);
  return `${backRow(`${d.emoji} ${esc(d.focus)}`, `${esc(d.label)} · ${meta}`, '#', `<button class="pill-btn" onclick="location.hash='#edit/${d.id}'">✏️ Edit</button>`)}
  ${doneSess ? `<div class="done-banner">✅ Done this week<button onclick="undoWorkout('${doneSess.id}')">Undo</button></div>` : ''}
  ${d.note ? `<div class="day-note">${esc(d.note)}</div>` : ''}
  ${d.exercises.length ? `<button class="start-btn" onclick="startSession('${d.id}')">${ACTIVE && ACTIVE.dayId === d.id && !isStale(ACTIVE) ? 'Continue' : 'Start'} workout 💪</button>${rows}` :
    `<div class="empty">No exercises here yet.<br>Tap <b>✏️ Edit</b> to add some!</div>`}`;
}
function undoWorkout(id) {
  if (!confirm('Remove this week\'s logged workout for this day?\n(your weight history stays saved)')) return;
  deleteSession(id); toast('Workout removed'); render();
}

/* ── session mode ── */
// after this long a workout in progress was left open, not still going
const isStale = (a) => Date.now() - a.startedAt >= 6 * 3600e3;
const saveActive = () => { ACTIVE.lastAt = Date.now(); save(LS.active, ACTIVE); };
// ticked but never finished: it still happened, so count it for when she did it
function bankActive() {
  const a = ACTIVE; ACTIVE = null;
  if (a && a.done && a.done.length && (a.lastAt || !a.sid) && !(a.sid && DELETED[a.sid])) { // sid: a finished workout opened again. Without lastAt nothing was touched; removed since stays removed
    saveWorkout(a, a.lastAt || a.startedAt, a.sid);
    const d = getDay(a.dayId);
    toast(`Saved your ${d ? d.label + ' ' : ''}workout ✓`);
  }
  localStorage.removeItem(LS.active);
}
// a tick on a screen left open since an earlier workout belongs to a new one
function freshActive() { if (ACTIVE && isStale(ACTIVE)) startSession(ACTIVE.dayId); }
function startSession(dayId) {
  ACTIVE = load(LS.active, null);
  if (!ACTIVE || ACTIVE.dayId !== dayId || isStale(ACTIVE)) { // else: carry on, ticks and all
    bankActive();
    const { row, ticks } = todaysWorkout(dayId, Date.now());
    ACTIVE = { dayId, startedAt: Date.now(), done: ticks || [], ...(ticks && { sid: row.id }) };
    save(LS.active, ACTIVE);
  }
  location.hash = `#session/${dayId}`;
}
function viewSession(dayId) {
  const d = getDay(dayId); if (!d) { location.hash = ''; return ''; }
  if (ACTIVE && isStale(ACTIVE)) bankActive(); // this screen was left open: that workout is over
  // the phone's back button after Finish lands here: only the Start button starts a workout
  if (!ACTIVE || ACTIVE.dayId !== dayId) { location.replace(`#day/${dayId}`); return ''; }
  const doneSet = new Set(ACTIVE.done);
  // coming back to this screen: what was typed but not logged is open, so it is seen
  const shown = (...keys) => (location.hash !== lastRenderKey && keys.some((k) => draft(k)) ? 'flex' : 'none');
  const YESTERDAY = '<div class="cue">Typed yesterday, not logged yet</div>';
  const rows = d.exercises.map((e, i) => {
    const isDone = doneSet.has(e.id);
    const head = `<button class="ex-row${isDone ? ' done-ex' : ''}" onclick="toggleDone('${e.id}')">
        <span class="check">✓</span>
        <span class="name">${esc(e.name)}${isCardioEx(e) ? ' <span class="cardio-tag">cardio</span>' : ''}</span>
      </button>`;
    if (isCardioEx(e)) {
      const bc = bestCardio(e.id);
      const cue = bc ? `Best: <b>${fmtPace(bc.c.pace)}</b> — chase it 🔥` : 'First time — set the pace ✨';
      return `<div class="sess-item">${head}
      <div class="cue">${cue}</div>${fromYesterday(`qm:${e.id}`, `qs:${e.id}`) ? YESTERDAY : ''}
      <div class="quicklog cardio" id="ql-${e.id}" style="display:${shown(`qm:${e.id}`, `qs:${e.id}`)}">
        <input type="text" inputmode="numeric" placeholder="min" id="qlm-${e.id}" ${draftAttrs(`qm:${e.id}`)}>
        <input type="text" inputmode="numeric" placeholder="steps" id="qls-${e.id}" ${draftAttrs(`qs:${e.id}`)}>
        <button class="save" onclick="quickCardio('${e.id}')">Log</button>
      </div>
      <div class="ql-toggle"><button onclick="toggleQuick('${e.id}')">🏃‍♀️ log time + steps</button></div>
    </div>`;
    }
    const last = lastLog(e.id);
    const cue = last ? `Last: <b>${fmtW(last.weight)}</b> — beat it 💪` : 'First time — set the bar ✨';
    const prefill = last ? Number(last.weight) : '', key = boxKey(e.id, 'q');
    return `<div class="sess-item">${head}
      <div class="cue">${cue}</div>${fromYesterday(key) ? YESTERDAY : ''}
      <div class="quicklog" id="ql-${e.id}" style="display:${shown(key)}">
        <button type="button" class="step" onclick="bump('qlw-${e.id}',-2.5)" aria-label="minus 2.5">−</button>
        <input type="text" inputmode="decimal" placeholder="kg" id="qlw-${e.id}" ${draftAttrs(key, prefill)}>
        <button type="button" class="step" onclick="bump('qlw-${e.id}',2.5)" aria-label="plus 2.5">+</button>
        <button class="save" onclick="quickLog('${e.id}')">Log</button>
      </div>${askBox(e.id)}
      <div class="ql-toggle"><button onclick="toggleQuick('${e.id}')">⚖ log weight</button></div>
    </div>`;
  }).join('');
  const total = d.exercises.length;
  const done = ACTIVE.done.length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  return `${backRow(`${d.emoji} ${esc(d.focus)}`, 'Workout in progress', `#day/${dayId}`)}
  <div class="session-bar">
    <div class="row1">
      <span class="count-big"><b>${done}</b> of <b>${total}</b> done</span>
      <span class="count-pct">${pct}%</span>
    </div>
    <div class="bar track big"><i id="sess-bar" style="width:${pct}%"></i></div>
    ${done === total && total > 0 ? '<div class="all-done">All done — smash that finish button 🎉</div>' : ''}
  </div>
  ${rows}
  <button class="finish-btn" onclick="finishSession()">Finish workout 🏁</button>`;
}

function toggleDone(exId) {
  if (!ACTIVE) return;
  freshActive();
  const i = ACTIVE.done.indexOf(exId);
  if (i >= 0) ACTIVE.done.splice(i, 1); else ACTIVE.done.push(exId);
  saveActive();
  render();
}
function toggleQuick(exId) {
  const el = $(`#ql-${CSS.escape(exId)}`);
  if (el) { el.style.display = el.style.display === 'none' ? 'flex' : 'none'; const w = $(`#qlw-${CSS.escape(exId)}`); if (el.style.display === 'flex' && w) w.focus(); }
}
function quickLog(exId) {
  const box = $(`#qlw-${CSS.escape(exId)}`), key = keyOf(box, `q:${exId}`), w = parseW(box.value);
  if (!Number.isFinite(w) || w < 0) { toast('Pop in a weight first 😊'); return; }
  if (askFirst(key, exId, w, box)) return;
  logSet(exId, w, todayISO(), key);
}
function quickCardio(exId) {
  const min = Math.round(parseW($(`#qlm-${CSS.escape(exId)}`).value));
  const steps = parseCount($(`#qls-${CSS.escape(exId)}`).value);
  if (!Number.isFinite(min) || min <= 0) { toast('Pop in the minutes first 😊'); return; }
  if (!Number.isFinite(steps) || steps < 0) { toast('And the steps 😊'); return; }
  const isPR = addCardioLog(exId, min, steps, todayISO());
  dropDrafts(exId);
  toggleQuick(exId);
  const pace = fmtPace(steps / min);
  if (isPR) { confetti(); toast(`New best pace — ${pace}! 🎉`); } else toast(`Logged ${pace} ✓`);
  freshActive();
  if (ACTIVE && !ACTIVE.done.includes(exId)) { ACTIVE.done.push(exId); saveActive(); }
  render();
}
function finishSession() {
  ACTIVE = load(LS.active, null); // another tab may have finished it already
  if (!ACTIVE) { location.hash = ''; return; }
  const exs = (getDay(ACTIVE.dayId) || { exercises: [] }).exercises, open = exs.filter((e) => waitingFor([e]).length), what = waitingFor(open).join();
  if (what && !(FINISH_TAP && FINISH_TAP.what === what && Date.now() - FINISH_TAP.at > 700)) { // a set still waits for an answer: go there, Finish again is the answer too
    if (!FINISH_TAP || FINISH_TAP.what !== what) FINISH_TAP = { what, at: Date.now() };
    [...open].reverse().forEach((e) => showAsk(e.id)); // the first one last, so that is where she ends up
    return;
  }
  if (!ACTIVE.done.length) { // nothing ticked is no workout; what she typed or logged stays
    reloadRows();
    const again = SESSIONS.find((s) => s.id === ACTIVE.sid); // a finished one, with every tick taken off
    const ours = again && isOwn(again);
    if (!confirm(ours ? 'Nothing is ticked any more. Remove this workout?\n(your weight history stays saved)'
      : again ? 'Nothing is ticked here now. This workout may also count exercises from another device, so it stays as it is.\nLeave?'
      : 'Nothing is ticked yet, so this won\'t count as a workout.\nLeave anyway?')) return;
    ACTIVE = load(LS.active, null); // another tab may have been used while the question was on the screen
    if (ACTIVE && ACTIVE.done.length) { render(); return; }
    if (ours) toast(takeBack(again) ? 'Workout removed' : 'That workout was changed just now, so it stays 💗');
    ACTIVE = null; localStorage.removeItem(LS.active);
    location.hash = '';
    return;
  }
  const d = getDay(ACTIVE.dayId);
  const row = saveWorkout(ACTIVE, isStale(ACTIVE) ? ACTIVE.lastAt || ACTIVE.startedAt : Date.now());
  ACTIVE = null; localStorage.removeItem(LS.active);
  confetti();
  toast(`${d ? d.emoji + ' ' : ''}Crushed it — ${row.exercises_done} exercise${row.exercises_done === 1 ? '' : 's'} done!`);
  location.hash = '';
}

/* ── view: exercise ── */
function viewExercise(dayId, exId) {
  const d = getDay(dayId); const e = getEx(dayId, exId);
  if (!d || !e) { location.hash = dayId ? `#day/${dayId}` : ''; return ''; }
  if (isCardioEx(e)) return viewCardioExercise(d, e);
  const ls = logsFor(exId);
  const best = bestLog(exId);
  const last = ls.length ? ls[0] : null;
  const prefill = last ? Number(last.weight) : '', key = boxKey(exId, 'w');
  const hist = ls.map((l) => `
    <div class="hist-row">
      <span class="d">${fmtDate(l.logged_at)}</span>
      <span class="w">${fmtW(l.weight)}${l.reps ? ` <small>× ${l.reps}</small>` : ''}</span>
      ${best && l.id === best.id ? '<span class="pr-star">🏆</span>' : ''}
      <button class="del" onclick="delLog('${l.id}')" aria-label="Delete entry">✕</button>
    </div>`).join('');
  return `${backRow(esc(e.name), `${d.emoji} ${esc(d.label)}`, `#day/${dayId}`)}
  ${best ? `<div class="pr-card"><span class="trophy">🏆</span><div><b>${fmtW(best.weight)}${best.reps ? ` × ${best.reps}` : ''}</b><span>Personal best · ${fmtDateFull(best.logged_at)}</span></div></div>` : ''}
  <div class="card">
    <h3>Log today's lift</h3>
    <div class="log-form">
      <div class="field full"><label>Weight (kg) · 0 = bodyweight</label>
        <div class="stepper">
          <button type="button" class="step" onclick="bump('lw',-2.5)" aria-label="minus 2.5">−</button>
          <input type="text" inputmode="decimal" id="lw" placeholder="36" ${draftAttrs(key, prefill)}>
          <button type="button" class="step" onclick="bump('lw',2.5)" aria-label="plus 2.5">+</button>
        </div>
      </div>
      <div class="full">${askBox(e.id)}</div>
      <div class="field full"><label>Date</label><input type="date" id="ld" ${dateAttrs(e.id, 'w')}></div>
      <button class="log-save" onclick="fullLog('${d.id}','${e.id}')">Save lift ✨</button>
    </div>
    ${draft(key) ? `<div class="prefill-hint">${fromYesterday(key) ? 'You typed this yesterday. Check the date, then tap ✨ to save it.' : 'You typed this earlier. Tap ✨ to save it.'}</div>` : last ? `<div class="prefill-hint">Pre-filled with your last lift — tap ✨ to repeat, or nudge it up 📈</div>` : ''}
  </div>
  ${ls.length > 1 ? `<div class="card"><h3>Progress 📈</h3><div class="chart-wrap">${chartSVG(ls)}</div></div>` : ''}
  <div class="card">
    <h3>History</h3>
    ${hist || '<div class="empty">Nothing logged yet.<br>Your first entry starts the story 💗</div>'}
  </div>`;
}
function fullLog(dayId, exId) {
  const box = $('#lw'), key = keyOf(box, `w:${exId}`), w = parseW(box.value);
  const date = $('#ld').value || todayISO();
  if (!Number.isFinite(w) || w < 0) { toast('Pop in a weight first 😊'); return; }
  if (date > todayISO()) { toast('That date is still to come. Check the year 😊'); return; }
  if (askFirst(key, exId, w, box)) return;
  logSet(exId, w, date, key);
}
function viewCardioExercise(d, e) {
  const cs = cardioLogs(e.id); // [{l, c}] newest first
  const best = bestCardio(e.id);
  const hist = cs.map(({ l, c }) => `
    <div class="hist-row">
      <span class="d">${fmtDate(l.logged_at)}</span>
      <span class="w">${fmtPace(c.pace)} <small>· ${c.steps.toLocaleString()} steps · ${fmtDur(c.min)}</small></span>
      ${best && l.id === best.l.id ? '<span class="pr-star">🏆</span>' : ''}
      <button class="del" onclick="delLog('${l.id}')" aria-label="Delete entry">✕</button>
    </div>`).join('');
  return `${backRow(esc(e.name), `${d.emoji} ${esc(d.label)} · cardio`, `#day/${d.id}`)}
  ${best ? `<div class="pr-card"><span class="trophy">🏆</span><div><b>${fmtPace(best.c.pace)}</b><span>Best pace · ${best.c.steps.toLocaleString()} steps in ${fmtDur(best.c.min)} · ${fmtDateFull(best.l.logged_at)}</span></div></div>` : ''}
  <div class="card">
    <h3>Log today's cardio</h3>
    <div class="log-form">
      <div class="field"><label>Time (minutes)</label><input type="text" inputmode="numeric" id="cmin" placeholder="25" ${draftAttrs(`m:${e.id}`)}></div>
      <div class="field"><label>Steps</label><input type="text" inputmode="numeric" id="csteps" placeholder="1500" ${draftAttrs(`s:${e.id}`)}></div>
      <div class="field full"><label>Date</label><input type="date" id="cd" ${dateAttrs(e.id, 'm', 's')}></div>
      <button class="log-save" onclick="fullCardio('${d.id}','${e.id}')">Save cardio ✨</button>
    </div>
    ${fromYesterday(`m:${e.id}`, `s:${e.id}`) ? '<div class="prefill-hint">You typed this yesterday. Check the date, then tap ✨ to save it.</div>' : ''}
    <div class="prefill-hint">Pace = steps ÷ minutes. Beat your steps-per-minute to level up 📈</div>
  </div>
  ${cs.length > 1 ? `<div class="card"><h3>Pace over time 📈</h3><div class="chart-wrap">${chartSVG(cs.map((x) => ({ ...x.l, _pace: x.c.pace })), (p) => p._pace, ' spm')}</div></div>` : ''}
  <div class="card">
    <h3>History</h3>
    ${hist || '<div class="empty">Nothing logged yet.<br>Your first climb starts the story 💗</div>'}
  </div>`;
}
function fullCardio(dayId, exId) {
  const min = Math.round(parseW($('#cmin').value));
  const steps = parseCount($('#csteps').value);
  const date = $('#cd').value || todayISO();
  if (!Number.isFinite(min) || min <= 0) { toast('Pop in the minutes first 😊'); return; }
  if (!Number.isFinite(steps) || steps < 0) { toast('And the steps 😊'); return; }
  if (date > todayISO()) { toast('That date is still to come. Check the year 😊'); return; }
  const isPR = addCardioLog(exId, min, steps, date);
  dropDrafts(exId);
  const pace = fmtPace(steps / min);
  if (isPR) { confetti(); toast(`New best pace — ${pace}! 🎉`); } else toast(`Logged ${pace} ✓`);
  render();
}
function delLog(id) {
  if (!confirm('Delete this entry?')) return;
  deleteLog(id); toast('Entry deleted'); render();
}
function chartSVG(logsDesc, valOf, unit) {
  valOf = valOf || ((p) => Number(p.weight));
  unit = unit || 'kg';
  const W = 320, H = 150, padL = 44, padR = 18, padT = 18, padB = 26;
  const pts = logsDesc.slice(0, 14).reverse(); // oldest → newest, last 14
  const ws = pts.map((p) => valOf(p));
  const min = Math.min(...ws), max = Math.max(...ws);
  const span = max - min || 1;
  const x = (i) => padL + (pts.length === 1 ? (W - padL - padR) / 2 : (i / (pts.length - 1)) * (W - padL - padR));
  const y = (w) => padT + (1 - (w - min) / span) * (H - padT - padB);
  const lbl = (v) => Number(v.toFixed(unit === 'kg' ? 2 : 0)) + unit; // 22.5kg is not 23kg
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(valOf(p)).toFixed(1)}`).join(' ');
  const area = `${line} L${x(pts.length - 1).toFixed(1)},${H - padB} L${x(0).toFixed(1)},${H - padB} Z`;
  const maxW = Math.max(...ws);
  const dots = pts.map((p, i) => {
    const isPR = valOf(p) === maxW;
    return `<circle cx="${x(i).toFixed(1)}" cy="${y(valOf(p)).toFixed(1)}" r="${isPR ? 5 : 3.5}" fill="${isPR ? '#FFD166' : '#ED5C86'}" stroke="#fff" stroke-width="1.5"/>`;
  }).join('');
  const firstLbl = `<text x="${x(0)}" y="${H - 8}" font-size="10" fill="#765E6A" text-anchor="middle">${fmtDate(pts[0].logged_at)}</text>`;
  const lastLbl = pts.length > 1 ? `<text x="${W - 3}" y="${H - 8}" font-size="10" fill="#765E6A" text-anchor="end">${fmtDate(pts[pts.length - 1].logged_at)}</text>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ED5C86" stop-opacity="0.25"/><stop offset="100%" stop-color="#ED5C86" stop-opacity="0"/>
    </linearGradient></defs>
    <text x="4" y="${y(max) + 4}" font-size="10" fill="#765E6A">${lbl(max)}</text>
    <text x="4" y="${y(min) + 4}" font-size="10" fill="#765E6A">${lbl(min)}</text>
    <path d="${area}" fill="url(#ag)"/>
    <path d="${line}" fill="none" stroke="#ED5C86" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    ${dots}${firstLbl}${lastLbl}
  </svg>`;
}

/* ── exercise library (categorised) + day templates ── */
const LIBRARY = [
  { cat: '🍑 Glutes', items: ['Hip Thrusts', 'KAS Glute Bridges', 'Glute Bridges', 'Glute Extensions', 'Hip Abduction', 'Cable Kickbacks', 'Kick Backs', 'Sumo Squats', 'Bulgarian Split Squats', 'Step Ups', 'Romanian Deadlift'] },
  { cat: '🦵 Quads & Legs', items: ['Barbell Squats', 'Leg Press', 'Leg Extensions', 'Walking Lunges', 'Reverse Lunges', 'Goblet Squats', 'Hack Squats', 'Smith Machine Squats', 'Calf Raises'] },
  { cat: '🌙 Hamstrings', items: ['Hamstring Curls', 'Seated Leg Curls', 'Smith Machine RDL', 'Good Mornings', 'Stiff-Leg Deadlift'] },
  { cat: '🪶 Back', items: ['Lat Pulldown', 'Seated Cable Row', 'Assisted Pull-Ups', 'Bent-Over Row', 'Single-Arm Row', 'Face Pulls', 'Back Extensions'] },
  { cat: '💗 Chest', items: ['Chest Press', 'Incline Dumbbell Press', 'Push-Ups', 'Chest Fly', 'Cable Crossover'] },
  { cat: '🫧 Shoulders', items: ['Shoulder Press', 'Lateral Raises', 'Front Raises', 'Rear Delt Fly', 'Arnold Press', 'Upright Row'] },
  { cat: '💪 Arms', items: ['Bicep Curls', 'Hammer Curls', 'Cable Curls', 'Tricep Pushdowns', 'Overhead Tricep Extension', 'Dips'] },
  { cat: '🔥 Abs & Core', items: ['Cable Crunches', 'Weighted Decline Sit-Ups', 'Russian Twists', 'Hanging Knee Raises', 'Weighted Plank', 'Leg Raises', 'Bicycle Crunches'] },
  { cat: '🏃‍♀️ Cardio', items: ['StairMaster', 'Treadmill Incline Walk', 'Cycling', 'Rowing Machine', 'Elliptical'] },
];
const TEMPLATES = [
  { name: 'Glutes', emoji: '🍑', focus: 'Glute Focus', minMin: 60, maxMin: 120, ex: ['Hip Thrusts', 'Glute Extensions', 'Hip Abduction', 'Smith Machine RDL', 'Bulgarian Split Squats', 'Step Ups', 'Kick Backs'] },
  { name: 'Legs', emoji: '🦵', focus: 'Lower Body — Legs', minMin: 60, maxMin: 120, ex: ['Barbell Squats', 'Leg Press', 'Leg Extensions', 'Hamstring Curls', 'Walking Lunges', 'Calf Raises'] },
  { name: 'Upper Body', emoji: '💪', focus: 'Upper Body — Pull & Push', minMin: 50, maxMin: 90, ex: ['Lat Pulldown', 'Seated Cable Row', 'Shoulder Press', 'Chest Press', 'Bicep Curls', 'Tricep Pushdowns', 'Lateral Raises'] },
  { name: 'Abs & Cardio', emoji: '🔥', focus: 'Weighted Abs + Cardio', minMin: 40, maxMin: 70, ex: ['Cable Crunches', 'Weighted Decline Sit-Ups', 'Russian Twists', 'Hanging Knee Raises', 'Weighted Plank', 'StairMaster'] },
  { name: 'Rest / Pick', emoji: '✨', focus: 'Your Pick', minMin: 30, maxMin: 60, ex: [] },
];
function uniqExId(d, name) { let id = slug(name), n = 2; while (d.exercises.some((e) => e.id === id)) id = slug(name) + '-' + n++; return id; }
// Every template lives in PLAN.templates (the built-ins are seeded in once, then fully
// owned by Nats — add, remove, or restore them). .ci is the index into PLAN.templates.
function allTemplates() { return (PLAN.templates || []).map((t, i) => ({ ...t, ci: i })); }
function seedTemplate(t) { return { name: t.name, emoji: t.emoji, focus: t.focus, minMin: t.minMin, maxMin: t.maxMin, ex: t.ex.map((n) => ({ name: n, kind: looksCardio(n) ? 'cardio' : 'weight' })) }; }
function missingStarters() { const have = new Set((PLAN.templates || []).map((t) => t.name.toLowerCase())); return TEMPLATES.filter((t) => !have.has(t.name.toLowerCase())); }
function restoreStarters() {
  PLAN.templates = PLAN.templates || [];
  const miss = missingStarters();
  if (!miss.length) { toast('All starters are already here 😊'); return; }
  miss.forEach((t) => PLAN.templates.push(seedTemplate(t)));
  savePlan(); toast(`Restored ${miss.length} starter${miss.length === 1 ? '' : 's'} ✨`); render();
}
function applyTemplate(dayId, ti) {
  const t = allTemplates()[ti], d = getDay(dayId); if (!t || !d) return;
  if (!confirm(`Swap ${d.label} to the "${t.name}" template?\nThis replaces its focus and exercises (your logged weight history stays safe).${loseNote(d.exercises)}`)) return;
  d.focus = t.focus; d.emoji = t.emoji; d.minMin = t.minMin; d.maxMin = t.maxMin;
  const nd = { exercises: [] };
  (t.ex || []).forEach((x) => {
    const name = typeof x === 'string' ? x : x.name;
    const kind = typeof x === 'string' ? (looksCardio(name) ? 'cardio' : undefined) : x.kind;
    const ex = { id: uniqExId(nd, name), name };
    if (kind === 'cardio') ex.kind = 'cardio';
    nd.exercises.push(ex);
  });
  d.exercises = nd.exercises;
  savePlan(); toast(`${t.emoji} Swapped to ${t.name}`); render();
}
function saveAsTemplate(dayId) {
  const d = getDay(dayId); if (!d) return;
  if (!d.exercises.length) { toast('Add some exercises first 😊'); return; }
  const name = prompt('Name this template:', d.focus || 'My template');
  if (!name || !name.trim()) return;
  PLAN.templates = PLAN.templates || [];
  PLAN.templates.push({ name: name.trim().slice(0, 24), emoji: d.emoji, focus: d.focus, minMin: d.minMin, maxMin: d.maxMin,
    ex: d.exercises.map((e) => ({ name: e.name, kind: e.kind || 'weight' })) });
  savePlan(); toast('Template saved ✨'); render();
}
function delTemplate(ci) {
  if (!PLAN.templates || !PLAN.templates[ci]) return;
  if (!confirm(`Delete the "${PLAN.templates[ci].name}" template?\n(days already using it are untouched)`)) return;
  PLAN.templates.splice(ci, 1);
  savePlan(); render();
}

/* ── view: exercise picker ── */
function viewPick(dayId) {
  const d = getDay(dayId); if (!d) { location.hash = ''; return ''; }
  const have = new Set(d.exercises.map((e) => e.name.toLowerCase()));
  const cats = LIBRARY.map((c, ci) => `
    <div class="pick-cat">
      <div class="pick-cat-title">${esc(c.cat)}</div>
      <div class="pick-grid">
        ${c.items.map((n, ii) => { const on = have.has(n.toLowerCase()); return `<button class="pick-pill${on ? ' on' : ''}" onclick="pickToggle('${dayId}',${ci},${ii})">${on ? '✓ ' : '＋ '}${esc(n)}</button>`; }).join('')}
      </div>
    </div>`).join('');
  return `${backRow('Add exercises', `${esc(d.label)} · ${d.exercises.length} picked`, `#edit/${dayId}`, `<button class="pill-btn" onclick="location.hash='#edit/${dayId}'">Done</button>`)}
  <div class="day-note">Tap to add ➕ or remove ✓. New ones land at the end — reorder them on the Edit screen.</div>
  ${cats}
  <div class="card"><h3>Add your own</h3>
    <div class="add-row"><input id="pick-custom" placeholder="Custom exercise name…" onkeydown="if(event.key==='Enter')pickCustom('${dayId}')"><button onclick="pickCustom('${dayId}')">Add</button></div>
  </div>`;
}
function mkEx(d, name, cardio) { const ex = { id: uniqExId(d, name), name }; if (cardio) ex.kind = 'cardio'; return ex; }
function pickToggle(dayId, ci, ii) {
  const name = LIBRARY[ci].items[ii]; const d = getDay(dayId); if (!d) return;
  const idx = d.exercises.findIndex((e) => e.name.toLowerCase() === name.toLowerCase());
  if (idx >= 0 && loseNote([d.exercises[idx]]) && !confirm(`Take ${name} out?${loseNote([d.exercises[idx]])}`)) return;
  if (idx >= 0) d.exercises.splice(idx, 1);
  else d.exercises.push(mkEx(d, name, LIBRARY[ci].cat.includes('Cardio') || looksCardio(name)));
  savePlan(); render();
}
function pickCustom(dayId) {
  const d = getDay(dayId); const inp = $('#pick-custom'); const name = (inp.value || '').trim(); if (!name) return;
  if (!d.exercises.some((e) => e.name.toLowerCase() === name.toLowerCase())) d.exercises.push(mkEx(d, name, looksCardio(name)));
  savePlan(); render();
  const again = $('#pick-custom'); if (again) again.focus();
}

/* ── device-key lock: shown until this device has a key the database accepts ── */
const KEY_LEN = 12;
let LOCKED = !DEVICE_KEY;
let pinEntry = '', pinErr = '', pinBusy = false;
function renderLock() {
  const dots = Array.from({ length: KEY_LEN }, (_, i) => `<span class="pin-dot${i < pinEntry.length ? ' filled' : ''}"></span>`).join('');
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫']
    .map((k) => k === '' ? '<span class="pin-key ghost"></span>' : `<button class="pin-key" onclick="pinPress('${k}')">${k}</button>`).join('');
  return `<div class="lock">
    <div class="lock-heart">💪💗</div>
    <div class="lock-title">Nats <span class="heart">Lifts</span></div>
    <div class="lock-sub${pinErr ? ' err' : ''}">${pinBusy ? 'Checking…' : (pinErr || 'Enter your 12-digit key (only once on this phone)')}</div>
    <div class="pin-dots pin-dots--key">${dots}</div>
    <div class="pin-pad">${keys}</div>
  </div>`;
}
async function checkKey(key) {
  const res = await fetch(`${SB_URL}/rest/v1/rpc/nats_ok`, {
    method: 'POST',
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, 'x-nats-key': key, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!res.ok) throw new Error(`check ${res.status}`);
  return (await res.json()) === true;
}
async function pinPress(k) {
  if (pinBusy) return;
  pinErr = '';
  if (k === '⌫') pinEntry = pinEntry.slice(0, -1);
  else if (pinEntry.length < KEY_LEN) pinEntry += k;
  if (pinEntry.length === KEY_LEN) {
    const key = pinEntry; pinBusy = true; render();
    let ok = false;
    try { ok = await checkKey(key); } catch { pinErr = 'Needs internet this one time — try again when online'; }
    pinBusy = false; pinEntry = '';
    if (ok) {
      DEVICE_KEY = key; LOCKED = false;
      try { localStorage.setItem(DK_LS, key); } catch {}
      render();
      // Rows an older app version had rejected (before it had the key) go back in the queue.
      requeueFailed();
      await sync();
      render();
      return;
    }
    if (!pinErr) pinErr = "That key didn't work — try again";
    if (navigator.vibrate) navigator.vibrate(200);
  }
  render();
}

/* ── view: edit day ── */
function viewEdit(dayId) {
  const d = getDay(dayId); if (!d) { location.hash = ''; return ''; }
  const rows = d.exercises.map((e, i) => `
    <div class="edit-ex-row">
      <input class="edit-ex-name" value="${esc(e.name)}" onchange="renameEx('${d.id}','${esc(e.id)}',this.value)" aria-label="Exercise name">
      <button class="mini-btn kind${isCardioEx(e) ? ' on' : ''}" onclick="toggleKind('${d.id}','${esc(e.id)}')" title="${isCardioEx(e) ? 'Cardio (time + steps)' : 'Weights'} — tap to switch">${isCardioEx(e) ? '🏃‍♀️' : '🏋️'}</button>
      <button class="mini-btn" onclick="moveEx('${d.id}','${esc(e.id)}',-1)" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button class="mini-btn" onclick="moveEx('${d.id}','${esc(e.id)}',1)" ${i === d.exercises.length - 1 ? 'disabled' : ''}>↓</button>
      <button class="mini-btn danger" onclick="removeEx('${d.id}','${esc(e.id)}')">✕</button>
    </div>`).join('');
  const emojiRow = DAY_EMOJIS.map((em) => `<button class="emoji-pick${em === d.emoji ? ' on' : ''}" onclick="setDayEmoji('${d.id}','${em}')" aria-label="Emoji ${em}">${em}</button>`).join('');
  const all = allTemplates();
  const tmpls = all.length
    ? all.map((t, i) => `<span class="tmpl-wrap"><button class="tmpl-chip" onclick="applyTemplate('${d.id}',${i})">${t.emoji} ${esc(t.name)}</button><button class="tmpl-x" onclick="delTemplate(${t.ci})" aria-label="Delete ${esc(t.name)} template"><i>✕</i></button></span>`).join('')
    : '<div class="hint-line" style="margin:0">No templates yet — save a day below, or restore the starters.</div>';
  const missN = missingStarters().length;
  const restoreBtn = missN ? `<button class="restore-tmpl-btn" onclick="restoreStarters()">↻ Restore ${missN} starter template${missN === 1 ? '' : 's'}</button>` : '';
  return `${backRow(`✏️ Edit ${esc(d.label)}`, 'Changes save automatically', `#day/${dayId}`)}
  <div class="card">
    <div class="edit-field"><label>Emoji</label>
      <div class="emoji-row">${emojiRow}</div></div>
    <div class="edit-field" style="margin-bottom:0"><label>Focus (what's this day about?)</label>
      <input id="ef-focus" value="${esc(d.focus)}" onchange="editMeta('${d.id}')"></div>
    <div class="edit-mins" style="margin-top:14px">
      <div class="edit-field" style="flex:1;margin-bottom:0"><label>Min minutes</label>
        <input id="ef-min" type="number" inputmode="numeric" value="${d.minMin}" onchange="editMeta('${d.id}')"></div>
      <div class="edit-field" style="flex:1;margin-bottom:0"><label>Max minutes</label>
        <input id="ef-max" type="number" inputmode="numeric" value="${d.maxMin}" onchange="editMeta('${d.id}')"></div>
    </div>
  </div>
  <div class="card">
    <h3>🔄 Swap to a template</h3>
    <div class="hint-line">Instantly fill this day with a ready-made workout.</div>
    <div class="tmpl-row">${tmpls}</div>
    <button class="save-tmpl-btn" onclick="saveAsTemplate('${d.id}')">＋ Save this day as a template</button>
    ${restoreBtn}
  </div>
  <h3 style="font-size:15px;font-weight:800;margin:4px 2px 10px">Exercises (in order)</h3>
  <div class="hint-line" style="margin:0 2px 10px">Tap 🏋️ / 🏃‍♀️ to switch an exercise between weights and cardio (time + steps).</div>
  ${rows || '<div class="empty">No exercises yet — add some from the library 👇</div>'}
  <button class="lib-btn" onclick="location.hash='#pick/${d.id}'">＋ Add exercises from library</button>
  <div class="add-row">
    <input id="ef-new" placeholder="…or type a custom one" onkeydown="if(event.key==='Enter')addEx('${d.id}')">
    <button onclick="addEx('${d.id}')">Add</button>
  </div>`;
}
function setDayEmoji(dayId, em) {
  const d = getDay(dayId); if (!d) return;
  d.emoji = em; savePlan(); render();
}
function toggleKind(dayId, exId) {
  const e = getEx(dayId, exId); if (!e) return;
  if (loseNote([e]) && !confirm(`Change ${e.name} to cardio?${loseNote([e])}`)) return;
  if (isCardioEx(e)) delete e.kind; else e.kind = 'cardio';
  savePlan(); toast(isCardioEx(e) ? '🏃‍♀️ Cardio — logs time + steps' : '🏋️ Weights'); render();
}
function editMeta(dayId) {
  const d = getDay(dayId); if (!d) return;
  const typed = (id) => { const el = $(id); return el.value === el.defaultValue ? '' : el.value.trim(); };
  const focus = typed('#ef-focus');
  if (focus) d.focus = focus;
  d.minMin = Math.max(0, parseInt(typed('#ef-min'), 10) || d.minMin);
  d.maxMin = Math.max(d.minMin, parseInt(typed('#ef-max'), 10) || d.maxMin);
  ['#ef-focus', '#ef-min', '#ef-max'].forEach((id) => { $(id).defaultValue = $(id).value; });
  savePlan(); toast('Saved ✓');
}
function addEx(dayId) {
  const d = getDay(dayId); const inp = $('#ef-new');
  const name = inp.value.trim(); if (!name) return;
  d.exercises.push(mkEx(d, name, looksCardio(name)));
  savePlan(); render();
  const again = $('#ef-new'); if (again) again.focus();
}
function renameEx(dayId, exId, val) {
  const e = getEx(dayId, exId); if (!e) return;
  const name = (val || '').trim();
  if (!name) { render(); return; } // empty -> revert to previous
  e.name = name; // keep the id so logged history stays linked
  savePlan(); toast('Saved ✓');
}
function removeEx(dayId, exId) {
  const d = getDay(dayId); const i = d ? d.exercises.findIndex((e) => e.id === exId) : -1; if (i < 0) return;
  if (!confirm(`Remove "${d.exercises[i].name}" from ${d.label}? (its logged history stays saved)${loseNote([d.exercises[i]])}`)) return;
  d.exercises.splice(i, 1); savePlan(); render();
}
function moveEx(dayId, exId, dir) {
  const d = getDay(dayId); const i = d ? d.exercises.findIndex((e) => e.id === exId) : -1; const j = i + dir;
  if (i < 0 || j < 0 || j >= d.exercises.length) return;
  [d.exercises[i], d.exercises[j]] = [d.exercises[j], d.exercises[i]];
  savePlan(); render();
}

/* ── view: personal bests (trophy shelf) ── */
function viewPRs() {
  const power = liftingPower();
  const bests = personalBests();
  const rows = bests.map((b) => `
    <button class="ex-row" onclick="location.hash='#ex/${b.dayId}/${b.id}'">
      <span class="pr-medal">🏆</span>
      <span class="name">${esc(b.name)}${b.cardio ? ' <span class="cardio-tag">cardio</span>' : ''}<span class="pr-date">${fmtDate(b.date)}</span></span>
      <span class="last">${b.disp}</span>
      <span class="chev">›</span>
    </button>`).join('');
  return `${backRow('Personal bests 🏆', power > 0 ? `${power.toLocaleString()} kg combined lifting power` : '', '#')}
  ${bests.length ? rows : '<div class="empty">No personal bests yet.<br>Log a lift and your first 🏆 lands here 💗</div>'}`;
}

/* ── view: settings ── */
function viewSettings() {
  const last = load(LS.synced, null);
  const st = syncState();
  const line = st === 'ok' ? 'All backed up ✓'
    : st === 'error' ? `${FAILED.length} ${FAILED.length === 1 ? 'entry' : 'entries'} the cloud refused — everything is still safe on this phone`
    : st === 'offline' ? 'Offline — saved on this phone, will back up later'
    : READ_FAILED && !PENDING.length ? "Couldn't check the cloud just now, so this may be out of date"
    : `${PENDING.length} change${PENDING.length === 1 ? '' : 's'} waiting to back up`;
  const warn = syncWarning();
  return `${backRow('Settings', '', '#')}
  ${warn ? `<div class="warn-card">${esc(warn)}</div>` : ''}
  <div class="card">
    <div class="set-row"><div>Cloud sync<div class="hint">${esc(line)}${last ? ` · last backup ${fmtDate(todayISO(new Date(last)))}` : ' · never backed up yet'}</div></div>
      <span class="sync-dot${st === 'ok' ? '' : ' ' + st}"></span></div>
    <div class="set-row"><div>Back up now<div class="hint">Push everything on this phone to the cloud</div></div>
      <button class="pill-btn" onclick="retrySync()">Back up</button></div>
    <div class="set-row"><div>Download my data<div class="hint">Saves a file with every lift, workout and your whole plan</div></div>
      <button class="pill-btn" onclick="exportData()">Download</button></div>
    <div class="set-row"><div>Add to Home Screen<div class="hint">Share button → "Add to Home Screen" makes this a real app 📱</div></div></div>
  </div>
  <div class="love">Made with 💗 for Nats, by Jade</div>`;
}
function exportData() {
  // Everything, including anything still queued or rejected — a backup that
  // quietly skips the un-synced rows is exactly the backup you don't want.
  const payload = { app: 'nats-lifts', exportedAt: new Date().toISOString(), plan: PLAN, logs: LOGS, sessions: SESSIONS, pending: PENDING, failed: FAILED, deleted: DELETED, planConflicts: load(LS.conflicts, []) };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nats-lifts-backup-${todayISO()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Backup saved 💾');
}

/* ── router ── */
let lastRenderKey = null;
function render() {
  const app = $('#app');
  updateSyncBar();
  if (LOCKED) { app.innerHTML = renderLock(); lastRenderKey = '__lock'; return; }
  const h = location.hash.replace(/^#\/?/, '');
  const [route, a, b] = h.split('/');
  const from = lastRenderKey; if (location.hash !== from) FINISH_TAP = null;
  let html = '';
  if (route === 'day') html = viewDay(a);
  else if (route === 'session') html = viewSession(a);
  else if (route === 'ex') html = viewExercise(a, b);
  else if (route === 'edit') html = viewEdit(a);
  else if (route === 'pick') html = viewPick(a);
  else if (route === 'settings') html = viewSettings();
  else if (route === 'prs') html = viewPRs();
  else html = viewHome();
  if (html) {
    // weights typed but not logged yet survive logging or ticking another exercise
    const open = route === 'session' && location.hash === lastRenderKey
      ? Array.from(document.querySelectorAll('.quicklog')).filter((q) => q.style.display === 'flex')
        .map((q) => [q.id, Array.from(q.querySelectorAll('input'), (i) => [i.id, i.value])]) : [];
    app.innerHTML = `<div class="fade-in">${html}</div>`;
    open.forEach(([id, vals]) => {
      const q = document.getElementById(id); if (!q) return;
      q.style.display = 'flex';
      vals.forEach(([i, v]) => { const el = document.getElementById(i); if (el) el.value = v; });
    });
    if (location.hash !== lastRenderKey) window.scrollTo(0, 0); // keep scroll on same-view re-renders (picker/session toggles)
    lastRenderKey = location.hash;
    if (html.includes('class="ask"')) ASK_AT = Date.now(); // drawn anew, perhaps in another place
    if (from !== lastRenderKey) sayNotLogged(from, route === 'session' ? lastRenderKey : ''); // on the exercise's own page the question is in sight
  }
}

/* expose handlers used in inline HTML */
Object.assign(window, { startSession, toggleDone, toggleQuick, quickLog, quickCardio, finishSession, fullLog, fullCardio, delLog, editMeta, addEx, renameEx, removeEx, moveEx, toggleKind, setDayEmoji, exportData, retrySync, bump, applyTemplate, saveAsTemplate, delTemplate, restoreStarters, pickToggle, pickCustom, pinPress, undoWorkout, askYes, askGuess });

/* ── plan migration (idempotent; runs on every plan read, from the phone or the cloud) ── */
function migratePlan(plan) {
  if (!plan || !plan.days) return plan;
  // 1) split the old combined "Saturday / Sunday" day into two real days
  const w = plan.days.find((d) => d.id === 'wknd');
  if (w) {
    w.id = 'sat'; w.label = 'Saturday'; w.short = 'Sat';
    if (w.focus === 'Your Pick' && !w.exercises.length) w.emoji = '✨';
    if (!plan.days.some((d) => d.id === 'sun')) {
      plan.days.push({ id: 'sun', label: 'Sunday', short: 'Sun', emoji: '🌿', focus: 'Rest / Your Pick',
        minMin: 45, maxMin: 90, note: 'Rest day, or a bonus session — your call 💗', exercises: [] });
    }
  }
  // 2) tag known cardio moves so they get the time+steps logger
  plan.days.forEach((d) => (d.exercises || []).forEach((e) => {
    if (e.kind === undefined && looksCardio(e.name)) e.kind = 'cardio';
  }));
  // 3) seed the starter templates into her editable list exactly once (then she owns them)
  if (!plan.templatesSeeded) {
    plan.templates = plan.templates || [];
    const have = new Set(plan.templates.map((t) => t.name.toLowerCase()));
    TEMPLATES.forEach((t) => { if (!have.has(t.name.toLowerCase())) plan.templates.push(seedTemplate(t)); });
    plan.templatesSeeded = true;
  }
  return plan;
}

/* ── boot ── */
(async function boot() {
  // Fresh device: the starter plan is stamped EPOCH and not queued, so the first
  // read replaces it. That survives a restart, even while still locked.
  if (!PLAN) PLAN = defaultPlan();
  PLAN = migratePlan(PLAN);
  // the older app copies the whole cloud row, extras and all
  if (PLAN.deleted) { bury(PLAN.deleted); delete PLAN.deleted; save(LS.deleted, DELETED); }
  delete PLAN.writes;
  storePlan();
  // resume an unfinished workout if one was left open
  if (ACTIVE && isStale(ACTIVE)) bankActive();
  else if (ACTIVE && !location.hash.startsWith('#session/')) location.hash = `#session/${ACTIVE.dayId}`;
  render(); dropOldSets();
  window.addEventListener('hashchange', render);
  window.addEventListener('scroll', askMoved, { passive: true });
  if (window.visualViewport) for (const t of ['resize', 'scroll']) window.visualViewport.addEventListener(t, askMoved);
  for (const t of ['touchmove', 'wheel']) window.addEventListener(t, () => { ASK_MOVES = false; }, { passive: true }); // she scrolls herself
  document.addEventListener('input', (e) => keepDraft(e.target));
  window.addEventListener('online', () => sync());
  window.addEventListener('offline', () => setSync('offline'));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { newDay(); sync(); } });
  // another tab changed something
  window.addEventListener('storage', (e) => {
    if (e.key && (!e.key.startsWith('nl_') || e.key === LS.drafts)) return;
    const before = snapshot();
    reloadRows(); reloadPlan(); ACTIVE = load(LS.active, null);
    if (!ACTIVE && location.hash.startsWith('#session/')) location.hash = '';
    updateSyncBar();
    if (snapshot() !== before) refreshView();
  });
  // Keep trying in the background: anything waiting or unread retries each minute,
  // and an app left open re-reads every five.
  setInterval(() => {
    newDay();
    if (document.visibilityState !== 'hidden' && (PENDING.length || READ_FAILED || Date.now() - LAST_READ > 5 * 60e3)) sync();
  }, 60e3);
  await sync();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
})();
