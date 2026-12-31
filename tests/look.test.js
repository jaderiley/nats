/* Small text stays readable: the soft grey is at least 4.5:1 on every ground it is used on.
   Run: node tests/look.test.js */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const light = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const six = (h) => (h.length === 4 ? '#' + [...h.slice(1)].map((c) => c + c).join('') : h);
let bad = 0;
const ok = (what, r, min = 4.5) => { if (r < min) { bad++; console.log('FAIL', what, r.toFixed(2)); } };
for (const file of ['lifts/styles.css', 'study/styles.css', 'index.html']) {
  const css = read(file), v = (n) => { const m = css.match(new RegExp(`--${n}: ([^;]+);`)); return m && m[1]; };
  const grounds = ['bg', 'card', 'line', 'grad-soft'].map(v).filter(Boolean).flatMap((x) => x.match(/#[0-9A-Fa-f]{3,6}/g)).map(six);
  for (const g of grounds) ok(`${file} grey text on ${g}`, ratio(v('muted'), g));
}
const lifts = read('lifts/styles.css'), white = '#FFFFFF';
const del = lifts.match(/\.hist-row \.del \{[^}]*?color: ([^;]+);/)[1]; ok('lifts delete cross', del === 'var(--muted)' ? 5 : ratio(del, white));
const o = Number(lifts.match(/\.ex-row\.done-ex \{ opacity: ([\d.]+)/)[1]);
const ink = lifts.match(/--ink: (#\w+)/)[1];
ok('lifts ticked exercise', ratio('#' + [1, 3, 5].map((i) => Math.round(parseInt(ink.slice(i, i + 2), 16) * o + 255 * (1 - o)).toString(16).padStart(2, '0')).join(''), white));
const chart = read('lifts/app.js').match(/<text [^>]*fill="(#\w+)"/g).map((t) => t.match(/fill="(#\w+)"/)[1]); assert(chart.length);
for (const c of new Set(chart)) ok('lifts chart label ' + c, ratio(c, white));
for (const f of ['lifts/styles.css', 'study/styles.css']) if (!/::placeholder \{ color: var\(--muted\); opacity: 1/.test(read(f))) { bad++; console.log('FAIL', f, 'placeholder left to the browser (very faint on an iPhone)'); }
console.log(bad ? `FAILED (${bad})` : 'PASS'); process.exit(bad ? 1 : 0);
