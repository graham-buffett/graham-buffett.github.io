// Offline tests for the shared engine and the watchlist. Real SEC data from the local
// companyfacts.zip; fixed test prices (no keys). Run: node test/engine_test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openZip } from '../pipeline/lib/zip.mjs';
import { scoreFromFacts, summarise, myList, STARTER_LIST, findTicker, parseCsv } from '../app/engine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const J = p => JSON.parse(fs.readFileSync(path.join(ROOT, p)));
const tickers = J('data/app/tickers.json').tickers, bench = J('data/app/benchmarks.json');
const zip = openZip(path.join(ROOT, 'companyfacts.zip'));
const facts = cik => JSON.parse(zip.readEntry(zip.entries.find(e => e.name === `CIK${String(cik).padStart(10, '0')}.json`)));
let pass = 0, fail = 0;
const ok = (cond, msg) => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`); };
const spy0 = { close: 586.08, date: 'TEST' };
const scoreT = (t, close, spy = spy0) => { const [cik, name, sector] = tickers[t]; return scoreFromFacts(facts(cik), { cik, ticker: t, name, sector }, { close, date: 'TEST', source: 'test price' }, spy, bench); };

// 1. Engine reproduces the earlier verified live score (Nucor 90.4 at $159.45, SPY at reference)
const nue = scoreT('NUE', 159.45);
ok(nue.ok && nue.total === 88 && nue.band === 'Invest', `NUE at $159.45 → ${nue.total} ${nue.band} (expected 88.0 Invest after A9; 88.9 after A5; 90.4 before)`);
const nue200 = scoreT('NUE', 200);
ok(nue200.total === 84.9, `NUE at $200 → ${nue200.total} (expected 84.9 after A9; 85.9 after A5; 86.5 before)`);
const nueMkt = scoreT('NUE', 200, { close: 680, date: 'TEST' });
ok(nueMkt.total === 87.2, `NUE at $200 with SPY 680 → ${nueMkt.total} (expected 87.2 after A9; 88.2 after A5; 89.3 before)`);
ok(Object.values(nue.working).every(w => w.what && w.source), 'every criterion has a plain-English number and a source line');
ok(nue.scores.c4 > 80 && nue.scores.c4 < 100 && nue.scores.c7 < 100, `A5: 100 is not a pass mark (NUE C4 ${nue.scores.c4.toFixed(1)}, C7 ${nue.scores.c7.toFixed(1)})`);
const crwv = scoreT('CRWV', 100);
ok(crwv.ok && crwv.band === 'Too new' && crwv.total === null && crwv.years < 5 && crwv.scores.c1 > 0, `A8: CoreWeave (${crwv.years} years of reports) is "Too new": no total, criterion scores still shown`);
const xom = scoreT('XOM', 117.85);
ok(xom.ok && xom.total != null, `XOM (ticker fallback) scores: ${xom.total} ${xom.band}`);

// 2. CSV parser (kept for tools)
const quoted = parseCsv('a,b\n"x, y","he said ""hi"""\n');
ok(quoted.rows[0].a === 'x, y' && quoted.rows[0].b === 'he said "hi"', 'CSV parser handles quoted commas and quotes');

// 3. Watchlist check: ratings only, no money
const prices = { NUE: 161.2, CAT: 402.75, MSFT: 468.1, AAPL: 231.4, KO: 70.05, JNJ: 158.3, XOM: 117.85, PG: 168.6, TGT: 129.9, CVX: 151.15 };
const results = Object.fromEntries(Object.entries(prices).map(([t, p]) => [t, scoreT(t, p)]));
const list = myList({}, tickers);
const sum = summarise(list, results, { KO: { decision: 'Avoid' } });
console.log('      ', sum.lines.map(l => `${l.ticker} ${l.total} ${l.band}${l.route ? ' ' + l.route : ''}`).join(' | '));
ok(sum.lines.length === 10 && Object.values(sum.counts).reduce((a, b) => a + b, 0) === 10, `summary keeps every watchlist stock (${JSON.stringify(sum.counts)})`);
ok(sum.lines.every((l, i, a) => !i || ({ Invest: 0, Watch: 1, Avoid: 2, 'Too new': 3, 'Not rated': 4 }[a[i - 1].band] <= { Invest: 0, Watch: 1, Avoid: 2, 'Too new': 3, 'Not rated': 4 }[l.band])), 'summary is sorted Invest, Watch, Avoid');
ok(sum.lines.every(l => !('alloc' in l) && !('cap_usd' in l)), 'no budget, cap or amount in the summary');
ok(sum.lines.find(l => l.ticker === 'KO').your_call === 'Avoid', "the user's own call is carried, the row is kept");
ok(sum.lines.filter(l => l.band === 'Invest').every(l => l.route), 'every Invest row names its route');
const bad = summarise([{ ticker: 'ZZZZ' }], { ZZZZ: { ok: false, ticker: 'ZZZZ', error: 'Not covered' } });
ok(bad.lines[0].band === 'Not rated' && bad.lines[0].error === 'Not covered', 'a stock that cannot be scored shows as Not rated with its reason');

// 6. Search
ok(findTicker('nucor', tickers)[0] === 'NUE' && findTicker('nue', tickers)[0] === 'NUE', 'search finds NUE by ticker or name');
ok(findTicker('zzzzqq', tickers).length === 0, 'unknown search returns nothing (no live search used)');
{ const starter = myList({}, tickers);
  ok(starter.length === 10 && starter.map(r => r.ticker).join() === STARTER_LIST.map(([t]) => t).join() && starter.every(r => r.starter && r.covered), 'first visit: the starter list of 10, all rated');
  const old = myList({ added: [{ ticker: 'xom', company: 'Exxon' }, { ticker: 'NUE' }, { ticker: 'HD' }], removed: ['KO', 'XOM', 'CVX'] }, tickers);
  ok(old.map(r => r.ticker).join() === 'NUE,CAT,MSFT,AAPL,JNJ,PG,TGT,HD' && !old.find(r => r.ticker === 'HD').starter, 'an older saved list (starter - removed + added) is read without duplicates');
  const mine = myList({ list: [{ ticker: 'hd' }, { ticker: 'HD' }, { ticker: 'ZZZZ' }] }, tickers);
  ok(mine.map(r => r.ticker).join() === 'HD,ZZZZ' && mine[0].company && !mine[1].covered, 'your own list: upper-cased, no duplicates, unknown tickers marked not covered');
  ok(myList({ list: [] }, tickers).length === 0, 'an emptied list stays empty (no starter list again)');
  ok(myList({ list: Array.from({ length: 14 }, (_, i) => ({ ticker: 'S' + i })) }).length === 10, 'the list never exceeds 10'); }

// A11: two routes to Invest (Graham or Buffett), shown by route
{ const { routeBand } = await import('../pipeline/lib/score.mjs');
  const base = { c1: 90, c3: 90, c4: 90, c5: 90 };
  const g = routeBand({ ...base, c2: 85, c6: 85, c7: 85, b1: 50, b2: 90, b3: 90, b4: 40 });
  ok(g.band === 'Invest' && g.route === 'Graham', 'A11: all Graham tests 80+ = Invest by Graham’s route');
  const b = routeBand({ ...base, c2: 20, c6: 30, c7: 10, b1: 90, b2: 85, b3: 80, b4: 81 });
  ok(b.band === 'Invest' && b.route === 'Buffett' && Math.abs(b.total - b.total_buffett) < 1e-9, 'A11: all Buffett tests 80+ = Invest by Buffett’s route, scored on that route');
  const both = routeBand({ ...base, c2: 85, c6: 85, c7: 85, b1: 85, b2: 85, b3: 85, b4: 85 });
  ok(both.route === 'Both', 'A11: passing both routes is shown as both');
  const cat = routeBand({ ...base, c2: 40, c6: 50, c7: 60, b1: 90, b2: 85, b3: 70, b4: 65 });
  ok(cat.band === 'Invest' && cat.route === 'Buffett' && cat.total === cat.total_buffett && cat.total >= 80, 'A12: route average 80+ = Invest, even with tests under 80');
  const w = routeBand({ c1: 70, c3: 70, c4: 75, c5: 70, c2: 79, c6: 70, c7: 70, b1: 60, b2: 70, b3: 70, b4: 70 });
  ok(w.band === 'Watch' && w.route === null && w.total === Math.max(w.total_graham, w.total_buffett), 'A12: higher route average 60–80 = Watch');
  for (const x of [g, b, both, cat, w]) ok((x.total >= 80) === (x.band === 'Invest'), 'A12: the score shown alone decides Invest');
  const np = routeBand({ ...base, c2: 85, c6: null, c7: null, b1: 85, b2: 85, b3: 85, b4: null });
  ok(np.band === 'Unpriced', 'A11: no price = not rated on either route'); }
{ const jnj = scoreT('JNJ', 158.3, { ...spy0, treasury: { y10: 0.0502, date: '2026-12-21' } });
  ok(jnj.ok && ['b1', 'b2', 'b3', 'b4'].every(k => jnj.scores[k] != null), 'A11: live score includes the four Buffett tests (JNJ)');
  ok(jnj.sources.treasury?.live === true && jnj.numbers.treasury_y10 === 0.0502, 'A11: live Treasury yield used for B4 when the Worker sends it');
  const fb = scoreT('JNJ', 158.3);
  ok(fb.sources.treasury?.live === false && fb.numbers.treasury_y10 === bench.treasury.y10, 'A11: falls back to the benchmark year-end Treasury yield');
  const dear = scoreT('JNJ', 1583, { ...spy0, treasury: { y10: 0.0502, date: 'T' } });
  ok(dear.scores.b4 < jnj.scores.b4 && dear.scores.b4 < 80, 'A11: a ten-times price fails Buffett’s price test'); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
