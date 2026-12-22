// Scoring engine: Graham-Buffett investability. 7 Graham criteria (c1–c7) and 4 Buffett criteria (b1–b4), each 0–100.
// A11: two routes to Invest. Graham route = average of c1–c7; Buffett route = average of c1, c3, c4, c5, b1–b4.
// A12: the score shown is the higher route average, and it alone sets the rating: 80+ Invest, 60+ Watch, else Avoid.
// Common scale: 80 = meets the modernised Graham bar; 100 = best in class; below 80 falls in
// proportion to the shortfall. Bands (A6): Invest = every one of the 7 criteria ≥ 80 (Graham's all-must-pass rule);
// otherwise Watch if the total is ≥ 60, else Avoid.
// Every rule here is written out in the Decision Policy / technical appendix.
// Pure functions only (no file access), so the same code runs in the Cloudflare Worker.
export const median = a => { const s = a.filter(x => x !== null && x !== undefined && !Number.isNaN(x)).sort((x, y) => x - y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export const quantile = (a, q) => { const s = a.filter(x => x != null && isFinite(x)).sort((x, y) => x - y); if (!s.length) return null; const i = (s.length - 1) * q, lo = Math.floor(i); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (i - lo); };
const mean = a => a.reduce((p, c) => p + c, 0) / a.length;
const clamp = (x, a = 0, b = 100) => Math.max(a, Math.min(b, x));
const range = (a, b) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);

export const isFinancial = s => s.startsWith('Fin-');
export const sizeBar = (cpi, fy) => 100e6 * cpi[fy] / cpi['1971'];

// ---- adjusted earnings over a window (criterion 3 rule, A2) ----
export function adjustedSeries(rows, years) {
  const cat = r => ({
    impair: Math.max((r.goodwill_impairment || 0) + (r.intangible_impairment || 0), r.asset_impairment || 0),
    restr: r.restructuring || 0, gain: r.gain_disposals || 0, disc: r.discontinued_ops || 0,
  });
  const counts = { impair: 0, restr: 0, gain: 0, disc: 0 };
  for (const fy of years) { const r = rows.get(fy); if (!r) continue; const c = cat(r); for (const k in counts) if (c[k]) counts[k]++; }
  const rec = Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, n >= 3]));
  const out = new Map();
  for (const [fy, r] of rows) {
    if (r.net_income == null) continue;
    const c = cat(r), t = fy <= 2017 ? 0.35 : 0.21;
    let a = r.net_income;
    if (!rec.disc) a -= c.disc;
    if (!rec.impair) a += (1 - t) * c.impair;
    if (!rec.restr) a += (1 - t) * c.restr;
    if (!rec.gain) a -= (1 - t) * c.gain;
    out.set(fy, a);
  }
  return out;
}

// piecewise score of a "higher is better" value against a bar / median / top
function scoreHigher(x, med, bar, top) {
  if (x == null || !isFinite(x)) return null;
  if (x >= bar) return top > bar ? 80 + 20 * clamp((x - bar) / (top - bar), 0, 1) : 80;
  if (bar > med && x >= med) return 50 + 30 * (x - med) / (bar - med);
  return med > 0 ? clamp(50 * x / med, 0, 50) : 0;
}
// price multiple relative to sector median (lower is better). C6 uses the original curve (100 at half the median or less).
// C7 (amendment A2): above the bar the score rises evenly from 80 at 3/4 of the median to 100 only at zero, so 100 is not a pass mark.
function scoreMultiple(r, evenTo0 = false) {
  if (evenTo0 && r != null && isFinite(r) && r > 0 && r <= 0.75) return 80 + 20 * (0.75 - r) / 0.75;
  if (r == null || !isFinite(r) || r <= 0) return 0;
  if (r <= 0.5) return 100;
  if (r <= 0.75) return 80 + 20 * (0.75 - r) / 0.25;
  if (r <= 1) return 50 + 30 * (1 - r) / 0.25;
  return 50 / r;   // A7: above the sector median the score shrinks gradually (1.5× = 33, 2× = 25, 5× = 10) and never reaches 0
}

export const MIN_HISTORY_YEARS = 5;   // A8: fewer years of annual reports = 'Too new' (no rating), not Avoid

// ---- raw measures for one firm at evaluation year E ----
export function measures(ctx, cik, E, price, opts = {}) {
  const { P, cpi, shock, sectorOf } = ctx;
  const rows = P.get(cik), r = rows?.get(E);
  if (!r) return null;
  const sector = sectorOf(cik), fin = isFinancial(sector);
  const W = range(Math.max(2010, E - 14), E);                 // criteria 3–4 window
  const W5 = range(opts.c5Start ?? Math.max(2010, E - 12), E);               // criterion 5 window (2012–2024 at E = 2024)
  const adj = adjustedSeries(rows, range(2009, E).filter(y => y >= W[0]));
  const m = { cik, fy: E, fye: r.fye, sector, fin, revenue: r.revenue, W: W.length, Wy: W };
  m.years = [...rows.keys()].filter(y => y >= 2009 && y <= E).length;   // A8: years of annual reports on record
  // R10: if a newer balance sheet exists (latest 10-Q), criteria 2 and 7 use it
  const L = opts.latest;
  const STOCKS = ['assets_current', 'liabilities_current', 'assets', 'liabilities', 'equity', 'deferred_rev_current', 'lt_debt_noncurrent', 'lt_debt_total', 'lt_debt_current'];
  const bs = L?.bs_date && L.bs_date > r.fye ? { ...r, ...Object.fromEntries(STOCKS.map(k => [k, L[k] ?? null])) } : r;
  m.asof = { annual_fy: E, annual_fye: r.fye, balance_sheet: bs === r ? r.fye : L.bs_date, earnings_to: r.fye };

  // C2
  if (!fin && bs.assets_current != null && bs.liabilities_current > 0) {
    const dr = bs.deferred_rev_current || 0;
    m.adj_cr = bs.liabilities_current - dr > 0 ? bs.assets_current / (bs.liabilities_current - dr) : 99;
    m.cr = bs.assets_current / bs.liabilities_current;
    m.nca_adj = bs.assets_current - (bs.liabilities_current - dr);
    const ltd = bs.lt_debt_noncurrent ?? (bs.lt_debt_total != null ? bs.lt_debt_total - (bs.lt_debt_current || 0) : null);
    m.ltd = ltd ?? 0; m.ltd_missing = ltd == null;
    m.c2_in = { ac: bs.assets_current, lc: bs.liabilities_current, dr };   // for the criterion detail view
  } else if (bs.equity != null && bs.assets > 0) {
    m.eq_assets = bs.equity / bs.assets; m.c2_method = fin ? 'financials' : 'equity/assets (no current split)';
  }
  // C3
  const ok3 = W.map(fy => {
    const a = adj.get(fy);
    if (a == null) return 0;
    if (a > 0) return 1;
    if (!shock.includes(fy)) return 0;
    // shock-year loss excused: relative loss vs sector benchmark is checked later (needs bench); store
    return 'shock';
  });
  m.c3_ok = ok3; m.c3_shock_fy = W.filter((fy, i) => ok3[i] === 'shock');
  const adjVals = W.map(fy => adj.get(fy)).filter(v => v != null);
  m.c3_cv = adjVals.length === W.length && mean(adjVals) > 0 ? Math.sqrt(mean(adjVals.map(v => (v - mean(adjVals)) ** 2))) / mean(adjVals) : null;
  m.adj_ni = Object.fromEntries([...adj].filter(([fy]) => fy >= W[0] - 3));
  // C4
  m.c4 = W.map(fy => {
    const x = rows.get(fy); if (!x) return 0;
    if (x.dividend_any === 1) return 'div';
    const prev = rows.get(fy - 1);
    if (x.shares_diluted_adj > 0 && prev?.shares_diluted_adj > 0 && x.shares_diluted_adj < prev.shares_diluted_adj) return 'bb';
    const a = adj.get(fy);
    if (a > 0 && x.equity > 0 && a / x.equity >= 0.10) return 'ret';
    return 0;
  });
  // C4 strength (A2): real growth a year in cash returned per share (dividends + buybacks), first 3 vs last 3 years of the window
  const cps = W.map(fy => { const x = rows.get(fy); if (!x || !(x.shares_diluted_adj > 0)) return null;
    const div = x.dividends_paid ?? (x.dps_declared_adj > 0 ? x.dps_declared_adj * x.shares_diluted_adj : 0);
    return ((div || 0) + (x.buybacks || 0)) / x.shares_diluted_adj * cpi[E] / cpi[fy]; });
  const cpsOk = cps.filter(v => v != null);
  if (cpsOk.length >= 6) { const c0 = mean(cpsOk.slice(0, 3)), c1 = mean(cpsOk.slice(-3)); m.c4_g = c0 > 0 && c1 > 0 ? (c1 / c0) ** (1 / (cpsOk.length - 3)) - 1 : null; }
  // C5: real adjusted EPS (in year-E dollars)
  const eps = W5.map(fy => { const x = rows.get(fy), a = adj.get(fy); return x && a != null && x.shares_diluted_adj > 0 ? a / x.shares_diluted_adj * cpi[E] / cpi[fy] : null; });
  const yrs = W5.filter((_, i) => eps[i] != null), ev = eps.filter(v => v != null);
  m.c5_avail = yrs.length; m.c5_req = W5.length;
  if (yrs.length >= 5) {
    const base = mean(ev.slice(0, 3)), end = mean(ev.slice(-3));
    const mx = mean(yrs), my = mean(ev);
    const slope = yrs.reduce((s, x, i) => s + (x - mx) * (ev[i] - my), 0) / yrs.reduce((s, x) => s + (x - mx) ** 2, 0);
    m.c5_base = base; m.c5_end = end; m.c5_g = base > 0 ? slope / base : null;
    m.c5_slope = slope; m.c5_series = yrs.map((fy, i) => [fy, ev[i]]);   // for the criterion detail view
    const sh0 = mean(yrs.slice(0, 3).map(fy => rows.get(fy).shares_diluted_adj)), sh1 = mean(yrs.slice(-3).map(fy => rows.get(fy).shares_diluted_adj));
    if (base > 0 && end > base) m.buyback_driven = -Math.log(sh1 / sh0) > 0.5 * Math.log(end / base);
  }
  // C6 / C7 inputs
  const last3 = [E - 2, E - 1, E].map(fy => adj.get(fy)).filter(v => v != null);
  m.avg_adj_ni3 = last3.length ? mean(last3) : null; m.ni_years_for_pe = last3.length;
  // R10: roll the 3-year earnings window forward to the latest quarter (GAAP year-to-date delta)
  if (L?.ytd_cur != null && L.ytd_old != null && L.q_end > r.fye && last3.length === 3) {
    m.avg_adj_ni3 = (last3.reduce((a, b) => a + b, 0) + L.ytd_cur - L.ytd_old) / 3;
    m.asof.earnings_to = L.q_end;
  }
  const capR = range(0, 4).reduce((s, k) => s + (rows.get(E - k)?.rnd || 0) * (1 - 0.2 * k), 0);
  const sgaOf = x => x ? (x.sga ?? ((x.ga != null || x.selling_mkt != null) ? (x.ga || 0) + (x.selling_mkt || 0) : null)) : null;
  const capO = range(0, 4).reduce((s, k) => s + 0.3 * (sgaOf(rows.get(E - k)) || 0) * (1 - 0.2 * k), 0);
  m.book = bs.equity; m.book_adj = bs.equity != null ? bs.equity + (fin ? 0 : capR + capO) : null;
  m.book_rnd = fin ? 0 : capR; m.book_sga = fin ? 0 : capO;   // for the criterion detail view
  // ---- Buffett route (A11): last 10 fiscal years ----
  const W10 = range(Math.max(2010, E - 9), E);
  // B1 return on equity (yearly, on average equity), median over the window; debt in years of average earnings
  const roeY = [], rocY = [];
  for (const fy of W10) {
    const x = rows.get(fy), a = adj.get(fy); if (!x || a == null) continue;
    const e0 = rows.get(fy - 1)?.equity, e1 = x.equity;
    const eq = e1 > 0 && e0 > 0 ? (e0 + e1) / 2 : e1 > 0 ? e1 : null;
    if (eq) roeY.push(a / eq);
    const d = x.lt_debt_noncurrent ?? (x.lt_debt_total != null ? x.lt_debt_total - (x.lt_debt_current || 0) : 0);
    if ((e1 ?? 0) + (d || 0) > 0) rocY.push(a / ((e1 ?? 0) + (d || 0)));
  }
  if (roeY.length >= 5) { m.b1_roe = median(roeY); m.b1_n = roeY.length; m.b1_basis = 'equity'; }
  else if (rocY.length >= 5) { m.b1_roe = median(rocY); m.b1_n = rocY.length; m.b1_basis = 'equity+debt'; }
  m.b1_series = W10.map(fy => { const x = rows.get(fy), a = adj.get(fy); const e0 = rows.get(fy - 1)?.equity, e1 = x?.equity; const eq = e1 > 0 && e0 > 0 ? (e0 + e1) / 2 : e1 > 0 ? e1 : null; return [fy, a != null && eq ? a / eq : null]; });
  const ltdNow = bs.lt_debt_noncurrent ?? (bs.lt_debt_total != null ? bs.lt_debt_total - (bs.lt_debt_current || 0) : null);
  m.b1_ltd = ltdNow ?? 0; m.b1_debt_years = m.avg_adj_ni3 > 0 ? m.b1_ltd / m.avg_adj_ni3 : null;
  // B2 owner earnings = cash from operations − capital spending (Buffett 1986: earnings + non-cash charges − capex the business needs)
  const oeY = fy => { const x = rows.get(fy); if (!x || x.cfo == null) return null; return x.cfo - (x.capex || 0); };
  let sOE = 0, sNI = 0, nB2 = 0, capexSeen = false;
  for (const fy of W10) { const o = oeY(fy), a = adj.get(fy); if (o == null || a == null) continue; sOE += o; sNI += a; nB2++; if (rows.get(fy).capex != null) capexSeen = true; }
  m.b2_n = nB2; m.b2_oe = sOE; m.b2_ni = sNI; m.b2_capex_missing = nB2 > 0 && !capexSeen;
  m.b2_conv = nB2 >= 5 && sNI > 0 ? sOE / sNI : null;
  const oe3 = [E - 2, E - 1, E].map(oeY).filter(v => v != null);
  m.avg_oe3 = fin ? m.avg_adj_ni3 : oe3.length === 3 ? mean(oe3) : null;
  // B3 retained-earnings test (Buffett 1984): extra real yearly profit per real dollar kept (after dividends and buybacks)
  const real = (v, fy) => v * cpi[E] / cpi[fy];
  const yrs3 = W10.filter(fy => adj.get(fy) != null && rows.get(fy));
  if (yrs3.length >= 5) {
    let R = 0;
    for (const fy of yrs3) { const x = rows.get(fy); const div = x.dividends_paid ?? (x.dps_declared_adj > 0 && x.shares_diluted_adj > 0 ? x.dps_declared_adj * x.shares_diluted_adj : 0); R += real(adj.get(fy) - (div || 0) - (x.buybacks || 0), fy); }
    const g0 = mean(yrs3.slice(0, 3).map(fy => real(adj.get(fy), fy))), g1 = mean(yrs3.slice(-3).map(fy => real(adj.get(fy), fy)));
    m.b3_profit = yrs3.reduce((s, fy) => s + real(adj.get(fy), fy), 0);   // total real profit over the window: a loss-maker has nothing to keep
    m.b3_rev = yrs3.reduce((s, fy) => s + real(rows.get(fy).revenue || 0, fy), 0);
    m.b3_retained = R; m.b3_gain = g1 - g0; m.b3_from = yrs3[0]; m.b3_to = yrs3[yrs3.length - 1];
    m.b3_r = R > 0 ? (g1 - g0) / R : null;
  }
  // live price: market cap = price × latest share count (R10)
  if (price && !price.mcap && price.close > 0 && L?.shares_now > 0) price = { ...price, mcap: price.close * L.shares_now, shares: L.shares_now };
  if (price?.mcap) {
    m.mcap = price.mcap; m.price = price.close; m.price_date = price.price_date || price.date; m.ticker = price.ticker;
    m.pe = m.avg_adj_ni3 > 0 ? price.mcap / m.avg_adj_ni3 : null;
    m.pb = m.book > 0 ? price.mcap / m.book : null;
    m.pb_adj = m.book_adj > 0 ? price.mcap / m.book_adj : null;
    m.oe_yield = m.avg_oe3 != null ? m.avg_oe3 / price.mcap : null;
  }
  return m;
}

// ---- benchmarks from a cross-section of measures (large firms only) ----
// A9 (Victor's feedback): thresholds come from ALL firms, not large firms only; firm size is a reported segment.
// pool = firm-years used for the non-price thresholds (the 15-year table); ms = firms in year E (price medians, shock year).
// opts.largeOnly reproduces the pre-A9 thresholds for the segment comparison.
export function benchmarks(ctx, ms, E, pool = ms, opts = {}) {
  const bar = sizeBar(ctx.cpi, E);
  const large = opts.largeOnly ? ms.filter(m => m.revenue >= bar) : ms;          // firms in year E
  const P = opts.largeOnly ? large : pool;                                          // firm-years for non-price thresholds
  const by = (k, src = large) => { const o = {}; for (const m of src) (o[m.sector] ??= []).push(m[k]); return o; };
  const b = { E, size_bar: bar, s_max: Math.max(...ms.map(m => m.revenue || 0)), sector: {} };
  // Price medians: large firms in year E (prices exist only FY2020–FY2024, so no 100k-row price table is possible; the all-firm
  // medians are reported as a segment in scoring_results.A9_segment). opts.allFirmPrices uses all firms instead.
  const LG = opts.allFirmPrices ? ms : ms.filter(m => m.revenue >= bar);
  const cr = by('adj_cr', P), ea = by('eq_assets', P), pe = by('pe', LG), pb = by('pb_adj', LG);
  for (const s of new Set([...large, ...P].map(m => m.sector))) {
    const crs = (cr[s] || []).filter(x => x != null), eas = (ea[s] || []).filter(x => x != null);
    b.sector[s] = {
      n: large.filter(m => m.sector === s).length, n_pool: P.filter(m => m.sector === s).length,
      cr_med: median(crs), cr_q3: quantile(crs, 0.75), cr_q90: quantile(crs, 0.9),
      ea_med: median(eas), ea_q3: quantile(eas, 0.75), ea_q90: quantile(eas, 0.9),
      pe_med: median((pe[s] || []).filter(x => x > 0)), pb_med: median((pb[s] || []).filter(x => x > 0)),
    };
  }
  // shock benchmark: sector median of adj / normal revenue in each shock year
  b.shock = {};
  for (const sy of ctx.shock) {
    const o = {};
    for (const m of large) {
      const rows = ctx.P.get(m.cik), a = m.adj_ni[sy];
      const nr = [1, 2, 3].map(k => rows.get(sy - k)?.revenue);
      if (a == null || nr.some(v => v == null)) continue;
      (o[m.sector] ??= []).push(a / mean(nr));
    }
    b.shock[sy] = Object.fromEntries(Object.entries(o).map(([s, a]) => [s, median(a)]));
  }
  b.cv_all = P.filter(m => m.c3_ok.every(v => v === 1)).map(m => m.c3_cv).filter(v => v != null).sort((x, y) => x - y);
  b.c4_all = P.filter(m => m.c4.every(Boolean)).map(m => m.c4_g).filter(v => v != null && isFinite(v)).sort((x, y) => x - y);
  b.g90 = quantile(P.map(m => m.c5_g).filter(v => v != null && v > 0), 0.9);
  // A11 Buffett scales, pooled over the same firm-years as the other non-price thresholds
  const qs = k => { const a = P.map(m => m[k]).filter(v => v != null && isFinite(v)); return { med: median(a), q90: quantile(a, 0.9), n: a.length }; };
  b.buffett = { roe: qs('b1_roe'), conv: qs('b2_conv'), rr: qs('b3_r') };
  b.treasury = ctx.treasury?.[E] ?? null;   // 10-year Treasury at the fiscal year-end (B4)
  return b;
}

// ---- band (A6): Invest only if every criterion clears the bar ----
export const allPass = parts => parts.every(v => v != null && v >= 80);
export const bandOf = (parts, total) => total == null ? 'Unpriced' : allPass(parts) ? 'Invest' : total >= 60 ? 'Watch' : 'Avoid';
// A11 two routes to Invest: Graham (fair company, wonderful price) and Buffett (wonderful company, fair price).
export const SHARED = ['c1', 'c3', 'c4', 'c5'];
export const GRAHAM_KEYS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'];
export const BUFFETT_KEYS = ['c1', 'c3', 'c4', 'c5', 'b1', 'b2', 'b3', 'b4'];
// A13 equal strictness: ROE bar 20% (Buffett 1987 letter: over 20% with little debt); price bar = owner-earnings yield of 1.5× the 10-year Treasury
export const B_BARS = { oe_k: 1.5, roe: 0.20, debt_years: 3, conv: 0.8, rr: 0.10 };
// s: scores keyed c1..c7, b1..b4. Returns {band, route, total, total_graham, total_buffett, lead}
export function routeBand(s) {
  const avg = ks => ks.every(k => s[k] != null) ? mean(ks.map(k => s[k])) : null;
  const tg = avg(GRAHAM_KEYS), tb = avg(BUFFETT_KEYS);
  const g = tg != null && tg >= 80, bu = tb != null && tb >= 80;   // A12: a route passes when its average reaches 80
  const route = g && bu ? 'Both' : g ? 'Graham' : bu ? 'Buffett' : null;
  const lead = tg == null && tb == null ? null : (tb ?? -1) > (tg ?? -1) ? 'Buffett' : 'Graham';
  const total = tg == null && tb == null ? null : Math.max(tg ?? -Infinity, tb ?? -Infinity);
  const band = total == null ? 'Unpriced' : total >= 80 ? 'Invest' : total >= 60 ? 'Watch' : 'Avoid';
  return { band, route, total, total_graham: tg, total_buffett: tb, lead };
}

// ---- scores ----
export function score(ctx, m, b) {
  const s = {}, flags = [], na = [], why = {};   // why: intermediate numbers for the criterion detail view   // na: criteria that cannot be measured (scored 0, shown as 'not measurable')
  const sb = b.sector[m.sector] || {};
  // C1 size (log scale, Entry 5)
  const S = m.revenue, T = b.size_bar;
  if (!(S > 0)) na.push('c1');
  why.c1 = { S, T, smax: b.s_max };
  s.c1 = !(S > 0) ? 0 : S >= T ? 80 + 20 * Math.log(S / T) / Math.log(b.s_max / T) : clamp(80 * Math.log(S / 1e6) / Math.log(T / 1e6), 0, 80);
  // C2
  if (m.adj_cr != null) {
    const bar = Math.min(2, sb.cr_q3 ?? 2), top = Math.max(sb.cr_q90 ?? bar * 1.5, bar * 1.25);
    const a = scoreHigher(m.adj_cr, sb.cr_med ?? 1, bar, top);
    let d;
    if (m.ltd === 0) d = m.nca_adj > 0 ? 100 : 60;
    else if (m.nca_adj <= 0) d = 0;
    else { const r = m.ltd / m.nca_adj; d = r <= 1 ? 80 + 20 * (1 - r) : 80 / r; }
    s.c2 = (a + d) / 2; s.c2_detail = { liquidity: a, debt: d };
    why.c2 = { method: 'cr', x: m.adj_cr, med: sb.cr_med ?? 1, bar, top, a, d, ltd: m.ltd, nca: m.nca_adj, ltd_missing: !!m.ltd_missing, ...(m.c2_in || {}) };
    if (m.ltd_missing) flags.push('long-term debt not tagged (treated as 0)');
  } else if (m.eq_assets != null) {
    s.c2 = scoreHigher(m.eq_assets, sb.ea_med ?? 0.3, sb.ea_q3 ?? 0.4, sb.ea_q90 ?? 0.5); s.c2_method = m.c2_method;
    why.c2 = { method: 'ea', x: m.eq_assets, med: sb.ea_med ?? 0.3, bar: sb.ea_q3 ?? 0.4, top: sb.ea_q90 ?? 0.5, fin: m.fin };
  } else { s.c2 = 0; na.push('c2'); flags.push('no balance sheet data'); }
  // C3
  const ok = m.c3_ok.map((v, i) => {
    if (v !== 'shock') return v;
    const sy = m.Wy[i];
    const rows = ctx.P.get(m.cik), nr = mean([1, 2, 3].map(k => rows.get(sy - k)?.revenue ?? NaN));
    const pre = mean([1, 2, 3].map(k => m.adj_ni[sy - k] ?? NaN));
    const bench = b.shock[sy]?.[m.sector];
    if (!(nr > 0) || bench == null || isNaN(pre)) return 0;
    const rel = m.adj_ni[sy] / nr >= bench, rec = [1, 2].some(k => (m.adj_ni[sy + k] ?? -Infinity) >= pre);
    return rel && rec ? 1 : 0;
  });
  const k3 = ok.filter(v => v === 1).length;
  why.c3 = { years: m.Wy, ok, raw: m.c3_ok, adj: m.Wy.map(fy => m.adj_ni[fy] ?? null), k: k3, W: m.W, cv: m.c3_cv };
  if (k3 < m.W) s.c3 = 80 * k3 / m.W;
  else { const n = b.cv_all.length, rank = m.c3_cv == null ? n : b.cv_all.filter(v => v < m.c3_cv).length; s.c3 = 80 + 20 * (1 - rank / Math.max(1, n)); Object.assign(why.c3, { rank, n }); }
  s.c3_years = `${k3}/${m.W}`;
  // C4
  const k4 = m.c4.filter(Boolean).length;
  // pass = cash returned (or well retained) every year = 80; above that, rank of real per-share growth in cash returned among large passers (A2)
  if (k4 < m.W) s.c4 = 80 * k4 / m.W;
  else { const a = b.c4_all || []; s.c4 = a.length && m.c4_g != null ? 80 + 20 * a.filter(v => v < m.c4_g).length / a.length : 80; why.c4r = { below: m.c4_g != null ? a.filter(v => v < m.c4_g).length : null, n: a.length }; }
  why.c4 = { years: m.Wy, kinds: m.c4, k: k4, W: m.W, g: m.c4_g ?? null, ...(why.c4r || {}) }; delete why.c4r;
  s.c4_detail = { dividend: m.c4.filter(v => v === 'div').length, buyback: m.c4.filter(v => v === 'bb').length, retained_well: m.c4.filter(v => v === 'ret').length, years: m.W, growth: m.c4_g ?? null };
  // C5
  if (m.c5_avail < 5) { s.c5 = 0; na.push('c5'); flags.push('earnings record too short for growth test'); }
  else if (!(m.c5_base > 0)) { s.c5 = m.c5_end > 0 ? 40 : 0; if (!(m.c5_end > 0)) na.push('c5'); }
  else {
    const bar = (1 / 3) / 10, g = m.c5_g;
    s.c5 = g >= bar ? 80 + 20 * clamp((g - bar) / Math.max(1e-9, (b.g90 ?? bar * 3) - bar), 0, 1) : g >= 0 ? 40 + 40 * g / bar : 40 * bar / (bar - g);   // A7: flat = 40, falling earnings shrink toward (never to) 0
    s.c5 *= m.c5_avail / m.c5_req;
  }
  why.c5 = { avail: m.c5_avail, req: m.c5_req, base: m.c5_base ?? null, end: m.c5_end ?? null, g: m.c5_g ?? null, slope: m.c5_slope ?? null, series: m.c5_series || [], bar: (1 / 3) / 10, g90: b.g90 ?? (1 / 3) / 10 * 3, buyback_driven: !!m.buyback_driven };
  if (m.buyback_driven) flags.push('EPS growth mostly from buybacks');
  // C6 / C7
  if (m.mcap) {
    s.c6 = m.pe ? scoreMultiple(m.pe / sb.pe_med) : 0; if (!m.pe || !(sb.pe_med > 0)) na.push('c6');
    s.c7 = m.pb_adj ? scoreMultiple(m.pb_adj / sb.pb_med, true) : 0; if (!m.pb_adj || !(sb.pb_med > 0)) na.push('c7');
    if (!m.pe) flags.push('no positive 3-year earnings (P/E undefined)');
    why.c6 = { mcap: m.mcap, price: m.price, ni3: m.avg_adj_ni3, ni_years: m.ni_years_for_pe, pe: m.pe ?? null, med: sb.pe_med ?? null, r: m.pe && sb.pe_med ? m.pe / sb.pe_med : null };
    why.c7 = { mcap: m.mcap, book: m.book ?? null, rnd: m.book_rnd ?? 0, sga: m.book_sga ?? 0, book_adj: m.book_adj ?? null, pb: m.pb_adj ?? null, med: sb.pb_med ?? null, r: m.pb_adj && sb.pb_med ? m.pb_adj / sb.pb_med : null, fin: m.fin };
  } else { s.c6 = null; s.c7 = null; flags.push('no price'); }
  // ---- Buffett route (A11) ----
  const BB = b.buffett || {};
  // B1 return on equity with little debt
  if (m.b1_roe == null) { s.b1 = 0; na.push('b1'); flags.push('return on equity not measurable (under 5 years with positive equity)'); }
  else {
    const rq = scoreHigher(m.b1_roe, Math.min(BB.roe?.med ?? 0.08, B_BARS.roe * 0.99), B_BARS.roe, Math.max(BB.roe?.q90 ?? 0.3, B_BARS.roe * 1.5));
    let dq = null;
    if (!m.fin) { const y = m.b1_debt_years; dq = m.b1_ltd <= 0 ? 100 : y == null ? 0 : y <= B_BARS.debt_years ? 80 + 20 * (1 - y / B_BARS.debt_years) : 80 * B_BARS.debt_years / y; }
    s.b1 = dq == null ? rq : (rq + dq) / 2; s.b1_detail = { roe: rq, debt: dq };
    if (m.b1_basis === 'equity+debt') flags.push('negative equity: return measured on equity plus debt');
  }
  why.b1 = { roe: m.b1_roe ?? null, n: m.b1_n ?? 0, basis: m.b1_basis ?? null, series: m.b1_series || [], med: BB.roe?.med ?? null, q90: BB.roe?.q90 ?? null, bar: B_BARS.roe, ltd: m.b1_ltd ?? null, ni3: m.avg_adj_ni3 ?? null, debt_years: m.b1_debt_years ?? null, debt_bar: B_BARS.debt_years, fin: m.fin, roe_score: s.b1_detail?.roe ?? null, debt_score: s.b1_detail?.debt ?? null };
  // B2 owner earnings
  if (m.fin) { s.b2 = 80; flags.push('financial firm: owner earnings taken as net income'); }
  else if (m.b2_conv == null) { s.b2 = 0; na.push('b2'); }
  else s.b2 = m.b2_oe <= 0 ? 0 : scoreHigher(m.b2_conv, Math.min(BB.conv?.med ?? 0.6, B_BARS.conv * 0.99), B_BARS.conv, Math.max(BB.conv?.q90 ?? 1.2, B_BARS.conv * 1.25));
  if (m.b2_capex_missing) flags.push('capital spending not tagged (treated as 0)');
  why.b2 = { oe: m.b2_oe ?? null, ni: m.b2_ni ?? null, n: m.b2_n ?? 0, conv: m.b2_conv ?? null, med: BB.conv?.med ?? null, q90: BB.conv?.q90 ?? null, bar: B_BARS.conv, fin: m.fin, capex_missing: !!m.b2_capex_missing };
  // B3 retained-earnings test
  if (m.b3_retained == null) { s.b3 = 0; na.push('b3'); }
  else if (!(m.b3_profit > 0)) {   // A13 lost money over the decade: 40 near break-even, falling on a log scale to 0 at losses as large as sales
    const L = m.b3_rev > 0 ? Math.min(-m.b3_profit / m.b3_rev, 1) : 1;
    s.b3 = 40 * (1 - Math.log(1 + 9 * L) / Math.log(10)); s.b3_basis = 'loss'; s.b3_loss = L;
    flags.push('lost money over the decade, so no profit was kept: scored by the size of the loss');
  } else {   // A13 kept nothing (paid it all out): same scale, per dollar earned instead of per dollar kept
    const kept = m.b3_retained > 0; s.b3_basis = kept ? 'kept' : 'earned'; s.b3_rr = m.b3_gain / (kept ? m.b3_retained : m.b3_profit);
    s.b3 = scoreHigher(s.b3_rr, Math.min(BB.rr?.med ?? 0.05, B_BARS.rr * 0.99), B_BARS.rr, Math.max(BB.rr?.q90 ?? 0.3, B_BARS.rr * 1.5));
    if (!kept) flags.push('handed back all its profit, so the test uses each dollar earned instead of each dollar kept');
  }
  why.b3 = { basis: s.b3_basis ?? null, profit: m.b3_profit ?? null, rev: m.b3_rev ?? null, loss: s.b3_loss ?? null, retained: m.b3_retained ?? null, gain: m.b3_gain ?? null, r: s.b3_rr ?? m.b3_r ?? null, from: m.b3_from ?? null, to: m.b3_to ?? null, med: BB.rr?.med ?? null, q90: BB.rr?.q90 ?? null, bar: B_BARS.rr };
  // B4 price vs owner earnings (owner-earnings yield against the 10-year Treasury)
  const TY = b.treasury?.y10;
  if (m.mcap) {
    const y = m.oe_yield;
    s.b4 = !(TY > 0) ? null : y == null || !(y > 0) ? 0 : y >= TY * B_BARS.oe_k ? 80 + 20 * clamp(y / (TY * B_BARS.oe_k) - 1, 0, 1) : 80 * y / (TY * B_BARS.oe_k);
    if (y == null || !(y > 0)) { na.push('b4'); flags.push('no positive owner earnings (price test undefined)'); }
    why.b4 = { k: B_BARS.oe_k, mcap: m.mcap, oe3: m.avg_oe3 ?? null, y: y ?? null, t: TY ?? null, t_date: b.treasury?.date ?? null, fin: m.fin };
  } else s.b4 = null;
  const R = routeBand(s);
  s.total = R.total; s.band = R.band; s.route = R.route; s.lead = R.lead; s.total_graham = R.total_graham; s.total_buffett = R.total_buffett;
  s.years = m.years;
  if (m.years < MIN_HISTORY_YEARS) { s.band = 'Too new'; flags.push(`only ${m.years} year${m.years === 1 ? '' : 's'} of annual reports; rated once ${MIN_HISTORY_YEARS} are on record`); }   // A8
  for (const [k, lab] of [['c2', 'financial condition'], ['c3', 'earnings stability'], ['c4', 'shareholder returns'], ['c5', 'earnings growth'], ['c6', 'price vs earnings'], ['c7', 'price vs assets'], ['b1', 'return on equity'], ['b2', 'owner earnings'], ['b3', 'retained earnings'], ['b4', 'price vs owner earnings']]) if (s[k] != null && s[k] < 50) flags.push('weak: ' + lab);
  s.flags = flags; s.na = na; s.why = why;
  return s;
}
