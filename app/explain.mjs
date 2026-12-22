// Criterion detail pop-up: how each of the eleven scores (7 Graham, 4 Buffett) was worked out. Every step is a plain-English
// sentence first (t), with the sum that backs it underneath (m), using this stock's own numbers.
// Pure functions (no fetch, no DOM), testable in Node.
// It recomputes every score from the recorded inputs (r.derive, filled in by pipeline/lib/score.mjs)
// with its own copy of the formulas; test/explain_test.mjs checks that it matches the real score.
import { CRITERIA, GRAHAM_TITLES, BUFFETT_TITLES, critVerdict } from './engine.mjs';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const sc = v => v == null || !isFinite(v) ? 'n/a' : (Math.round(v * 10) / 10).toFixed(1);
const big = x => x == null || !isFinite(x) ? 'n/a' : `${x < 0 ? '−' : ''}$${Math.abs(x) >= 1e9 ? (Math.abs(x) / 1e9).toFixed(1) + 'bn' : Math.abs(x) >= 1e6 ? (Math.abs(x) / 1e6).toFixed(0) + 'm' : Math.round(Math.abs(x)).toLocaleString('en-US')}`;
const cents = x => x == null || !isFinite(x) ? 'n/a' : `${x < 0 ? '−' : ''}$${Math.abs(x).toFixed(2)}`;
const tx = x => x == null || !isFinite(x) ? 'n/a' : `${x.toFixed(2)}×`;
const pc = (x, d = 1) => x == null || !isFinite(x) ? 'n/a' : `${(x * 100).toFixed(d)}%`;
const signPc = (x, d = 1) => x == null || !isFinite(x) ? 'n/a' : `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)}%`;
const n3 = x => x.toFixed(3);
const yy = y => `’${String(y).slice(-2)}`;
const count = n => n.toLocaleString('en-US');

// Same curve as scoreHigher in pipeline/lib/score.mjs (higher is better). who = the comparison group in the wording.
function higher(x, med, bar, top, raw = n3, who = 'its sector') {
  if (x >= bar) {
    if (!(top > bar)) return { v: 80, t: 'That clears the pass bar, so it scores 80.' };
    if (x >= top) return { v: 100, t: `That is in the top 10% of ${who}, so it gets the full 100.` };
    const v = 80 + 20 * (x - bar) / (top - bar);
    return { v, t: `That clears the pass bar, so it starts at 80, and earns more the closer it gets to the top 10% of ${who} (worth 100).`, m: `80 + 20 × (${raw(x)} − ${raw(bar)}) ÷ (${raw(top)} − ${raw(bar)}) = ${sc(v)}` };
  }
  if (bar > med && x >= med) {
    const v = 50 + 30 * (x - med) / (bar - med);
    return { v, t: `That beats the typical figure for ${who} but falls short of the pass bar, so it lands between 50 and 80.`, m: `50 + 30 × (${raw(x)} − ${raw(med)}) ÷ (${raw(bar)} − ${raw(med)}) = ${sc(v)}` };
  }
  const v = med > 0 ? clamp(50 * x / med, 0, 50) : 0;
  return { v, t: `That is below the typical figure for ${who}, so it scores under 50, in proportion to how far below.`, m: `50 × ${raw(x)} ÷ ${raw(med)} = ${sc(v)}` };
}

// Same curve as scoreMultiple in pipeline/lib/score.mjs (lower is better). evenTo0 = criterion 7.
function multiple(r, evenTo0) {
  const R = n3(r), pass = 'That is ¾ of the sector’s price or less, which passes Graham’s test: it starts at 80, and the cheaper, the higher.';
  if (evenTo0 && r > 0 && r <= 0.75) { const v = 80 + 20 * (0.75 - r) / 0.75; return { v, t: pass, m: `80 + 20 × (0.75 − ${R}) ÷ 0.75 = ${sc(v)}` }; }
  if (r <= 0.5) return { v: 100, t: 'That is half the sector’s price or less, as cheap as the scale goes, so 100.' };
  if (r <= 0.75) { const v = 80 + 20 * (0.75 - r) / 0.25; return { v, t: pass, m: `80 + 20 × (0.75 − ${R}) ÷ 0.25 = ${sc(v)}` }; }
  if (r <= 1) { const v = 50 + 30 * (1 - r) / 0.25; return { v, t: 'That is a little cheaper than the sector, but not by the quarter Graham wanted, so it scores between 50 and 80.', m: `50 + 30 × (1 − ${R}) ÷ 0.25 = ${sc(v)}` }; }
  const v = 50 / r;
  return { v, t: 'That is dearer than the sector, so it scores under 50: the dearer, the lower.', m: `50 ÷ ${R} = ${sc(v)}` };
}

const C4_WORD = { div: 'Dividend', bb: 'Buyback', ret: 'Reinvested', 0: 'None' };

export function criterionDetail(r, k) {
  const d = r.derive?.[k];
  const name = Object.fromEntries(CRITERIA)[k], score = r.scores?.[k];
  const out = { k, name, graham: GRAHAM_TITLES[k] || null, buffett: BUFFETT_TITLES[k] || null, score, verdict: critVerdict(score), source: r.working?.[k]?.source || '', numbers: [], years: null, steps: [], calc: null, available: !!d };
  if (!d) { out.what = 'Step-by-step working is shown when the stock is scored live from its filings.'; return out; }
  const step = (t, m) => out.steps.push(m ? { t, m } : { t }), num = (label, value, note) => out.numbers.push({ label, value, note });
  const fy = r.sources?.sec?.latest_annual_fy;

  if (k === 'c1') {
    out.what = `Graham wanted big companies, because they ride out bad years better. His bar was $100m of yearly sales in 1971, which is ${big(d.T)} in today’s money.`;
    num(`Yearly sales${fy ? ` (FY${fy})` : ''}`, big(d.S));
    num('Pass bar', big(d.T), 'Graham’s $100m, adjusted for inflation');
    num('Largest US company', big(d.smax), 'this size scores 100');
    if (!(d.S > 0)) { out.calc = 0; step('No sales were reported, so it scores 0.'); }
    else if (d.S >= d.T) {
      const share = Math.log(d.S / d.T) / Math.log(d.smax / d.T); out.calc = 80 + 20 * share;
      step(`Sales are ${(d.S / d.T).toFixed(1)} times the bar, so it passes and starts at 80.`);
      step(`The last 20 points go by how close it is to the largest US company. Every doubling of sales counts the same, and it is ${pc(share)} of the way there.`, `80 + 20 × ${n3(share)} = ${sc(out.calc)}`);
    } else {
      const share = clamp(Math.log(d.S / 1e6) / Math.log(d.T / 1e6), 0, 1); out.calc = 80 * share;
      step(`Sales are below the bar, so it scores under 80. Counting every doubling of sales the same, it is ${pc(share)} of the way from $1m to the bar.`, `80 × ${n3(share)} = ${sc(out.calc)}`);
    }
  }

  if (k === 'c2' && d.method === 'cr') {
    out.what = 'Graham wanted companies that can easily pay what they owe. Two checks, each out of 100, then averaged: can it pay this year’s bills, and could it pay off its long-term debt?';
    const lc = d.lc - (d.dr || 0);
    num('Short-term assets', big(d.ac), 'cash, stock and money owed to it within a year');
    num('Bills due within a year', big(lc), d.dr ? `customer prepayments of ${big(d.dr)} left out` : undefined);
    num('Sector: typical · pass bar · top 10%', `${tx(d.med)} · ${tx(d.bar)} · ${tx(d.top)}`, 'short-term assets ÷ bills');
    num('Long-term debt', big(d.ltd), d.ltd_missing ? 'none reported' : undefined);
    num('Left over after paying bills', big(d.nca), 'short-term assets − bills');
    const p1 = higher(d.x, d.med, d.bar, d.top);
    step(`Bills: ${d.x >= 99 ? 'its short-term assets are far bigger than its bills.' : `it has $${d.x.toFixed(2)} of short-term assets for every $1 of bills due this year.`} ${p1.t}`, p1.m);
    let p2;
    if (d.ltd === 0) p2 = d.nca > 0 ? { v: 100, t: 'Debt: it has no long-term debt, so full marks (100).' } : { v: 60, t: 'Debt: it has no long-term debt, but its bills are bigger than its short-term assets, so 60.' };
    else if (d.nca <= 0) p2 = { v: 0, t: 'Debt: it has long-term debt but nothing left over after paying its bills, so 0.' };
    else {
      const q = d.ltd / d.nca;
      p2 = q <= 1 ? { v: 80 + 20 * (1 - q), t: `Debt: what is left after paying its bills would pay off all its long-term debt (using ${pc(q, 0)} of it), so it passes. The less debt, the higher.`, m: `80 + 20 × (1 − ${n3(q)}) = ${sc(80 + 20 * (1 - q))}` }
                  : { v: 80 / q, t: `Debt: its long-term debt is ${q.toFixed(1)} times what is left after paying its bills, so it could not be paid off that way and scores under 80.`, m: `80 ÷ ${n3(q)} = ${sc(80 / q)}` };
    }
    step(p2.t, p2.m);
    out.calc = (p1.v + p2.v) / 2;
    step('Final score: the average of the two checks.', `(${sc(p1.v)} + ${sc(p2.v)}) ÷ 2 = ${sc(out.calc)}`);
  }
  if (k === 'c2' && d.method === 'ea') {
    out.what = 'Banks and insurers are judged differently: how much of what they own is paid for by the owners rather than borrowed. More is safer. It is compared with similar firms.';
    num('Owners’ equity ÷ total assets', pc(d.x));
    num('Sector: typical · pass bar · top 10%', `${pc(d.med)} · ${pc(d.bar)} · ${pc(d.top)}`);
    const p = higher(d.x, d.med, d.bar, d.top, v => pc(v, 2)); out.calc = p.v;
    step(`The owners’ own money pays for ${pc(d.x)} of its assets. ${p.t}`, p.m);
  }

  if (k === 'c3') {
    out.what = `Graham wanted a profit in every one of the last ${d.W} years. One-off items (such as a big write-down) are taken out first, so one odd year does not decide it.`;
    out.years = d.years.map((y, i) => { const ex = d.raw[i] === 'shock' && d.ok[i] === 1; return { y: yy(y), v: big(d.adj[i]), m: d.ok[i] === 1 ? (ex ? '✓*' : '✓') : '✗', bad: d.ok[i] !== 1 }; });
    if (d.raw.includes('shock')) out.footnote = '* Crisis-year loss excused: smaller than the sector’s, and profits recovered within two years.';
    if (d.k < d.W) { out.calc = 80 * d.k / d.W; step(`It made a profit in ${d.k} of the ${d.W} years, so it misses the pass mark and scores in proportion.`, `80 × ${d.k} ÷ ${d.W} = ${sc(out.calc)}`); }
    else {
      const share = 1 - d.rank / Math.max(1, d.n); out.calc = 80 + 20 * share;
      step(`It made a profit in all ${d.W} years, so it passes and starts at 80.`);
      step(`The last 20 points reward steady profits. Its profits moved about ${pc(d.cv, 0)} up and down around their average, steadier than ${pc(share)} of the ${count(d.n)} company-years that also passed.`, `80 + 20 × ${n3(share)} = ${sc(out.calc)}`);
    }
  }

  if (k === 'c4') {
    out.what = `Graham wanted an unbroken dividend record. Here a year counts if the company handed value back to its owners: a dividend, buying back its own shares, or reinvesting profits at a 10%+ return. ${d.W} years are checked.`;
    out.years = d.years.map((y, i) => ({ y: yy(y), v: C4_WORD[d.kinds[i]] ?? 'None', m: d.kinds[i] ? '✓' : '✗', bad: !d.kinds[i] }));
    if (d.k < d.W) { out.calc = 80 * d.k / d.W; step(`It handed value back in ${d.k} of the ${d.W} years, so it misses the pass mark and scores in proportion.`, `80 × ${d.k} ÷ ${d.W} = ${sc(out.calc)}`); }
    else {
      step(`It handed value back in all ${d.W} years, so it passes and starts at 80.`);
      if (d.g != null && d.n) {
        const share = d.below / d.n; out.calc = 80 + 20 * share;
        step(`The last 20 points reward growth. The cash it returned per share grew ${signPc(d.g)} a year after inflation, faster than ${pc(share)} of the ${count(d.n)} company-years that also passed.`, `80 + 20 × ${n3(share)} = ${sc(out.calc)}`);
      } else { out.calc = 80; step('Growth in what it returned could not be measured, so it stays at 80.'); }
    }
  }

  if (k === 'c5') {
    out.what = 'Graham wanted earnings per share to grow by at least a third over ten years, about +3.3% a year. Inflation and one-off items are taken out first.';
    out.years = d.series.length ? d.series.map(([y, v]) => ({ y: yy(y), v: cents(v), m: '', bad: v < 0 })) : null;
    num('Pass bar · top 10%', `+3.3% · ${signPc(d.g90)} a year`, 'the top 10% includes small companies growing from a low base');
    if (d.avail < 5) { out.calc = 0; step(`Only ${d.avail} years of earnings are on record, too few to judge, so 0.`); }
    else if (!(d.base > 0)) { out.calc = d.end > 0 ? 40 : 0; step(`It started from a loss, so growth cannot be worked out as a percentage. ${d.end > 0 ? 'It is profitable now, so it gets 40.' : 'It is still losing money, so 0.'}`); }
    else {
      num('Earnings per share: first 3 years → last 3 years', `${cents(d.base)} → ${cents(d.end)}`, 'averages, in today’s money');
      step(`Across the years, earnings per share moved by about ${d.slope >= 0 ? '+' : '−'}${cents(Math.abs(d.slope))} a year, from a starting level of ${cents(d.base)}. That is ${signPc(d.g)} a year.`, `${d.slope >= 0 ? '' : '−'}${cents(Math.abs(d.slope))} ÷ ${cents(d.base)} = ${signPc(d.g, 2)}`);
      let v;
      if (d.g >= d.bar) {
        const s = clamp((d.g - d.bar) / Math.max(1e-9, d.g90 - d.bar), 0, 1); v = 80 + 20 * s;
        if (s >= 1) step('That is in the top 10% of companies, so 100.');
        else step('That beats the +3.3% bar, so it passes and starts at 80, and earns more the closer it gets to the top 10%.', `80 + 20 × (${pc(d.g, 2)} − 3.33%) ÷ (${pc(d.g90, 2)} − 3.33%) = ${sc(v)}`);
      }
      else if (d.g >= 0) { v = 40 + 40 * d.g / d.bar; step('It is growing, but slower than the +3.3% bar, so it scores between 40 and 80.', `40 + 40 × ${pc(d.g, 2)} ÷ 3.33% = ${sc(v)}`); }
      else { v = 40 * d.bar / (d.bar - d.g); step('Earnings are falling, so it scores under 40: the faster the fall, the lower.', `40 × 3.33% ÷ (3.33% + ${pc(-d.g, 2)}) = ${sc(v)}`); }
      if (d.avail < d.req) { out.calc = v * d.avail / d.req; step(`Only ${d.avail} of the ${d.req} years are on record, so the score is scaled down to match.`, `${sc(v)} × ${d.avail} ÷ ${d.req} = ${sc(out.calc)}`); }
      else out.calc = v;
    }
    if (d.buyback_driven) out.footnote = 'Most of this growth came from buying back shares, not from higher profits.';
  }

  if (k === 'c6' || k === 'c7') {
    const p = r.sources?.price, f = r.sources?.market?.factor;
    const adj = f && f !== 1 ? `FY2024 level, moved with the S&P 500 since (×${f.toFixed(2)})` : 'FY2024 level';
    num('Market value (what the whole company costs)', big(d.mcap), p?.value != null ? `$${p.value.toFixed(2)} a share` : undefined);
    if (k === 'c6') {
      out.what = 'Graham wanted a low price for each dollar of profit. Market value ÷ average yearly profit gives the P/E, compared with its sector. ¾ of the sector’s P/E or less passes.';
      num(`Average yearly profit, last ${d.ni_years || 3} years`, big(d.ni3), 'one-off items taken out');
      num('P/E · sector P/E', `${tx(d.pe)} · ${tx(d.med)}`, `sector: ${adj}`);
      if (!d.pe || !(d.med > 0)) { out.calc = 0; step('It made no profit over the last three years, so there is no P/E to compare. Score 0.'); }
      else {
        step(`You pay ${d.pe.toFixed(1)} years of profit for it, against ${d.med.toFixed(1)} for its sector: ${pc(d.r, 0)} of the sector’s price.`, `${n3(d.pe)} ÷ ${n3(d.med)} = ${n3(d.r)}`);
        const m = multiple(d.r, false); out.calc = m.v; step(m.t, m.m);
      }
    } else {
      out.what = 'Graham wanted to pay little for what a company owns. Market value ÷ book value gives the P/B, compared with its sector. Research and brand-building count as assets too. ¾ of the sector’s P/B or less passes.';
      num('Book value (what it owns, less what it owes)', big(d.book_adj), d.fin ? 'equity' : `equity ${big(d.book)} + research ${big(d.rnd)} + brand-building ${big(d.sga)}`);
      num('P/B · sector P/B', `${tx(d.pb)} · ${tx(d.med)}`, `sector: ${adj}`);
      if (!d.pb || !(d.med > 0)) { out.calc = 0; step('Its book value is zero or negative, so there is no P/B to compare. Score 0.'); }
      else {
        step(`You pay $${d.pb.toFixed(2)} for every $1 it owns, against $${d.med.toFixed(2)} for its sector: ${pc(d.r, 0)} of the sector’s price.`, `${n3(d.pb)} ÷ ${n3(d.med)} = ${n3(d.r)}`);
        const m = multiple(d.r, true); out.calc = m.v; step(m.t, m.m);
      }
    }
  }

  // ---- Buffett route (A11) ----
  const ALL = 'all US company-years since 2010';
  if (k === 'b1') {
    out.what = 'Buffett looks for “businesses earning good returns on equity while employing little or no debt” (1986 letter). Two checks, each out of 100: the typical yearly return on the owners’ money over 10 years (aim 20%, the level Buffett praised in his 1987 letter), and how many years of profit would repay its long-term debt (aim 3 or fewer).';
    out.years = (d.series || []).filter(([, v]) => v != null).map(([y, v]) => ({ y: yy(y), v: pc(v, 0), m: v >= d.bar ? '✓' : '', bad: v < 0 }));
    if (d.roe == null) { out.calc = 0; step('Fewer than 5 years had positive owners’ equity, so the return cannot be measured. Score 0.'); }
    else {
      const med = Math.min(d.med ?? 0.08, d.bar * 0.99), top = Math.max(d.q90 ?? 0.3, d.bar * 1.5);
      num('Typical yearly return' + (d.basis === 'equity+debt' ? ' on equity plus debt' : ' on equity'), pc(d.roe), `median of ${d.n} years${d.basis === 'equity+debt' ? '; equity was negative, so debt is counted in' : ''}`);
      num('Typical · pass bar · top 10%', `${pc(med)} · ${pc(d.bar, 0)} · ${pc(top)}`, ALL);
      const p1 = higher(d.roe, med, d.bar, top, v => pc(v, 1), ALL);
      step(`Return: it earned about ${pc(d.roe, 0)} a year on the owners’ money. ${p1.t}`, p1.m);
      if (d.fin) { out.calc = p1.v; step('It is a financial firm, whose borrowing is its business, so only the return counts.'); }
      else {
        num('Long-term debt · average yearly profit (3 years)', `${big(d.ltd)} · ${big(d.ni3)}`);
        let p2;
        if (!(d.ltd > 0)) p2 = { v: 100, t: 'Debt: it has no long-term debt, so full marks (100).' };
        else if (d.debt_years == null) p2 = { v: 0, t: 'Debt: it has long-term debt but no profit to repay it from, so 0.' };
        else if (d.debt_years <= d.debt_bar) p2 = { v: 80 + 20 * (1 - d.debt_years / d.debt_bar), t: `Debt: ${d.debt_years.toFixed(1)} years of profit would repay it, within the 3-year aim, so it passes. The less debt, the higher.`, m: `80 + 20 × (1 − ${n3(d.debt_years)} ÷ 3) = ${sc(80 + 20 * (1 - d.debt_years / d.debt_bar))}` };
        else p2 = { v: 80 * d.debt_bar / d.debt_years, t: `Debt: it would take ${d.debt_years.toFixed(1)} years of profit to repay, more than 3, so it scores under 80.`, m: `80 × 3 ÷ ${n3(d.debt_years)} = ${sc(80 * d.debt_bar / d.debt_years)}` };
        step(p2.t, p2.m);
        out.calc = (p1.v + p2.v) / 2;
        step('Final score: the average of the two checks.', `(${sc(p1.v)} + ${sc(p2.v)}) ÷ 2 = ${sc(out.calc)}`);
      }
    }
  }
  if (k === 'b2') {
    out.what = 'Buffett values a business on its “owner earnings”: profit plus non-cash charges, less the spending needed to keep the business competitive (1986 letter). Here: cash from operations minus capital spending, compared with reported profit over 10 years. 80% or more passes.';
    if (d.fin) { out.calc = 80; step('It is a financial firm: its cash flows mix customers’ money with its own, so owner earnings are taken as its profit, which scores 80.'); }
    else if (d.conv == null) { out.calc = 0; step('Fewer than 5 years of cash flow, or no total profit to compare with, so it cannot be measured. Score 0.'); }
    else {
      const med = Math.min(d.med ?? 0.6, d.bar * 0.99), top = Math.max(d.q90 ?? 1.2, d.bar * 1.25);
      num(`Owner earnings, ${d.n} years`, big(d.oe), 'cash from operations − capital spending');
      num(`Reported profit, same years`, big(d.ni), 'one-off items taken out');
      num('Typical · pass bar · top 10%', `${pc(med, 0)} · ${pc(d.bar, 0)} · ${pc(top, 0)}`, ALL);
      step(`For every $1 of reported profit, $${d.conv.toFixed(2)} arrived as owner cash.`, `${big(d.oe)} ÷ ${big(d.ni)} = ${pc(d.conv)}`);
      if (!(d.oe > 0)) { out.calc = 0; step('Owner earnings were negative in total, so it scores 0.'); }
      else { const p = higher(d.conv, med, d.bar, top, v => pc(v, 1), ALL); out.calc = p.v; step(p.t, p.m); }
    }
    if (d.capex_missing) out.footnote = 'No capital spending was tagged in its filings, so it is treated as 0 (owner earnings may be overstated).';
  }
  if (k === 'b3') {
    out.what = 'Buffett: earnings should be kept only if “for every dollar retained … at least one dollar of market value will be created” (1984 letter). Here: how much yearly profit grew, per dollar the company kept after dividends and buybacks, over 10 years, in today’s money. 10% a year (the long-run return on US shares) passes.';
    if (d.retained == null) { out.calc = 0; step('Fewer than 5 years of profits on record, too few to test. Score 0.'); }
    else if (d.basis === 'loss') {
      num(`Total profit, FY${d.from}–FY${d.to}`, big(d.profit), 'in today’s money');
      num('Total sales, same years', big(d.rev), 'in today’s money');
      out.calc = 40 * (1 - Math.log(1 + 9 * d.loss) / Math.log(10));
      step(`It lost money over the decade, so it kept no profit to test. It is scored by the size of the loss: losses were ${pc(d.loss, 0)} of sales.`, `${big(-d.profit)} ÷ ${big(d.rev)} = ${pc(d.loss, 1)}`);
      step('40 near break-even, falling on a log scale to 0 when losses are as large as sales.', `40 × (1 − log(1 + 9 × ${pc(d.loss, 1)}) ÷ log 10) = ${sc(out.calc)}`);
    }
    else {
      const med = Math.min(d.med ?? 0.05, d.bar * 0.99), top = Math.max(d.q90 ?? 0.3, d.bar * 1.5), kept = d.basis !== 'earned';
      if (kept) num(`Kept after dividends and buybacks, FY${d.from}–FY${d.to}`, big(d.retained), 'in today’s money');
      else { num(`Kept after dividends and buybacks, FY${d.from}–FY${d.to}`, big(d.retained), 'nothing kept: it handed back all its profit'); num('Total profit, same years', big(d.profit), 'in today’s money'); }
      num('Change in yearly profit', big(d.gain), 'average of last 3 years − first 3 years');
      num('Typical · pass bar · top 10%', `${pc(med)} · ${pc(d.bar, 0)} · ${pc(top)}`, ALL);
      if (kept) step(`Each kept dollar added about ${d.r >= 0 ? '' : '−'}${cents(Math.abs(d.r))} of yearly profit.`, `${big(d.gain)} ÷ ${big(d.retained)} = ${pc(d.r)}`);
      else step(`It kept nothing, so the test uses each dollar it earned instead: each added about ${d.r >= 0 ? '' : '−'}${cents(Math.abs(d.r))} of yearly profit.`, `${big(d.gain)} ÷ ${big(d.profit)} = ${pc(d.r)}`);
      const p = higher(d.r, med, d.bar, top, v => pc(v, 1), ALL); out.calc = p.v; step(p.t, p.m);
    }
  }
  if (k === 'b4') {
    out.what = 'Buffett pays a fair price, not a bargain one. Owner earnings (3-year average) as a share of the market value is the yearly return a buyer of the whole company would get. It should beat the 10-year US Treasury yield, the safe alternative, by half again (1.5×), because shares carry more risk than government bonds; twice that bar scores 100.';
    num('Market value', big(d.mcap));
    num('Owner earnings, 3-year average', big(d.oe3), d.fin ? 'financial firm: profit' : 'cash from operations − capital spending');
    num('10-year Treasury yield', pc(d.t, 2), d.t_date ? `on ${d.t_date}` : undefined);
    if (!(d.t > 0)) { out.calc = null; step('The Treasury yield was not available, so the price test could not be run.'); }
    else if (d.y == null || !(d.y > 0)) { out.calc = 0; step('It had no positive owner earnings, so a buyer would earn nothing on the price. Score 0.'); }
    else {
      step(`A buyer of the whole company would get ${pc(d.y, 1)} a year in owner earnings, against ${pc(d.t, 2)} from Treasury bonds.`, `${big(d.oe3)} ÷ ${big(d.mcap)} = ${pc(d.y, 2)}`);
      const k = d.k ?? 1.5, bar = d.t * k;
      num('Pass bar', pc(bar, 2), `${k}× the Treasury yield`);
      if (d.y >= bar) { out.calc = 80 + 20 * clamp(d.y / bar - 1, 0, 1); step(`That clears ${k}× the Treasury, so it passes and starts at 80, and reaches 100 at twice that bar.`, `80 + 20 × (${pc(d.y, 2)} ÷ ${pc(bar, 2)} − 1) = ${sc(out.calc)}`); }
      else { out.calc = 80 * d.y / bar; step(`That is below ${k}× the Treasury, so the price is too high for Buffett’s test: it scores under 80, in proportion.`, `80 × ${pc(d.y, 2)} ÷ ${pc(bar, 2)} = ${sc(out.calc)}`); }
    }
  }

  out.result = `${sc(out.calc)} · ${critVerdict(out.calc)}`;
  return out;
}
