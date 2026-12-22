// Step 7: build the search index for the live tool (data/app/scores.json + data/app/tickers.json).
// Runs locally after step 6, and nightly in GitHub Actions after step 1 (fresh SEC data).
// Every active NYSE / Nasdaq / Cboe 10-K filer is scored on its latest fiscal year, with the latest
// quarterly balance sheet and earnings (R10). Criteria 6–7 here use a REFERENCE price (labelled with
// its date); the Worker replaces them with the live price whenever a stock is searched.
// No raw prices are written (SimFin licence): only derived scores and the price date.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { measures, score, sizeBar, routeBand } from './lib/score.mjs';
import { loadData } from './lib/load.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const D = p => path.join(ROOT, 'data', p);
const ctx = loadData(ROOT);
for (let y = 2026; y <= 2030; y++) ctx.cpi[y] ??= ctx.cpi[y - 1];
const bench = JSON.parse(fs.readFileSync(D('app/benchmarks.json')));
const prev = fs.existsSync(D('app/scores.json')) ? new Map(JSON.parse(fs.readFileSync(D('app/scores.json'))).stocks.map(s => [s.cik, s])) : new Map();
const localPrices = ctx.latest.size > 0;
const r1 = x => x == null || !isFinite(x) ? null : +x.toFixed(1);
const r3 = x => x == null || !isFinite(x) ? null : +x.toFixed(3);
const mean = a => a.reduce((p, c) => p + c, 0) / a.length;

// Ticker fallback: the SEC submissions file lists no ticker for a few active filers (e.g. Exxon Mobil).
// For those, use the SimFin ticker if the stock still traded at the end of the SimFin data (>= 2025-10-01)
// and the company filed a balance sheet in 2026 (still active). Built locally, carried in CI.
const FB = D('app/ticker_fallback.json');
let fallback = fs.existsSync(FB) ? JSON.parse(fs.readFileSync(FB)) : {};
if (localPrices) {
  fallback = {};
  for (const [cik, p] of ctx.latest) if (p.ticker && p.date >= '2025-10-01') fallback[cik] = p.ticker;
  fs.writeFileSync(FB, JSON.stringify(fallback));
}
const secTickers = new Set([...ctx.companies.values()].flatMap(c => (c.tickers || '').split('|').filter(Boolean)));
const stocks = [], tickers = {};
let viaFallback = 0;
for (const [cik, c0] of ctx.companies) {
  let c = c0;
  if (!c.tickers && fallback[cik] && !secTickers.has(fallback[cik]) && (ctx.latestQ.get(cik)?.bs_date || '') >= '2026-01-01') {
    c = { ...c0, tickers: fallback[cik], exchanges: 'listed (ticker from SimFin; SEC record blank)' }; viaFallback++;
  }
  if (!/NYSE|Nasdaq|CBOE|TXSE|listed/i.test(c.exchanges || '')) continue;
  const rows = ctx.P.get(cik); if (!rows) continue;
  const E = Math.max(...rows.keys());
  if (E < 2024) continue;
  const L = ctx.latestQ.get(cik) || null;
  const lp = localPrices ? ctx.latest.get(cik) : null;
  const m = measures(ctx, cik, E, lp ? { ...lp, price_date: lp.date } : null, { latest: L });
  const b = { ...bench, size_bar: sizeBar(ctx.cpi, Math.min(E, 2025)), treasury: bench.treasury_ref ?? bench.treasury };   // B4 at the reference-price date (A11)
  const s = score(ctx, m, b);
  let c6 = s.c6, c7 = s.c7, b4 = s.b4, priceDate = lp?.date ?? null, flags = s.flags;
  if (!localPrices) {                 // CI: carry the reference price criteria from the last local build
    const p = prev.get(cik);
    c6 = p?.scores?.c6 ?? null; c7 = p?.scores?.c7 ?? null; b4 = p?.scores?.b4 ?? null; priceDate = p?.ref_price_date ?? null;
    flags = flags.filter(f => f !== 'no price').concat(c6 == null ? ['no price'] : []);
  }
  const RB = routeBand({ ...s, c6, c7, b4 });   // A11: Graham route or Buffett route
  const total = RB.total;
  const band = s.band === 'Too new' ? 'Too new' : RB.band;   // A8
  const tks = (c.tickers || '').split('|').filter(Boolean);
  stocks.push({
    cik, ticker: tks[0] || '', tickers: tks, name: c.name, sector: m.sector, fy: E, asof: m.asof, years: m.years,
    scores: { c1: r1(s.c1), c2: r1(s.c2), c3: r1(s.c3), c4: r1(s.c4), c5: r1(s.c5), c6: r1(c6), c7: r1(c7), b1: r1(s.b1), b2: r1(s.b2), b3: r1(s.b3), b4: r1(b4), total: r1(total), graham: r1(RB.total_graham), buffett: r1(RB.total_buffett) }, band, route: band === 'Invest' ? RB.route : null, lead: RB.lead,
    na: localPrices ? s.na : s.na.filter(k => k !== 'c6' && k !== 'c7' && k !== 'b4').concat((prev.get(cik)?.na || []).filter(k => k === 'c6' || k === 'c7' || k === 'b4')),
    detail: { c2_method: s.c2_method || 'adjusted current ratio + debt test', c3_years: s.c3_years, c4: s.c4_detail, revenue: m.revenue, adj_cr: r3(m.adj_cr), buyback_driven: !!m.buyback_driven, roe: r3(m.b1_roe), oe_conv: r3(m.b2_conv), retained_return: r3(m.b3_r) },
    ref_price_date: priceDate, flags,
  });
  for (const t of tks) tickers[t] = [cik, c.name, m.sector];
}
stocks.sort((a, b) => (b.scores.total ?? -1) - (a.scores.total ?? -1));
fs.writeFileSync(D('app/scores.json'), JSON.stringify({ generated: new Date().toISOString(), benchmark_year: bench.benchmark_year, count: stocks.length, stocks }));
fs.writeFileSync(D('app/tickers.json'), JSON.stringify({ generated: new Date().toISOString(), tickers }));
const bc = {}; for (const a of stocks) bc[a.band] = (bc[a.band] || 0) + 1;
console.log('index:', stocks.length, bc, 'ticker fallback used:', viaFallback, localPrices ? '(reference prices: local SimFin)' : '(reference price criteria carried from last build)');
