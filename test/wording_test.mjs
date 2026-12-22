// Wording audit (H33): every criterion label is neutral, and every word shown beside a score agrees with that score,
// for every stock in the stored scores (all 7 criteria). Run: node test/wording_test.mjs
import fs from 'node:fs';
import { CRITERIA, CRIT_WORDS, critPhrase, critReading, critVerdict } from '../app/engine.mjs';
let pass = 0, fail = 0; const bad = [];
const ok = (c, m) => { if (c) pass++; else { fail++; if (bad.length < 15) bad.push(m); } };
const EVAL = /\b(strong|adequate|moderate|good|weak|sound|healthy|cheap|expensive|safe|poor)\b/i;
for (const [k, label] of CRITERIA) { ok(!EVAL.test(label), `label "${label}" sounds like a verdict`); ok(!EVAL.test(CRIT_WORDS[k].name), `name "${CRIT_WORDS[k].name}" sounds like a verdict`); }
const POS = /meets the bar|above the bar/i, NEG = /short|weak|small|slow|unsteady|little cash|high price/i;
const { stocks } = JSON.parse(fs.readFileSync(new URL('../data/app/scores.json', import.meta.url)));
let checked = 0;
for (const s of stocks) for (const [k, label] of CRITERIA) {
  const v = s.scores?.[k]; if (v == null) continue; checked++;
  const tag = critVerdict(v), phrase = critPhrase(k, v), reading = critReading(k, v), where = `${s.ticker} ${label} ${v}`;
  if (v >= 80) { ok(tag === (v >= 90 ? 'Excellent' : 'Strong'), `${where}: tag "${tag}"`); ok(!NEG.test(phrase), `${where}: phrase "${phrase}"`); ok((v >= 90 ? /^[0-9.]+, excellent, well above the bar$/ : /^[0-9.]+, strong, meets the bar$/).test(reading), `${where}: reading "${reading}"`); }
  else if (v >= 60) { ok(tag === 'A little short', `${where}: tag "${tag}"`); ok(phrase === CRIT_WORDS[k].short && !POS.test(reading), `${where}: "${phrase}" / "${reading}"`); }
  else { ok(tag === 'Weak', `${where}: tag "${tag}"`); ok(phrase === CRIT_WORDS[k].weak && /weak, well short/.test(reading), `${where}: "${phrase}" / "${reading}"`); }
}
// boundaries
for (const [v, t] of [[100, 'Excellent'], [90, 'Excellent'], [89.9, 'Strong'], [80, 'Strong'], [79.9, 'A little short'], [60, 'A little short'], [59.9, 'Weak'], [0, 'Weak'], [null, 'Not measurable']]) ok(critVerdict(v) === t, `boundary ${v} -> ${critVerdict(v)}`);
console.log(`${checked} stock-criterion scores checked across ${stocks.length} stocks`);
bad.forEach(b => console.log('FAIL', b));
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
