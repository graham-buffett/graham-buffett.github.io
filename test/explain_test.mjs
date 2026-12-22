// Criterion detail view: for a large sample of real companies, the plain-English working must
// add up to exactly the score shown, and never print NaN / undefined / Infinity.
// Run: node test/explain_test.mjs [sampleSize]   (needs companyfacts.zip in the project root)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openZip } from '../pipeline/lib/zip.mjs';
import { scoreFromFacts, CRITERIA } from '../app/engine.mjs';
import { criterionDetail } from '../app/explain.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const J = p => JSON.parse(fs.readFileSync(path.join(ROOT, p)));
const tickers = J('data/app/tickers.json').tickers, bench = J('data/app/benchmarks.json');
const stored = Object.fromEntries(J('data/app/scores.json').stocks.map(s => [s.ticker, s]));
const zip = openZip(path.join(ROOT, 'companyfacts.zip'));
const byName = new Map(zip.entries.map(e => [e.name, e]));
const facts = cik => { const e = byName.get(`CIK${String(cik).padStart(10, '0')}.json`); return e ? JSON.parse(zip.readEntry(e)) : null; };

let pass = 0, fail = 0; const fails = [];
const ok = (cond, msg) => { if (cond) pass++; else { fail++; if (fails.length < 25) fails.push(msg); } };
const BAD = /NaN|undefined|Infinity|null|\[object/;

const N = Number(process.argv[2] || 600);
const must = ['NUE', 'MU', 'CTSH', 'KFRC', 'JNJ', 'KO', 'XOM', 'MSFT', 'TXT', 'CAT', 'LEN', 'DHI', 'JPM', 'BRK-B', 'CRWV'];
const all = Object.keys(tickers).filter(t => stored[t]);
const pick = [...new Set([...must.filter(t => tickers[t]), ...all.filter((_, i) => i % Math.max(1, Math.floor(all.length / N)) === 0)])];

const cover = {};
let scored = 0;
for (const t of pick) {
  const [cik, name, sector] = tickers[t]; const f = facts(cik); if (!f) continue;
  const close = stored[t]?.mcap_ref && stored[t]?.shares ? stored[t].mcap_ref / stored[t].shares : 50;
  const r = scoreFromFacts(f, { cik, ticker: t, name, sector }, { close, date: '2025-12-05', source: 'test price' }, { close: 586.08, date: 'TEST' }, bench);
  if (!r.ok) continue; scored++;
  for (const [k] of CRITERIA) {
    const d = criterionDetail(r, k);
    if (!d.available) { ok(r.scores[k] == null || r.na.includes(k) || r.scores[k] === 0, `${t} ${k}: no working but score ${r.scores[k]}`); continue; }
    const want = r.scores[k], got = Math.round(d.calc * 10) / 10;
    ok(Math.abs(got - want) < 0.051, `${t} ${k}: working gives ${got}, score is ${want}`);
    const text = [d.what, d.result, ...d.steps.flatMap(s => [s.t, s.m ?? '']), ...d.numbers.flatMap(n => [n.label, n.value, n.note ?? '']), ...(d.years || []).flatMap(x => [x.y, x.v, x.m]), d.footnote || ''].join(' | ');
    ok(!BAD.test(text), `${t} ${k}: bad text → ${(text.match(BAD) || [])[0]} in "${text.slice(Math.max(0, text.search(BAD) - 60), text.search(BAD) + 20)}"`);
    ok(d.steps.length >= 1 && d.result.startsWith(want.toFixed(1)), `${t} ${k}: result line "${d.result}" does not start with the score ${want}`);
    const key = k + ':' + (d.steps.at(-1)?.t || '').split(/[:,]/)[0].slice(0, 40); cover[key] = (cover[key] || 0) + 1;
  }
}
console.log(`${scored} companies scored, ${Object.keys(cover).length} different final-step shapes seen`);
for (const m of fails) console.log('FAIL  ' + m);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
