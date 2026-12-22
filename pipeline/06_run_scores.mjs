// Step 6: score FY2024 (predictions P21, P29–P40), run the validation back-tests (FY2014 on
// criteria 1–5; FY2020 on all 7, amendment A1), and produce reference scores for every active
// exchange-listed stock (the live tool's search index).
// Outputs: data/results/scores_fy2024.csv, data/results/scoring_results.json, data/app/scores.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCsv, median } from './lib/csv.mjs';
import { measures, benchmarks, score, sizeBar, isFinancial, bandOf, routeBand, GRAHAM_KEYS, BUFFETT_KEYS } from './lib/score.mjs';
import { loadData } from './lib/load.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const D = p => path.join(ROOT, 'data', p);
fs.mkdirSync(D('app'), { recursive: true });
const ctx = loadData(ROOT);
for (let y = 2026; y <= 2027; y++) ctx.cpi[y] ??= ctx.cpi[y - 1];   // CPI not yet published: carry forward (documented)
const EXIT = JSON.parse(fs.readFileSync(D('derived/exit_reasons.json')));
const pct = (n, d) => d ? +(100 * n / d).toFixed(1) : null;
const r1 = x => x == null || !isFinite(x) ? null : +x.toFixed(1);
const r3 = x => x == null || !isFinite(x) ? null : +x.toFixed(3);
const mean = a => a.length ? a.reduce((p, c) => p + c, 0) / a.length : null;

function yearMeasures(E, withPrice, c5Start) {
  const ms = [];
  for (const [cik, rows] of ctx.P) {
    if (!rows.has(E)) continue;
    const m = measures(ctx, cik, E, withPrice ? ctx.prices.get(cik + ':' + E) : null, { c5Start });
    if (m) ms.push(m);
  }
  return ms;
}
// A9: non-price thresholds pooled over every firm-year from FY2010 (or 14 years back) to E: no look-ahead.
const poolCache = new Map();
function poolTo(E, c5Start) {
  const out = [];
  for (let y = Math.max(2010, E - 14); y < E; y++) { const k = y + ':' + (c5Start ?? ''); if (!poolCache.has(k)) poolCache.set(k, yearMeasures(y, false, c5Start)); out.push(...poolCache.get(k)); }
  return out;
}
function runYear(E, { withPrice = true, c5Start } = {}) {
  const ms = yearMeasures(E, withPrice, c5Start);
  const pool = [...poolTo(E, c5Start), ...ms];
  const b = benchmarks(ctx, ms, E, pool);
  b.pool_rows = pool.length;
  b.largeOnly = benchmarks(ctx, ms, E, ms, { largeOnly: true });
  b.allFirms = benchmarks(ctx, ms, E, pool, { allFirmPrices: true });
  return { ms, b, sc: ms.map(m => ({ m, s: score(ctx, m, b) })) };
}

const R = {};
// ================= FY2024 =================
const Y24 = runYear(2024);
// A9 segment: thresholds from all firms (used) vs large firms only (pre-A9)
R.A9_threshold_rows = { pooled_firm_years_non_price: Y24.b.pool_rows, fy2024_firms: Y24.ms.length, fy2024_firms_with_pe: Y24.ms.filter(m => m.pe > 0).length, fy2024_large_firms: Y24.b.largeOnly.sector ? Object.values(Y24.b.largeOnly.sector).reduce((a, v) => a + v.n, 0) : null };
R.A9_segment = Object.fromEntries(Object.keys(Y24.b.sector).sort().map(k => { const a = Y24.b.sector[k], l = Y24.b.largeOnly.sector[k] || {}; return [k, { pe_used: r1(a.pe_med), pe_all_firms: r1(Y24.b.allFirms.sector[k]?.pe_med), pb_used: r3(a.pb_med), pb_all_firms: r3(Y24.b.allFirms.sector[k]?.pb_med), cr_all: r3(a.cr_med), cr_large: r3(l.cr_med), n_all: a.n, n_large: l.n }]; }));
R.A9_scales = { g90_all: r3(Y24.b.g90), g90_large: r3(Y24.b.largeOnly.g90), cv_n_all: Y24.b.cv_all.length, cv_n_large: Y24.b.largeOnly.cv_all.length, c4_n_all: Y24.b.c4_all.length, c4_n_large: Y24.b.largeOnly.c4_all.length };
const bar24 = sizeBar(ctx.cpi, 2024);
const L = Y24.sc.filter(x => x.m.revenue >= bar24 && !x.m.fin);                // large non-financial
const LP = L.filter(x => x.m.mcap);                                             // ... with a price
R.fy2024 = { scored: Y24.sc.length, large_nonfin: L.length, large_nonfin_priced: LP.length };
writeCsv(D('results/scores_fy2024.csv'), Y24.sc.map(({ m, s }) => ({
  cik: m.cik, name: ctx.companies.get(m.cik)?.name, ticker: m.ticker || '', sector: m.sector, revenue: m.revenue,
  c1: r1(s.c1), c2: r1(s.c2), c3: r1(s.c3), c4: r1(s.c4), c5: r1(s.c5), c6: r1(s.c6), c7: r1(s.c7), b1: r1(s.b1), b2: r1(s.b2), b3: r1(s.b3), b4: r1(s.b4), total: r1(s.total), total_graham: r1(s.total_graham), total_buffett: r1(s.total_buffett), band: s.band, route: s.route || '',
  roe: r3(m.b1_roe), oe_conv: r3(m.b2_conv), retained_return: r3(m.b3_r), oe_yield: r3(m.oe_yield),
  pe: r1(m.pe), pb: r3(m.pb), pb_adj: r3(m.pb_adj), adj_cr: r3(m.adj_cr), c3_years: s.c3_years, flags: s.flags.join('; '),
})));

// P29 sector median P/E; P31 adjusted/reported book
const secs = [...new Set(LP.map(x => x.m.sector))];
R.P29_sector_median_pe = Object.fromEntries(secs.map(s => [s, r1(Y24.b.sector[s]?.pe_med)]).sort((a, b) => b[1] - a[1]));
R.P30_pe_le15_pct = pct(LP.filter(x => x.m.pe > 0 && x.m.pe <= 15).length, LP.filter(x => x.m.pe > 0).length);
R.P31_adjbook_ratio = Object.fromEntries(secs.map(s => [s, r3(median(L.filter(x => x.m.sector === s && x.m.book > 0).map(x => x.m.book_adj / x.m.book)))]).sort((a, b) => b[1] - a[1]));
R.P32 = { pb_le_1_5_reported_pct: pct(LP.filter(x => x.m.pb > 0 && x.m.pb <= 1.5).length, LP.length), pb_le_1_5_adjusted_pct: pct(LP.filter(x => x.m.pb_adj > 0 && x.m.pb_adj <= 1.5).length, LP.length) };
const neg = L.filter(x => x.m.book != null && x.m.book <= 0);
R.P33 = { negative_book_pct: pct(neg.length, L.filter(x => x.m.book != null).length), of_which_positive_after_adj_pct: pct(neg.filter(x => x.m.book_adj > 0).length, neg.length), n_negative: neg.length };
R.P34_gate_pass_pct = pct(LP.filter(x => ['c2', 'c3', 'c4', 'c5'].every(k => x.s[k] >= 50)).length, LP.length);
// P35 Graham's original 7 criteria, unmodified (GAAP, nominal)
const orig = LP.filter(({ m }) => {
  const rows = ctx.P.get(m.cik), r = rows.get(2024);
  if (!(r.revenue >= 100e6)) return false;
  if (!(r.assets_current / r.liabilities_current >= 2) || !((r.lt_debt_noncurrent ?? 0) <= r.assets_current - r.liabilities_current)) return false;
  if (![...Array(10)].every((_, i) => rows.get(2015 + i)?.net_income > 0)) return false;
  if (![...Array(15)].every((_, i) => rows.get(2010 + i)?.dividend_any === 1)) return false;
  const e = fy => rows.get(fy)?.eps_diluted_adj;
  const b0 = mean([2012, 2013, 2014].map(e)), b1 = mean([2022, 2023, 2024].map(e));
  if ([2012, 2013, 2014, 2022, 2023, 2024].some(fy => e(fy) == null) || !(b0 > 0) || !(b1 >= b0 * 4 / 3)) return false;
  const ni3 = mean([2022, 2023, 2024].map(fy => rows.get(fy)?.net_income ?? NaN));
  const pe = m.mcap / ni3, pb = m.mcap / r.equity;
  return pe > 0 && pe <= 15 && r.equity > 0 && (pb <= 1.5 || pe * pb <= 22.5);
});
R.P35_all7_original = { n: orig.length, pct: pct(orig.length, LP.length), names: orig.map(x => ctx.companies.get(x.m.cik)?.name) };
const band = b => LP.filter(x => x.s.band === b).length;
R.P36_invest_pct = pct(band('Invest'), LP.length);
R.P37 = { watch_pct: pct(band('Watch'), LP.length), avoid_pct: pct(band('Avoid'), LP.length) };
const NF = Y24.sc.filter(x => !x.m.fin && x.m.mcap);
R.P37.all_nonfin_invest_pct = pct(NF.filter(x => x.s.band === 'Invest').length, NF.length);
R.P37.all_nonfin_n = NF.length;
R.A6_total_ge80_not_all_pass = LP.filter(x => x.s.total >= 80 && x.s.band !== 'Invest').length;   // average ≥ 80 but some criterion < 80 (Watch under A6)
const hi = LP.filter(x => x.s.total >= 80);
R.P39_under_old_gate_rules = {
  total_ge80: hi.length,
  would_be_watch_on_price_pct: pct(hi.filter(x => (x.s.c6 + x.s.c7) / 2 < 80).length, hi.length),
  would_be_watch_on_gate_pct: pct(hi.filter(x => ['c2', 'c3', 'c4', 'c5'].some(k => x.s[k] < 50)).length, hi.length),
};
R.P40_median_c1_large = r1(median(L.map(x => x.s.c1)));
// A11 route summary (large non-financial firms with a price)
{
  const pass = k => pct(LP.filter(x => x.s[k] >= 80).length, LP.length);
  const nm = x => `${ctx.companies.get(x.m.cik)?.name} (${x.m.ticker}) ${r1(x.s.total)}`;
  R.A11_routes_fy2024 = {
    n: LP.length,
    invest_by_route: Object.fromEntries(['Graham', 'Buffett', 'Both'].map(r => [r, LP.filter(x => x.s.route === r).length])),
    bands: Object.fromEntries(['Invest', 'Watch', 'Avoid'].map(g => [g, LP.filter(x => x.s.band === g).length])),
    bands_pct: Object.fromEntries(['Invest', 'Watch', 'Avoid'].map(g => [g, pct(LP.filter(x => x.s.band === g).length, LP.length)])),
    pass_rate_pct: Object.fromEntries(['c2', 'c6', 'c7', 'b1', 'b2', 'b3', 'b4'].map(k => [k, pass(k)])),
    lead: { Graham: LP.filter(x => x.s.lead === 'Graham').length, Buffett: LP.filter(x => x.s.lead === 'Buffett').length },
    medians: { roe: r3(median(LP.map(x => x.m.b1_roe))), oe_conv: r3(median(LP.map(x => x.m.b2_conv))), retained_return: r3(median(LP.map(x => x.m.b3_r))), oe_yield: r3(median(LP.map(x => x.m.oe_yield))), treasury_y10: Y24.b.treasury?.y10 ?? null },
    scales: Y24.b.buffett,
    invest: { Graham: LP.filter(x => x.s.route === 'Graham').map(nm), Buffett: LP.filter(x => x.s.route === 'Buffett').map(nm), Both: LP.filter(x => x.s.route === 'Both').map(nm) },
  };
}
R.invest_list_fy2024 = LP.filter(x => x.s.band === 'Invest').sort((a, b) => b.s.total - a.s.total).map(x => `${ctx.companies.get(x.m.cik)?.name} (${x.m.ticker}) ${r1(x.s.total)}`);
R.criterion_medians_large_priced = Object.fromEntries(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'total'].map(k => [k, r1(median(LP.map(x => x.s[k])))]));

// P21 change test: criterion 5 base year 2015 instead of 2012
const Y24b = runYear(2024, { c5Start: 2015 });
const lvl = v => v >= 80 ? 'H' : v >= 60 ? 'M' : 'L';
const s15 = new Map(Y24b.sc.map(x => [x.m.cik, x.s.c5]));
const comp = L.filter(x => s15.has(x.m.cik));
const changed = comp.filter(x => lvl(x.s.c5) !== lvl(s15.get(x.m.cik)));
R.P21 = { n: comp.length, changed_level_pct: pct(changed.length, comp.length), up: changed.filter(x => s15.get(x.m.cik) > x.s.c5).length, down: changed.filter(x => s15.get(x.m.cik) < x.s.c5).length };

// A10 change test (lecturer feedback): sector P/E and P/B medians from FY2023 large firms instead of FY2024.
// Everything else (non-price thresholds, FY2024 firm measures and prices) is held fixed, so any rating move is due to the median year alone.
{
  const ms23 = yearMeasures(2023, true);
  const b23 = benchmarks(ctx, ms23, 2023, ms23);
  const bAlt = { ...Y24.b, sector: Object.fromEntries(Object.entries(Y24.b.sector).map(([k, v]) => [k, { ...v, pe_med: b23.sector[k]?.pe_med ?? null, pb_med: b23.sector[k]?.pb_med ?? null }])) };
  const test = set => {
    const moves = {}, invest_moves = []; let changed = 0, c6c7_level = 0;
    for (const { m, s } of set) {
      const s2 = score(ctx, m, bAlt);
      if (lvl(s.c6) !== lvl(s2.c6) || lvl(s.c7) !== lvl(s2.c7)) c6c7_level++;
      if (s2.band !== s.band) { changed++; const k = `${s.band} -> ${s2.band}`; moves[k] = (moves[k] || 0) + 1; if (s.band === "Invest" || s2.band === "Invest") invest_moves.push(`${ctx.companies.get(m.cik)?.name} (${m.ticker}) ${k}: P/E score ${r1(s.c6)} -> ${r1(s2.c6)}, P/B score ${r1(s.c7)} -> ${r1(s2.c7)}`); }
    }
    const bands = b => Object.fromEntries(['Invest', 'Watch', 'Avoid'].map(g => [g, set.filter(x => (b ? score(ctx, x.m, bAlt).band : x.s.band) === g).length]));
    return { n: set.length, invest_moves, band_changed: changed, band_changed_pct: pct(changed, set.length), moves, c6_or_c7_level_changed: c6c7_level, bands_fy2024_medians: bands(false), bands_fy2023_medians: bands(true) };
  };
  R.A10_fy2023_medians = {
    note: 'FY2024 firms rescored with sector P/E and price-to-adjusted-book medians from FY2023 large firms; all other inputs unchanged.',
    sector_medians: Object.fromEntries(Object.keys(Y24.b.sector).sort().filter(k => Y24.b.sector[k].pe_med != null).map(k => [k, { pe_fy2024: r1(Y24.b.sector[k].pe_med), pe_fy2023: r1(b23.sector[k]?.pe_med), pb_fy2024: r3(Y24.b.sector[k].pb_med), pb_fy2023: r3(b23.sector[k]?.pb_med) }])),
    large_nonfin_priced: test(LP),
    all_nonfin_priced: test(NF),
  };
}

// ================= validation =================
function outcomes(cik, from, to) {
  const rows = ctx.P.get(cik);
  const yrs = []; for (let y = from; y <= to; y++) if (rows.get(y)?.net_income != null) yrs.push(y);
  const alive = [...rows.keys()].some(y => y >= to);
  const exit = alive ? 'survived' : (EXIT[cik] || 'other_exit');
  return { loss_share: yrs.length ? yrs.filter(y => rows.get(y).net_income < 0).length / yrs.length : null, survived: alive, failure_exit: exit === 'deregistered' || exit === 'other_exit' };
}
function epsGrowth(cik, b0, b1, years) {
  const rows = ctx.P.get(cik);
  const e = fy => { const r = rows.get(fy); return r?.eps_diluted_adj != null ? r.eps_diluted_adj * ctx.cpi[2024] / ctx.cpi[fy] : null; };
  const a = b0.map(e), z = b1.map(e);
  if (a.some(v => v == null) || z.some(v => v == null)) return null;
  const x = mean(a), y = mean(z);
  return x > 0 && y > 0 ? (y / x) ** (1 / years) - 1 : null;
}
function validate(sc, totalKey, from, to, b0, b1, yrs) {
  const groups = {};
  for (const { m, s } of sc) {
    if (m.fin) continue;
    let g;
    if (totalKey === 'routes5') {   // A11 back-test on non-price criteria: Invest by either route
      const G = ['c1', 'c2', 'c3', 'c4', 'c5'], Bk = ['c1', 'c3', 'c4', 'c5', 'b1', 'b2', 'b3'];
      const tg = mean(G.map(k => s[k])), tb = mean(Bk.map(k => s[k]));
      if (tg == null || tb == null || !isFinite(tg) || !isFinite(tb)) continue;
      g = G.every(k => s[k] >= 80) || Bk.every(k => s[k] >= 80) ? 'Invest' : Math.max(tg, tb) >= 60 ? 'Watch' : 'Avoid';
    } else if (totalKey === 'route') {
      if (s.total == null || s.band === 'Too new') continue; g = s.band;
    } else {
      const ks = Array.isArray(totalKey) ? totalKey : totalKey === 'total5' ? ['c1', 'c2', 'c3', 'c4', 'c5'] : GRAHAM_KEYS;
      const t = mean(ks.map(k => s[k]));
      if (t == null || !isFinite(t)) continue;
      g = bandOf(ks.map(k => s[k]), t);   // A6: Invest = every criterion in the run ≥ 80
    }
    (groups[g] ??= []).push({ ...outcomes(m.cik, from, to), g: epsGrowth(m.cik, b0, b1, yrs) });
  }
  return Object.fromEntries(['Invest', 'Watch', 'Avoid'].map(g => {
    const a = groups[g] || [];
    return [g, {
      n: a.length,
      median_real_eps_cagr_pct: r1(100 * median(a.map(x => x.g).filter(v => v != null))), eps_computable: a.filter(x => x.g != null).length,
      mean_loss_year_share_pct: r1(100 * mean(a.map(x => x.loss_share).filter(v => v != null))),
      still_filing_pct: pct(a.filter(x => x.survived).length, a.length),
      failure_exit_pct: pct(a.filter(x => x.failure_exit).length, a.length),
    }];
  }));
}
const Y14 = runYear(2014, { withPrice: false });
R.P38_validation_fy2014_c1to5 = validate(Y14.sc, 'total5', 2015, 2024, [2012, 2013, 2014], [2022, 2023, 2024], 10);
// For independent recounts (PowerShell): the FY2014 band of each non-financial firm on criteria 1–5
fs.writeFileSync(D('results/backtest_fy2014_bands.csv'), 'cik,band\n' + Y14.sc.filter(({ m, s }) => !m.fin).map(({ m, s }) => { const ks = ['c1', 'c2', 'c3', 'c4', 'c5'], t = mean(ks.map(k => s[k])); return t == null ? null : `${m.cik},${bandOf(ks.map(k => s[k]), t)}`; }).filter(Boolean).join('\n'));
const Y20 = runYear(2020);
R.P38_amended_fy2020_all7 = validate(Y20.sc.filter(x => x.m.mcap), GRAHAM_KEYS, 2021, 2024, [2018, 2019, 2020], [2022, 2023, 2024], 4);
// A11: the same back-tests for the Buffett route and the two-route rule
R.A11_backtest_fy2014 = {
  note: 'FY2014 firms on non-price criteria, followed to FY2024. Graham route = criteria 1–5; Buffett route = 1, 3, 4, 5 + B1–B3; either = Invest by one route or both.',
  graham_route: R.P38_validation_fy2014_c1to5,
  buffett_route: validate(Y14.sc, ['c1', 'c3', 'c4', 'c5', 'b1', 'b2', 'b3'], 2015, 2024, [2012, 2013, 2014], [2022, 2023, 2024], 10),
  either_route: validate(Y14.sc, 'routes5', 2015, 2024, [2012, 2013, 2014], [2022, 2023, 2024], 10),
};
R.A11_backtest_fy2020_all = {
  note: 'FY2020 firms with a price, all criteria, followed to FY2024 (4 years).',
  graham_route: R.P38_amended_fy2020_all7,
  buffett_route: validate(Y20.sc.filter(x => x.m.mcap), BUFFETT_KEYS, 2021, 2024, [2018, 2019, 2020], [2022, 2023, 2024], 4),
  either_route: validate(Y20.sc.filter(x => x.m.mcap), 'route', 2021, 2024, [2018, 2019, 2020], [2022, 2023, 2024], 4),
};

fs.writeFileSync(D('results/scoring_results.json'), JSON.stringify({ generated: new Date().toISOString(), ...R }, null, 1));
console.log(JSON.stringify(R, null, 1));

// ================= benchmarks for the live tool =================
// Sector medians and scale anchors from FY2024 (recalibrated when new price data is loaded).
// Only aggregates are published: no SimFin prices leave this machine (licence).
const B = Y24.b;
const benchOut = {
  generated: new Date().toISOString(), benchmark_year: 2024,
  note: 'A9: thresholds from ALL firms, not large firms only. Financial-condition, stability, dividend and growth scales pooled over every firm-year FY2010–FY2024 (SEC XBRL); sector P/E and P/B medians from FY2024 large firms with SimFin prices at fiscal year-end, because SimFin free covers FY2020–FY2024 only (all-firm price medians reported as a segment). P/E and P/B medians are scaled live by the S&P 500 (SPY) move since spy_ref_date.', pool_rows: B.pool_rows,
  spy_ref_date: '2024-12-31', cpi: ctx.cpi, size_bar_year: 2024, size_bar: B.size_bar, s_max: B.s_max, shock_years: ctx.shock,
  shock: B.shock, cv_all: B.cv_all.map(v => +v.toFixed(4)), c4_all: B.c4_all.map(v => +v.toFixed(4)), g90: B.g90,
  buffett: B.buffett, treasury: B.treasury, treasury_ref: ctx.treasury?.reference_price_date ?? null,   // A11
  sector: Object.fromEntries(Object.entries(B.sector).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([a, b]) => [a, b == null ? null : +(+b).toFixed(4)]))])),
};
fs.writeFileSync(D('app/benchmarks.json'), JSON.stringify(benchOut, null, 1));
console.log('benchmarks written');
