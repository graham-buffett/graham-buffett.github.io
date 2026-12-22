// Shared per-company extraction (used by the batch pipeline AND the live Worker) — builds the annual company-year panel from SEC XBRL companyfacts.zip
// and attach company metadata (SIC, tickers, exchange) from submissions.zip.
//
// Usage: node pipeline/01_extract_sec.mjs [--ciks 320193,21344] [--out data/derived]
//
// Cleaning rules (documented in the technical appendix):
//  R1  Only annual-report forms: 10-K, 10-K/A, 10-KT, 10-KT/A.
//  R2  Flows (income/cash-flow items) must cover 350–380 days (52/53-week years ok).
//      Stocks (balance-sheet items) are instants at the fiscal year-end date.
//  R3  Fiscal-year end dates = end dates of annual revenue or net-income facts.
//  R4  Fiscal-year label = calendar year of the year-end if it ends Jun–Dec, else year − 1
//      (Compustat convention; e.g. Walmart's year ending 31 Jan 2025 = FY2024).
//  R5  De-duplication: the same fact repeats in later filings as a comparative; keep the
//      value FIRST filed ("as first reported") so back-tests see only what was known then.
//  R6  Tag fallbacks per field, tried in order per year (tags changed over time, e.g.
//      ASC 606 in 2018). Revenue takes the MAX of the total-revenue tags, since some
//      filers report both a total and a component.
//  R7  Money in USD, EPS in USD/shares, counts in shares; other units ignored.
export const FORMS = new Set(['10-K', '10-K/A', '10-KT', '10-KT/A']);

// field: [kind, unit, mode, tags]   kind: flow|stock   mode: first|max|sum
export const FIELDS = {
  revenue:        ['flow', 'USD', 'max', ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueGoodsNet', 'SalesRevenueServicesNet']],
  net_income:     ['flow', 'USD', 'first', ['NetIncomeLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic', 'ProfitLoss']],
  eps_diluted:    ['flow', 'USD/shares', 'first', ['EarningsPerShareDiluted', 'EarningsPerShareBasicAndDiluted', 'EarningsPerShareBasic']],
  shares_diluted: ['flow', 'shares', 'first', ['WeightedAverageNumberOfDilutedSharesOutstanding', 'WeightedAverageNumberOfShareOutstandingBasicAndDiluted', 'WeightedAverageNumberOfSharesOutstandingBasic']],
  operating_income: ['flow', 'USD', 'first', ['OperatingIncomeLoss']],
  pretax_income:  ['flow', 'USD', 'first', ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic']],
  income_tax:     ['flow', 'USD', 'first', ['IncomeTaxExpenseBenefit']],
  cfo:            ['flow', 'USD', 'first', ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations']],
  dividends_paid: ['flow', 'USD', 'max', ['PaymentsOfDividendsCommonStock', 'PaymentsOfDividends']],
  dps_declared:   ['flow', 'USD/shares', 'first', ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid']],
  buybacks:       ['flow', 'USD', 'first', ['PaymentsForRepurchaseOfCommonStock']],
  capex:          ['flow', 'USD', 'first', ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets', 'PaymentsForCapitalImprovements', 'PaymentsToAcquireOtherPropertyPlantAndEquipment']],   // Buffett owner earnings (A11)
  rnd:            ['flow', 'USD', 'first', ['ResearchAndDevelopmentExpense', 'ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost']],
  sga:            ['flow', 'USD', 'first', ['SellingGeneralAndAdministrativeExpense']],
  ga:             ['flow', 'USD', 'first', ['GeneralAndAdministrativeExpense']],
  selling_mkt:    ['flow', 'USD', 'first', ['SellingAndMarketingExpense', 'SellingExpense', 'MarketingAndAdvertisingExpense']],
  goodwill_impairment: ['flow', 'USD', 'first', ['GoodwillImpairmentLoss']],
  intangible_impairment: ['flow', 'USD', 'first', ['ImpairmentOfIntangibleAssetsExcludingGoodwill', 'ImpairmentOfIntangibleAssetsFinitelived', 'ImpairmentOfIntangibleAssetsIndefinitelivedExcludingGoodwill']],
  asset_impairment: ['flow', 'USD', 'first', ['AssetImpairmentCharges', 'ImpairmentOfLongLivedAssetsHeldForUse']],
  restructuring:  ['flow', 'USD', 'first', ['RestructuringCharges', 'RestructuringCostsAndAssetImpairmentCharges']],
  discontinued_ops: ['flow', 'USD', 'first', ['IncomeLossFromDiscontinuedOperationsNetOfTax', 'IncomeLossFromDiscontinuedOperationsNetOfTaxAttributableToReportingEntity']],
  gain_disposals: ['flow', 'USD', 'first', ['GainLossOnSaleOfBusiness', 'DisposalGroupNotDiscontinuedOperationGainLossOnDisposal', 'GainLossOnDispositionOfAssets']],
  assets_current: ['stock', 'USD', 'first', ['AssetsCurrent']],
  liabilities_current: ['stock', 'USD', 'first', ['LiabilitiesCurrent']],
  assets:         ['stock', 'USD', 'first', ['Assets']],
  liabilities:    ['stock', 'USD', 'first', ['Liabilities']],
  equity:         ['stock', 'USD', 'first', ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest']],
  deferred_rev_current: ['stock', 'USD', 'first', ['ContractWithCustomerLiabilityCurrent', 'DeferredRevenueCurrent']],
  lt_debt_noncurrent: ['stock', 'USD', 'first', ['LongTermDebtNoncurrent', 'LongTermDebtAndCapitalLeaseObligations', 'LongTermDebtAndFinanceLeaseObligationsNoncurrent']],
  lt_debt_total:  ['stock', 'USD', 'first', ['LongTermDebt', 'LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities']],
  lt_debt_current: ['stock', 'USD', 'first', ['LongTermDebtCurrent', 'LongTermDebtAndCapitalLeaseObligationsCurrent']],
  shares_outstanding: ['stock', 'shares', 'first', ['CommonStockSharesOutstanding']],
};
export const FIELD_NAMES = Object.keys(FIELDS);
export const DAY = 86400000;

export function fyLabel(end) {
  const y = +end.slice(0, 4), m = +end.slice(5, 7);
  return m >= 6 ? y : y - 1;
}

// Return Map(endDate -> {val, filed, form}) of first-filed annual facts for one tag/unit.
export function annualFacts(tagObj, unit, kind) {
  const arr = tagObj?.units?.[unit];
  if (!arr) return null;
  const m = new Map();
  for (const f of arr) {
    if (!FORMS.has(f.form)) continue;
    if (kind === 'flow') {
      if (!f.start) continue;
      const d = (Date.parse(f.end) - Date.parse(f.start)) / DAY;
      if (d < 350 || d > 380) continue;
    } else if (f.start) continue;
    const prev = m.get(f.end);
    if (!prev || f.filed < prev.filed) m.set(f.end, { val: f.val, filed: f.filed, form: f.form });
  }
  return m;
}

// R8  Stock splits: "as first reported" per-share figures are on the share basis of the
//     time. A split shows up when a later 10-K restates the same period's diluted share
//     count by a clean ratio (e.g. Apple FY2013: 931.7m -> 6,521.6m = x7). Each such
//     restatement gives an event (ratio, after date, by date). A value first filed on date F
//     is multiplied (shares) / divided (EPS, DPS) by every event that happened after F,
//     putting the whole history on today's share basis.
const SHARE_TAGS = FIELDS.shares_diluted[3];
export function niceRatio(r) {   // returns the exact split ratio (e.g. 20, 1.5, 0.1) or 0
  const x = r >= 1 ? r : 1 / r;
  if (x < 1.2) return 0;
  for (let q = 1; q <= 4; q++) {
    const p = Math.round(x * q);
    if (p <= 100 * q && Math.abs(x - p / q) / x < 0.02) return r >= 1 ? p / q : q / p;
  }
  return 0;
}
export function splitEvents(g) {
  const byEnd = new Map();
  for (const t of SHARE_TAGS) {
    for (const f of g[t]?.units?.shares || []) {
      if (!FORMS.has(f.form) || !f.start || !(f.val > 0)) continue;
      const d = (Date.parse(f.end) - Date.parse(f.start)) / DAY;
      if (d < 350 || d > 380) continue;
      const k = t + '|' + f.end;
      if (!byEnd.has(k)) byEnd.set(k, []);
      byEnd.get(k).push(f);
    }
  }
  const events = [];
  for (const list of byEnd.values()) {
    list.sort((a, b) => a.filed.localeCompare(b.filed));
    for (let k = 1; k < list.length; k++) {
      const r = niceRatio(list[k].val / list[k - 1].val);
      if (!r) continue;
      // merge with an existing event of the same ratio whose window overlaps
      const after = list[k - 1].filed, by = list[k].filed;
      const ev = events.find(e => Math.abs(e.r - r) / r < 0.02 && after < e.by && by > e.after);
      if (ev) { ev.after = after > ev.after ? after : ev.after; ev.by = by < ev.by ? by : ev.by; }
      else events.push({ r, after, by });
    }
  }
  return events;
}
export function splitFactor(events, filed) {
  let f = 1;
  for (const e of events) {
    // event lies in (after, by]; it postdates a value filed on `filed` if after >= filed,
    // and for an ambiguous window use its midpoint.
    const mid = new Date((Date.parse(e.after) + Date.parse(e.by)) / 2).toISOString().slice(0, 10);
    if (e.after >= filed || (filed > e.after && filed < e.by && filed < mid)) f *= e.r;
  }
  return f;
}

// R9  dividend_any: a dividend counts as paid in a fiscal year if ANY positive dividend
//     fact (paid or declared, any form, any duration) ends inside that fiscal year. Catches
//     firms that tagged only a quarterly figure (e.g. Apple's first dividend, FY2012).
export function dividendEnds(g) {
  const out = [];
  for (const t of Object.keys(g)) {
    if (!/Dividend/.test(t) || !/^(PaymentsOfDividends|CommonStockDividendsPerShare|DividendsCommonStock)/.test(t)) continue;
    for (const u in g[t].units) for (const f of g[t].units[u]) if (f.val > 0) out.push(f.end);
  }
  return out;
}


// ---------------------------------------------------------------------------
// One company: annual rows (R1–R9) + the latest quarterly position (R10).
// j = parsed companyfacts JSON. tagUsage (optional) collects tag statistics.
// Returns { rows: [...], latest, name, status }.
// ---------------------------------------------------------------------------
export function extractCompany(j, cik, tagUsage = null) {
  const g = j.facts?.['us-gaap'];
  if (!g) return { rows: [], latest: null, name: j.entityName, status: 'no us-gaap facts (e.g. IFRS / 20-F filer)' };
  const perField = {};
  for (const fn of FIELD_NAMES) {
    const [kind, unit, , tags] = FIELDS[fn];
    perField[fn] = tags.map(t => [t, annualFacts(g[t], unit, kind)]).filter(([, m]) => m && m.size);
  }
  const ends = new Set();
  for (const [, m] of [...perField.revenue, ...perField.net_income]) for (const k of m.keys()) ends.add(k);
  if (!ends.size) return { rows: [], latest: null, name: j.entityName, status: Object.values(g).some(o => o.units?.USD) ? 'no annual 10-K data' : 'non-USD only' };

  const byFy = new Map();
  for (const end of [...ends].sort()) byFy.set(fyLabel(end), end);
  const events = splitEvents(g);
  const divEnds = dividendEnds(g);
  const filedOf = {};
  const rows = [];
  for (const [fy, end] of [...byFy].sort((a, b) => a[0] - b[0])) {
    const row = { cik, fy, fye: end };
    let firstFiled = null;
    for (const fn of FIELD_NAMES) {
      const mode = FIELDS[fn][2];
      let val = null, tag = null;
      for (const [t, m] of perField[fn]) {
        const f = m.get(end);
        if (!f) continue;
        if (mode === 'first') { val = f.val; tag = t; filedOf[fn] = f.filed; if (!firstFiled || f.filed < firstFiled) firstFiled = f.filed; break; }
        if (val === null || f.val > val) { val = f.val; tag = t; }
        if (!firstFiled || f.filed < firstFiled) firstFiled = f.filed;
      }
      row[fn] = val;
      if (tag && tagUsage) { (tagUsage[fn] ??= {}); tagUsage[fn][tag] = (tagUsage[fn][tag] || 0) + 1; }
    }
    row.first_filed = firstFiled;
    const sf = k => (row[k] != null && filedOf[k]) ? splitFactor(events, filedOf[k]) : 1;
    const fEps = sf('eps_diluted'), fSh = sf('shares_diluted'), fDps = sf('dps_declared'), fSo = sf('shares_outstanding');
    row.eps_diluted_adj = row.eps_diluted != null ? +(row.eps_diluted / fEps).toPrecision(6) : null;
    row.shares_diluted_adj = row.shares_diluted != null ? Math.round(row.shares_diluted * fSh) : null;
    row.dps_declared_adj = row.dps_declared != null ? +(row.dps_declared / fDps).toPrecision(6) : null;
    row.shares_outstanding_adj = row.shares_outstanding != null ? Math.round(row.shares_outstanding * fSo) : null;
    row.split_factor = +fSh.toPrecision(6);
    const lo = new Date(Date.parse(end) - 365 * DAY).toISOString().slice(0, 10);
    row.dividend_any = (row.dividends_paid > 0 || row.dps_declared > 0 || divEnds.some(d => d > lo && d <= end)) ? 1 : 0;
    rows.push(row);
  }
  return { rows, latest: latestQuarter(j, rows), name: j.entityName, status: 'ok', splits: events.length };
}

// R10 Latest quarterly position (used by the live score):
//  - balance sheet: every stock field at the most recent balance-sheet date in any 10-K or 10-Q;
//  - share count now: dei EntityCommonStockSharesOutstanding at its latest cover date (summed over
//    share classes filed in the same report), else the latest quarterly diluted share count;
//  - 3-year earnings rolled forward to the latest quarter: the year-to-date net income since the last
//    fiscal year-end (ytd_cur) and the same months three years earlier (ytd_old). The trailing
//    3-year total = last 3 fiscal years + ytd_cur − ytd_old.
const QFORMS = new Set(['10-K', '10-K/A', '10-KT', '10-KT/A', '10-Q', '10-Q/A']);
export function latestQuarter(j, rows) {
  const g = j.facts['us-gaap'];
  const inst = (tag, unit = 'USD') => (g[tag]?.units?.[unit] || []).filter(f => QFORMS.has(f.form) && !f.start);
  // latest balance-sheet date
  let bsDate = null;
  for (const f of inst('Assets')) if (!bsDate || f.end > bsDate) bsDate = f.end;
  const out = { bs_date: bsDate };
  if (bsDate) {
    for (const fn of FIELD_NAMES) {
      const [kind, unit, , tags] = FIELDS[fn];
      if (kind !== 'stock') continue;
      out[fn] = null;
      for (const t of tags) {
        const fs = inst(t, unit).filter(f => f.end === bsDate).sort((a, b) => a.filed.localeCompare(b.filed));
        if (fs.length) { out[fn] = fs[0].val; break; }
      }
    }
  }
  // share count now
  const dei = j.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares || [];
  if (dei.length) {
    const lastEnd = dei.reduce((m, f) => f.end > m ? f.end : m, '');
    const same = dei.filter(f => f.end === lastEnd);
    const accn = same.sort((a, b) => b.filed.localeCompare(a.filed))[0].accn;
    out.shares_now = same.filter(f => f.accn === accn).reduce((s, f) => s + f.val, 0);
    out.shares_date = lastEnd; out.shares_src = 'dei:EntityCommonStockSharesOutstanding';
  } else {
    const q = (g.WeightedAverageNumberOfDilutedSharesOutstanding?.units?.shares || []).filter(f => QFORMS.has(f.form)).sort((a, b) => b.end.localeCompare(a.end))[0];
    if (q) { out.shares_now = q.val; out.shares_date = q.end; out.shares_src = 'latest diluted weighted shares'; }
  }
  // year-to-date earnings since the last fiscal year-end
  const last = rows.at(-1);
  const ni = [...(g.NetIncomeLoss?.units?.USD || []), ...(!g.NetIncomeLoss ? (g.ProfitLoss?.units?.USD || []) : [])].filter(f => QFORMS.has(f.form) && f.start);
  const near = (a, b, days = 7) => Math.abs(Date.parse(a) - Date.parse(b)) <= days * DAY;
  const dayAfter = d => new Date(Date.parse(d) + DAY).toISOString().slice(0, 10);
  const cur = ni.filter(f => near(f.start, dayAfter(last.fye)) && f.end > last.fye).sort((a, b) => b.end.localeCompare(a.end))[0];
  out.annual_fye = last.fye; out.annual_fy = last.fy;
  if (cur) {
    const back3 = d => { const x = new Date(d); x.setUTCFullYear(x.getUTCFullYear() - 3); return x.toISOString().slice(0, 10); };
    const old = ni.filter(f => near(f.start, back3(f.start === undefined ? cur.start : cur.start)) && near(f.end, back3(cur.end))).sort((a, b) => a.filed.localeCompare(b.filed))[0];
    out.q_end = cur.end; out.ytd_cur = cur.val; out.ytd_days = Math.round((Date.parse(cur.end) - Date.parse(cur.start)) / DAY);
    out.ytd_old = old ? old.val : null;
  }
  return out;
}
