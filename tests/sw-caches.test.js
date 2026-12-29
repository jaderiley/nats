// An app's update clears its own old offline copies and nobody else's (all apps share one web address).
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
(async () => {
  for (const [file, app] of [['lifts/sw.js', 'nats-lifts-'], ['study/sw.js', 'nats-study-'], ['sw.js', 'nats-hub-']]) {
    const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const now = app + src.match(/const VERSION = '(v\d+)'/)[1];
    const others = ['nats-lifts-v1', 'nats-study-v1', 'nats-hub-v0', 'some-other-app-v1'].filter((k) => !k.startsWith(app));
    const store = new Set([app + 'v0', now, ...others]);
    const on = {};
    const self = { addEventListener: (t, f) => { on[t] = f; }, clients: { claim() {} }, skipWaiting() {} };
    vm.runInNewContext(src, { self, URL, Request, fetch, location: { origin: 'x' }, caches: { keys: async () => [...store], delete: async (k) => store.delete(k) } });
    let done; on.activate({ waitUntil: (p) => { done = p; } }); await done;
    assert.deepStrictEqual([...store].sort(), [now, ...others].sort(), file);
  }
  console.log('PASS');
})().catch((e) => { console.error(e.message); process.exit(1); });
