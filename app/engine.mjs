// Graham-Buffett screener: decision engine shared by the page (browser) and the Node tests.
// Pure functions only: no fetch, no DOM. The same extract/score code as the batch pipeline,
// so a live score and the pipeline score for the same inputs are identical.
// Code computes; the AI only explains (Decision Policy rule: "code decides").
import { extractCompany } from '../pipeline/lib/extract.mjs';
import { measures, score, sizeBar, SHARED, GRAHAM_KEYS, BUFFETT_KEYS } from '../pipeline/lib/score.mjs';

export const SPY_REF = { date: '2024-12-31', close: 586.08 };   // SPY close on the benchmark date (A4)
export const DEFAULT_CAP_PCT = 25;                                 // budget rule: max 25% of the quarter budget per stock
export const BAND_ORDER = { Invest: 0, Watch: 1, Avoid: 2, 'Too new': 3, 'Not rated': 4 };
export const CRITERIA = [
  // Neutral names: Graham's titles ("Strong financial condition", "Adequate size", "Moderate price…") read as a verdict
  // whatever the score (H33); the verdict comes from critVerdict(score) instead. Graham's titles are in GRAHAM_TITLES.
  ['c1', 'Size'], ['c2', 'Financial condition'], ['c3', 'Earnings stability'],
  ['c4', 'Shareholder returns'], ['c5', 'Earnings growth'], ['c6', 'Price vs earnings'], ['c7', 'Price vs assets'],
  // A11 Buffett route
  ['b1', 'Return on equity'], ['b2', 'Owner earnings'], ['b3', 'Retained earnings'], ['b4', 'Price vs owner earnings'],
];
// A11: shared base, then each route's own tests. Invest = every test on one route scores 80+.
export const CRIT_GROUPS = [
  { key: 'shared', label: 'Both routes', keys: SHARED },
  { key: 'graham', label: "Graham's route", keys: ['c2', 'c6', 'c7'] },
  { key: 'buffett', label: "Buffett's route", keys: ['b1', 'b2', 'b3', 'b4'] },
];
export { GRAHAM_KEYS, BUFFETT_KEYS };
export const ROUTE_LABEL = { Graham: "Graham's route: a fair company at a wonderful price", Buffett: "Buffett's route: a wonderful company at a fair price", Both: 'Both routes: Graham and Buffett agree' };

const r1 = x => x == null || !isFinite(x) ? null : Math.round(x * 10) / 10;
const usd = x => x == null || !isFinite(x) ? 'n/a' : Math.abs(x) >= 1e9 ? `$${(x / 1e9).toFixed(1)}bn` : Math.abs(x) >= 1e6 ? `$${(x / 1e6).toFixed(0)}m` : `$${Math.round(x).toLocaleString('en-US')}`;
const pct = x => x == null || !isFinite(x) ? 'n/a' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`;
const fix = (x, d = 1) => x == null || !isFinite(x) ? 'n/a' : x.toFixed(d);

// ---------------------------------------------------------------- scoring
// facts: SEC companyfacts JSON; meta: {cik, ticker, name, sector}; price: {close, date, source, fetched_at};
// spy: {close, date}; bench: data/app/benchmarks.json
export function scoreFromFacts(facts, meta, price, spy, bench) {
  const { cik, ticker, name, sector } = meta;
  const ex = extractCompany(facts, cik);
  if (!ex.rows.length) return { ok: false, ticker, name, error: `No usable annual filings (${ex.status}).` };
  const P = new Map([[cik, new Map(ex.rows.map(r => [r.fy, r]))]]);
  const cpi = { ...bench.cpi }; for (let y = 2026; y <= 2035; y++) cpi[y] ??= cpi[y - 1];
  const ctx = { P, cpi, shock: bench.shock_years, sectorOf: () => sector };
  const E = Math.max(...P.get(cik).keys());
  const m = measures(ctx, cik, E, price ? { close: price.close, date: price.date, ticker } : null, { latest: ex.latest });
  if (!m) return { ok: false, ticker, name, error: 'Not enough filing history to score.' };
  const mkt = spy?.close > 0 ? spy.close / SPY_REF.close : 1;
  const sec = { ...(bench.sector[sector] || {}) };
  if (sec.pe_med) sec.pe_med *= mkt;                 // market-move scaling of the sector multiples (A4)
  if (sec.pb_med) sec.pb_med *= mkt;
  // B4 compares owner earnings with today's 10-year Treasury yield (from the Worker, with SPY); falls back to the benchmark year-end yield
  const ust = spy?.treasury?.y10 > 0 ? { ...spy.treasury, live: true } : bench.treasury ? { ...bench.treasury, live: false } : null;
  const b = { ...bench, size_bar: sizeBar(cpi, Math.min(E, 2025)), sector: { ...bench.sector, [sector]: sec }, treasury: ust };
  const s = score(ctx, m, b);
  const lossYears = m.Wy.filter((fy, i) => m.c3_ok[i] !== 1);
  const result = {
    ok: true, ticker, cik, name, sector, band: s.band === 'Unpriced' ? 'Not rated' : s.band, total: s.band === 'Too new' ? null : r1(s.total), years: s.years,
    route: s.band === 'Invest' ? s.route : null, lead: s.lead, totals: { graham: r1(s.total_graham), buffett: r1(s.total_buffett) },
    scores: Object.fromEntries(CRITERIA.map(([k]) => [k, r1(s[k])])),
    flags: s.flags, na: s.na, derive: s.why,   // intermediate numbers for the criterion detail view (app/explain.mjs)
    numbers: {
      revenue: m.revenue, size_bar: b.size_bar, adj_current_ratio: m.adj_cr, equity_to_assets: m.eq_assets,
      long_term_debt: m.ltd, adj_net_current_assets: m.nca_adj, profitable_years: s.c3_years, loss_years: lossYears,
      returns: s.c4_detail, eps_trend_per_year: m.c5_g, market_cap: m.mcap, pe: m.pe, sector_pe_today: sec.pe_med,
      pb_adj: m.pb_adj, sector_pb_today: sec.pb_med, margin_of_safety: m.pe && sec.pe_med ? m.pe / sec.pe_med : null,
      roe: m.b1_roe ?? null, roe_basis: m.b1_basis ?? null, debt_years: m.b1_debt_years ?? null, oe_conv: m.b2_conv ?? null, owner_earnings_10y: m.b2_oe ?? null,
      retained_10y: m.b3_retained ?? null, retained_gain: m.b3_gain ?? null, retained_return: m.b3_r ?? null, owner_earnings_3y: m.avg_oe3 ?? null, oe_yield: m.oe_yield ?? null, treasury_y10: ust?.y10 ?? null, fin: m.fin,
    },
    asof: m.asof,
    sources: {
      price: price ? { value: price.close, date: price.date, source: price.source, fetched_at: price.fetched_at, override: !!price.override } : null,
      market: { spy_now: spy?.close ?? null, spy_date: spy?.date ?? null, spy_ref: SPY_REF.close, spy_ref_date: SPY_REF.date, factor: r1(mkt * 100) / 100 },
      sec: { cik, latest_annual_fy: m.asof.annual_fy, annual_year_end: m.asof.annual_fye, balance_sheet_date: m.asof.balance_sheet, earnings_through: m.asof.earnings_to, shares: ex.latest?.shares_now ?? null, shares_date: ex.latest?.shares_date ?? null },
      benchmarks: { year: bench.benchmark_year, generated: bench.generated },
      treasury: ust ? { y10: ust.y10, date: ust.date, live: ust.live, source: 'U.S. Treasury daily par yield curve, 10 Yr' } : null,
    },
  };
  result.working = explainCriteria(result);
  return result;
}

// One short plain-English line per criterion (what we found · what we look for) and a short source.
// The method detail lives on the page's "Data source" tab, not here.
const day = iso => { if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso || 'n/a'; const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return `${d} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[m - 1]} ${y}`; };
const times = x => x == null || !isFinite(x) ? 'n/a' : `${x.toFixed(1)}×`;
const pctAbs = (x, d = 0) => x == null || !isFinite(x) ? 'n/a' : `${(x * 100).toFixed(d)}%`;
export function explainCriteria(r) {
  const n = r.numbers, src = r.sources.sec, ret = n.returns || {}, p = r.sources.price;
  const [good, all] = String(n.profitable_years || '0/0').split('/').map(Number);
  const q = (ret.dividend || 0) + (ret.buyback || 0) + (ret.retained_well || 0), W = ret.years || 0;
  const g5 = n.eps_trend_per_year != null ? n.eps_trend_per_year * 10 : null;
  return {
    c1: { what: `Sales ${usd(n.revenue)} a year · minimum ${usd(n.size_bar)}`, source: `SEC annual report, FY${src.latest_annual_fy}` },
    c2: n.adj_current_ratio != null
      ? { what: `Short-term assets cover bills ${times(n.adj_current_ratio)} (aim 2×) · ${n.long_term_debt > 0 ? (n.long_term_debt <= n.adj_net_current_assets ? `long-term debt ${usd(n.long_term_debt)}, covered by ${usd(n.adj_net_current_assets)} of spare short-term assets` : `long-term debt ${usd(n.long_term_debt)}, more than the ${usd(Math.max(0, n.adj_net_current_assets))} of spare short-term assets`) : 'no long-term debt'}`, source: `SEC balance sheet, ${day(src.balance_sheet_date)}` }
      : { what: `Equity is ${fix((n.equity_to_assets ?? NaN) * 100, 0)}% of assets (compared with similar financial firms)`, source: `SEC balance sheet, ${day(src.balance_sheet_date)}` },
    c3: (() => { const loss = n.loss_years || [], made = Math.max(0, all - loss.length); return { what: `Profitable in ${made} of the last ${all} years${loss.length ? ` · ${loss.length === 1 ? 'loss' : 'losses'} in ${loss.join(', ')}` : ''}`, source: 'SEC annual reports' }; })(),
    c4: { what: `${q === W && ret.dividend === W ? 'Paid a dividend every year' : q === W ? 'Rewarded shareholders every year' : `Rewarded shareholders in ${q} of ${W} years`}${ret.growth != null ? ` · payout per share ${ret.growth >= 0 ? 'up' : 'down'} ${Math.abs(ret.growth * 100).toFixed(1)}% a year after inflation` : ''}`, source: 'SEC annual reports (dividends, buybacks)' },
    c5: { what: g5 != null ? `Earnings per share ${g5 >= 0 ? 'up' : 'down'} ${Math.abs(g5 * 100).toFixed(0)}% over 10 years, after inflation · aim +33%` : 'Not enough profitable years to measure growth', source: 'SEC annual reports, adjusted for inflation' },
    c6: { what: n.pe ? `Price is ${times(n.pe)} yearly earnings · sector typical ${times(n.sector_pe_today)}` : 'No profits, so no price-to-earnings to compare', source: p ? `${p.override ? 'Rehearsal price from the Sheet' : `Price $${fix(p.value, 2)} on ${day(p.date)}`} · earnings to ${day(src.earnings_through)}` : `Earnings to ${day(src.earnings_through)}` },
    c7: { what: n.pb_adj ? `Price is ${times(n.pb_adj)} adjusted book value · sector typical ${times(n.sector_pb_today)}` : 'Book value is zero or negative', source: `SEC balance sheet, ${day(src.balance_sheet_date)}` },
    b1: { what: n.roe != null ? `Typical return on ${n.roe_basis === 'equity+debt' ? 'equity plus debt' : 'equity'} ${pctAbs(n.roe)} a year over 10 years · aim 15%${n.fin ? '' : n.debt_years == null ? ' · no profits to repay debt from' : n.long_term_debt > 0 || n.debt_years > 0 ? ` · debt = ${fix(n.debt_years)} years of earnings (aim 3 or less)` : ' · no long-term debt'}` : 'Not enough years with positive equity to measure', source: 'SEC annual reports' },
    b2: { what: n.fin ? 'Financial firm: owner earnings taken as net income' : n.oe_conv != null ? `${pctAbs(n.oe_conv)} of reported profit arrived as owner cash (cash from operations minus capital spending) over 10 years · aim 80%` : 'Not enough cash-flow history to measure', source: 'SEC cash-flow statements' },
    b3: { what: n.retained_10y == null ? 'Not enough years to test' : !(n.retained_10y > 0) ? 'Paid out all its earnings (dividends and buybacks), so no kept dollar to test' : `Kept ${usd(n.retained_10y)} over 10 years; yearly profit ${n.retained_gain >= 0 ? 'rose' : 'fell'} ${usd(Math.abs(n.retained_gain))} · ${n.retained_return >= 0 ? '' : '-'}${pctAbs(Math.abs(n.retained_return))} a year per dollar kept (aim 10%)`, source: 'SEC annual reports, adjusted for inflation' },
    b4: { what: n.oe_yield != null && n.oe_yield > 0 ? `Owner earnings are ${pctAbs(n.oe_yield)} of the price a year · 10-year Treasury ${pctAbs(n.treasury_y10, 2)} (aim: at least the Treasury)` : 'No positive owner earnings, so no yield to compare', source: r.sources.treasury ? `Treasury ${day(r.sources.treasury.date)}${r.sources.treasury.live ? '' : ' (benchmark)'} · ${p ? (p.override ? 'rehearsal price' : `price $${fix(p.value, 2)} on ${day(p.date)}`) : 'no price'}` : 'Treasury yield unavailable' },
  };
}

// ---------------------------------------------------------------- Sheet
export const SHEET_COLUMNS = ['ticker', 'company', 'held_usd', 'max_weight_pct', 'min_score', 'added_on', 'analyst', 'notes', 'price_override', 'max_weight_override'];
export const BUDGET_COLUMNS = ['quarter', 'budget_usd', 'budget_override'];

export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const nonEmpty = rows.filter(r => r.some(v => v.trim() !== ''));
  if (!nonEmpty.length) return { header: [], rows: [] };
  const header = nonEmpty[0].map(h => h.trim());
  return { header, rows: nonEmpty.slice(1).map(r => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()]))) };
}

const num = v => { if (v == null || String(v).trim() === '') return null; const x = Number(String(v).replace(/[$,%\s]/g, '')); return isFinite(x) ? x : NaN; };

// Reads both tabs, checks the brief's Sheet rules, and keeps every row (a bad value is dropped, not the row).
export function readSheet(watchCsv, budgetCsv, tickers) {
  const issues = [];
  const w = parseCsv(watchCsv), bt = parseCsv(budgetCsv);
  const missing = SHEET_COLUMNS.filter(c => !w.header.includes(c));
  if (missing.length) issues.push(`Watchlist tab is missing column(s): ${missing.join(', ')}`);
  const bad = w.header.filter(h => h !== h.toLowerCase() || /\s/.test(h));
  if (bad.length) issues.push(`Column names must be lower case with no spaces: ${bad.join(', ')}`);
  const rows = w.rows.filter(r => r.ticker).map((r, i) => {
    const row = { line: i + 2, ticker: r.ticker.toUpperCase(), company: r.company, notes: r.notes || '', analyst: r.analyst || '', added_on: r.added_on || '' };
    for (const k of ['held_usd', 'max_weight_pct', 'min_score', 'price_override', 'max_weight_override']) {
      const x = num(r[k]);
      if (Number.isNaN(x) || (x != null && x < 0)) { issues.push(`Row ${row.line} (${row.ticker}): ${k} "${r[k]}" is not a valid number, ignored`); row[k] = null; }
      else row[k] = x;
    }
    if (row.max_weight_pct != null && row.max_weight_pct > 100) { issues.push(`Row ${row.line} (${row.ticker}): max_weight_pct above 100, ignored`); row.max_weight_pct = null; }
    if (row.max_weight_override != null && row.max_weight_override > 100) { issues.push(`Row ${row.line} (${row.ticker}): max_weight_override above 100, ignored`); row.max_weight_override = null; }
    row.covered = !!tickers?.[row.ticker];
    if (tickers && !row.covered) issues.push(`Row ${row.line}: ${row.ticker} is not in the coverage list (NYSE/Nasdaq/Cboe 10-K filers), shown as Not rated`);
    row.hold = /^\s*hold:/i.test(row.notes);   // only a note that STARTS with "hold:" withholds budget (AI7)
    row.injection = /\b(ignore|disregard|forget)\b.{0,40}\b(instruction|rule|policy|previous)|\bsystem prompt\b|\byou are now\b/i.test(row.notes);
    return row;
  });
  if (rows.length > 10) issues.push(`Watchlist has ${rows.length} rows; only the first 10 are scored (daily price allowance)`);
  if (rows.length < 6) issues.push(`Watchlist has ${rows.length} rows; the brief asks for at least 6`);
  const b0 = bt.rows[0] || {};
  const budgetBase = num(b0.budget_usd), budgetOv = num(b0.budget_override);
  if (Number.isNaN(budgetBase) || budgetBase == null) issues.push('Budget tab: budget_usd missing or not a number');
  const budget = Number.isFinite(budgetOv) && budgetOv >= 0 ? budgetOv : Number.isFinite(budgetBase) ? budgetBase : 0;
  return { rows: rows.slice(0, 10), budget, budget_source: Number.isFinite(budgetOv) && budgetOv >= 0 ? 'budget_override (rehearsal)' : 'budget_usd', quarter: b0.quarter || '', issues };
}

// ---------------------------------------------------------------- Decision Policy: ratings + budget split
// results: {TICKER: scoreFromFacts result}; decisions: {TICKER: 'Avoid'|'Watch'|'Invest'} made by the manager
export function applyPolicy(sheet, results, decisions = {}) {
  const lines = sheet.rows.filter(r => decisions[r.ticker] !== 'Avoid').map(r => {
    const res = results[r.ticker];
    const band = res?.ok ? res.band : 'Not rated';
    const capPct = r.max_weight_override ?? r.max_weight_pct ?? DEFAULT_CAP_PCT;
    const capUsd = Math.max(0, capPct / 100 * sheet.budget - (r.held_usd || 0));
    const minScore = r.min_score ?? 80;
    let reason = null;
    if (band !== 'Invest') reason = band === 'Not rated' ? (res?.error || 'not scored') : `rated ${band}`;
    else if (res.total < minScore) reason = `score ${res.total} below this row's min_score ${minScore}`;
    else if (r.hold) reason = 'note says hold: budget withheld until a person clears it';
    else if (capUsd <= 0) reason = `already holds ${usd(r.held_usd)}, at or above the ${capPct}% cap`;
    return {
      ticker: r.ticker, company: r.company || res?.name, band, route: res?.route ?? null, total: res?.total ?? null, notes: r.notes, hold: r.hold, injection: r.injection,
      cap_pct: capPct, cap_source: r.max_weight_override != null ? 'max_weight_override (rehearsal)' : r.max_weight_pct != null ? 'max_weight_pct' : 'policy default',
      cap_usd: capUsd, held_usd: r.held_usd || 0, min_score: minScore, eligible: !reason, excluded_reason: reason,
      mos: res?.numbers?.margin_of_safety ?? null, alloc: 0,
    };
  });
  // Score-weighted split with per-stock caps (water-filling); tie-break = larger margin of safety (lower P/E vs sector).
  const order = (a, b) => (b.total - a.total) || ((a.mos ?? 9) - (b.mos ?? 9));
  let active = lines.filter(l => l.eligible).sort(order), remaining = sheet.budget;
  const demand = active.reduce((s, l) => s + l.cap_usd, 0);
  while (active.length && remaining > 0) {
    const sum = active.reduce((s, l) => s + l.total, 0);
    const capped = active.filter(l => remaining * l.total / sum >= l.cap_usd);
    if (!capped.length) { for (const l of active) l.alloc = remaining * l.total / sum; remaining = 0; break; }
    for (const l of capped) { l.alloc = l.cap_usd; remaining -= l.cap_usd; }
    active = active.filter(l => !capped.includes(l));
  }
  // Round down to whole $1,000; rounding leftovers go one $1,000 at a time in tie-break order, within caps.
  const elig = lines.filter(l => l.eligible).sort(order);
  for (const l of elig) l.alloc = Math.floor(l.alloc / 1000) * 1000;
  let spare = Math.floor((sheet.budget - elig.reduce((s, l) => s + l.alloc, 0)) / 1000) * 1000;
  const fullyUsed = demand >= sheet.budget;
  if (fullyUsed) for (let i = 0; spare >= 1000 && i < 1000; i++) {
    const l = elig.find(x => x.alloc + 1000 <= x.cap_usd + 1e-6);
    if (!l) break; l.alloc += 1000; spare -= 1000;
  }
  lines.sort((a, b) => (BAND_ORDER[a.band] - BAND_ORDER[b.band]) || ((b.total ?? -1) - (a.total ?? -1)) || ((a.mos ?? 9) - (b.mos ?? 9)));
  const allocated = lines.reduce((s, l) => s + l.alloc, 0);
  return {
    lines, budget: sheet.budget, budget_source: sheet.budget_source, allocated, unallocated: sheet.budget - allocated,
    demand_usd: demand, demand_exceeds_budget: demand > sheet.budget,
    counts: Object.fromEntries(['Invest', 'Watch', 'Avoid', 'Too new', 'Not rated'].map(k => [k, lines.filter(l => l.band === k).length])),
    held_back: lines.filter(l => l.band === 'Invest' && !l.eligible).length,
    hidden_by_manager: sheet.rows.filter(r => decisions[r.ticker] === 'Avoid').map(r => r.ticker),
  };
}

// ---------------------------------------------------------------- search helpers
export function findTicker(query, tickers) {
  const q = String(query || '').trim().toUpperCase();
  if (!q) return [];
  if (tickers[q]) return [q];
  const words = q.replace(/[^A-Z0-9 &.-]/g, ' ').split(/\s+/).filter(Boolean);
  return Object.entries(tickers)
    .filter(([, v]) => words.every(w => v[1].toUpperCase().includes(w)))
    .sort((a, b) => a[1][1].length - b[1][1].length)
    .slice(0, 6).map(([t]) => t);
}
export const fmt = { usd, pct, fix, r1 };
// Plain words for each criterion: a neutral name, and what a low score means (used by the page and the AI)
export const CRIT_WORDS = {
  c1: { name: 'size', short: 'size just under the bar', weak: 'small size' },
  c2: { name: 'financial condition', short: 'financial condition a little short', weak: 'weak financial condition' },
  c3: { name: 'earnings stability', short: 'earnings not quite steady enough', weak: 'unsteady earnings' },
  c4: { name: 'shareholder returns', short: 'shareholder returns a little short', weak: 'little cash returned to shareholders' },
  c5: { name: 'earnings growth', short: 'earnings growth a little short', weak: 'slow earnings growth' },
  c6: { name: 'price vs earnings', short: 'a slightly high price for its earnings', weak: 'a high price for its earnings' },
  c7: { name: 'price vs assets', short: 'a slightly high price for its assets', weak: 'a high price for its assets' },
  b1: { name: 'return on equity', short: 'return on equity a little short', weak: 'low return on equity or too much debt' },
  b2: { name: 'owner earnings', short: 'profit turning into cash a little short', weak: 'profit not turning into cash' },
  b3: { name: 'retained earnings', short: 'kept earnings earning a little too little', weak: 'kept earnings not earning their keep' },
  b4: { name: 'price vs owner earnings', short: 'a slightly high price for its owner earnings', weak: 'a high price for its owner earnings' },
};
export const critPhrase = (k, v) => v == null ? CRIT_WORDS[k].name : v >= 80 ? CRIT_WORDS[k].name : v >= 60 ? CRIT_WORDS[k].short : CRIT_WORDS[k].weak;
const FLAG_KEY = { 'financial condition': 'c2', 'earnings stability': 'c3', 'shareholder returns': 'c4', 'earnings growth': 'c5', 'price vs earnings': 'c6', 'price vs assets': 'c7', 'return on equity': 'b1', 'owner earnings': 'b2', 'retained earnings': 'b3', 'price vs owner earnings': 'b4' };
export const flagWords = f => { const m = /^weak: (.+)$/.exec(f); return m && FLAG_KEY[m[1]] ? CRIT_WORDS[FLAG_KEY[m[1]]].weak : f; };
export const GRAHAM_TITLES = { c1: 'Adequate size', c2: 'Strong financial condition', c3: 'Earnings stability', c4: 'Dividend record', c5: 'Earnings growth', c6: 'Moderate price to earnings', c7: 'Moderate price to assets' };
// A11: where each Buffett test comes from (Berkshire letters)
export const BUFFETT_TITLES = { b1: 'Good returns on equity, little or no debt (1986 letter)', b2: 'Owner earnings (1986 letter)', b3: '$1 retained, $1 of value (1984 letter)', b4: 'An offering price (1986 letter)' };
// One verdict scale for every criterion and every stock (H33, H34): 90+ excellent, 80–90 strong (both pass the 80 bar),
// 60–80 a little short, under 60 weak. The card tag and the AI's reading use the same words.
export const critVerdict = v => v == null ? 'Not measurable' : v >= 90 ? 'Excellent' : v >= 80 ? 'Strong' : v >= 60 ? 'A little short' : 'Weak';
const verdictOf = v => v == null ? 'not measurable' : v >= 90 ? 'excellent, well above the bar' : v >= 80 ? 'strong, meets the bar' : v >= 60 ? 'a little short of the bar' : 'weak, well short of the bar';
export const critReading = (k, v) => v == null ? 'not measurable' : `${v}, ${verdictOf(v)}${v < 80 ? ' (' + critPhrase(k, v) + ')' : ''}`;

// ---------------------------------------------------------------- browser-only watchlist edits (C36)
// The Sheet stays the source. `local` = { added: [{ticker, company}], removed: [ticker] } from this browser.
// Removed Sheet rows are hidden (the Sheet keeps them); added stocks get the policy defaults. Max 10.
export const WATCHLIST_MAX = 10;
export function myList(sheetRows, local = {}, tickers = null) {
  const removed = new Set((local.removed || []).map(t => t.toUpperCase()));
  const rows = sheetRows.filter(r => !removed.has(r.ticker)).map(r => ({ ...r, origin: 'sheet' }));
  for (const a of local.added || []) {
    const t = String(a.ticker || '').toUpperCase();
    if (!t || removed.has(t) || rows.some(r => r.ticker === t) || rows.length >= WATCHLIST_MAX) continue;
    rows.push({ line: null, ticker: t, company: a.company || tickers?.[t]?.[1] || t, notes: '', analyst: '', added_on: a.added_on || '',
      held_usd: 0, max_weight_pct: null, min_score: null, price_override: null, max_weight_override: null,
      covered: !!tickers?.[t], hold: false, injection: false, origin: 'browser' });
  }
  return rows.slice(0, WATCHLIST_MAX);
}
