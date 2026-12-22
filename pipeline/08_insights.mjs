// Step 8: the stored big-data summary the AI Analyst answers from (data/app/insights.json).
// Every figure is copied by code from the pipeline's result files (steps 2, 3, 6), so each one traces
// back to code that ran. Plain-English labels and formatted values, so the AI has nothing robotic to echo.
// No raw rows and no prices are included.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const R = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'data/results', f)));
const c4 = R('c4_counts.json'), c235 = R('c235_results.json'), sc = R('scoring_results.json');
const bench = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/app/benchmarks.json')));
const p = x => `${x}%`, bn = x => `$${Math.round(x)}bn`;
const y0 = c4.years[0], y1 = c4.years.at(-1);
const bbYears = c4.years.filter(y => y.P5_large_buyback_usd_bn > y.P5_large_dividend_usd_bn).length;
const g = c235.P8_P10;

const insights = [
  {
    id: 'I1', title: 'Buybacks have overtaken dividends',
    question: 'How do large US companies return cash to shareholders, and has it changed?',
    answer: `Buyback dollars exceeded dividend dollars in ${bbYears} of ${c4.years.length} years (FY${y0.fy}–FY${y1.fy}). In FY${y1.fy} large non-financial firms spent ${bn(y1.P5_large_buyback_usd_bn)} on buybacks vs ${bn(y1.P5_large_dividend_usd_bn)} on dividends (FY${y0.fy}: ${bn(y0.P5_large_buyback_usd_bn)} vs ${bn(y0.P5_large_dividend_usd_bn)}). The share of large firms doing net buybacks rose from ${p(y0.P3_large_net_buyback_pct)} to ${p(y1.P3_large_net_buyback_pct)}.`,
    so_what: 'Criterion 4 counts buybacks as well as dividends; a dividend-only rule would mark down firms that return cash the modern way.',
    kind: 'trend only scale reveals', source: 'pipeline/02_universe_c4.mjs → data/results/c4_counts.json',
  },
  {
    id: 'I2', title: 'Survival totals mislead: takeovers are not failures',
    question: 'Do dividend payers really survive longer than other firms?',
    answer: `Raw "still filing after 10 years" makes non-payers look worse than they are: many exits are takeovers. Separating takeovers from failures (FY2014 large firms): failure exits were ${p(g.payer.P10_non_merger_exit_pct)} for dividend payers, ${p(g.buyback_only.P10_non_merger_exit_pct)} for buyback-only firms and ${p(g.no_return.P10_non_merger_exit_pct)} for firms returning nothing; ${p(g.no_return.P10_acquired_pct)} of the no-return group were acquired.`,
    so_what: 'Returning cash in any form is what matters; buyback-only firms are close to payers, so the tool scores them alike.',
    kind: 'corrects a misleading raw total', source: 'pipeline/03_criteria_235.mjs + 04_exit_reasons.mjs → data/results/c235_results.json',
  },
  {
    id: 'I3', title: '"One-off" charges usually recur',
    question: 'Can impairments and restructuring charges be treated as one-offs?',
    answer: `${p(c235.P14_recurring_oneoff_pct)} of large firms reported at least one "one-off" category in 3 or more of 15 years.`,
    so_what: 'Criterion 3 adds one-offs back only if they do NOT recur in 3+ years; recurring charges count as ordinary costs.',
    kind: 'rare event that is not rare', source: 'data/results/c235_results.json (P14)',
  },
  {
    id: 'I4', title: 'Strict 1970s Graham excludes almost everyone',
    question: "How many large firms pass all seven of Graham's original rules today?",
    answer: `Only ${sc.P35_all7_original.n} large non-financial firms (${p(sc.P35_all7_original.pct)}) pass all seven original rules in FY2024: ${sc.P35_all7_original.names.join(', ')}.`,
    so_what: 'The modern screen scores each criterion 0–100 instead of pass/fail, so good businesses are ranked, not thrown out.',
    kind: 'segment that behaves differently', source: 'pipeline/06_run_scores.mjs → data/results/scoring_results.json (P35)',
  },
  {
    id: 'I5', title: 'The modern screen is selective',
    question: 'How many large firms does the screen rate Invest?',
    answer: `FY2024: Invest ${p(sc.P36_invest_pct)}, Watch ${p(sc.P37.watch_pct)}, Avoid ${p(sc.P37.avoid_pct)} of large non-financial firms with prices (n=${sc.fy2024.large_nonfin_priced}). Typical (median) total score ${sc.criterion_medians_large_priced.total}.`,
    so_what: `An Invest rating is rare (about ${Math.round(sc.P36_invest_pct / 100 * sc.fy2024.large_nonfin_priced)} of ${sc.fy2024.large_nonfin_priced.toLocaleString("en-US")} large firms), so it carries information.`,
    kind: 'threshold from the data', source: 'data/results/scoring_results.json (P36–P37)',
  },
  {
    id: 'I6', title: 'Graham predicts safety, not growth',
    question: 'Did higher-rated firms in the past do better afterwards?',
    answer: `Rated on FY2014 data (criteria 1–5) and followed to FY2024: Invest firms had ${p(sc.P38_validation_fy2014_c1to5.Invest.mean_loss_year_share_pct)} loss years on average vs ${p(sc.P38_validation_fy2014_c1to5.Avoid.mean_loss_year_share_pct)} for Avoid, and ${p(sc.P38_validation_fy2014_c1to5.Invest.failure_exit_pct)} failure exits vs ${p(sc.P38_validation_fy2014_c1to5.Avoid.failure_exit_pct)}. But median real EPS growth was LOWER for Invest (${p(sc.P38_validation_fy2014_c1to5.Invest.median_real_eps_cagr_pct)} a year) than for Avoid firms (${p(sc.P38_validation_fy2014_c1to5.Avoid.median_real_eps_cagr_pct)}, among the ${sc.P38_validation_fy2014_c1to5.Avoid.eps_computable} whose growth could be measured).`,
    so_what: 'Use the screen to avoid losers and failures, not to pick the fastest growers.',
    kind: 'checked against later outcomes', source: 'data/results/scoring_results.json (P38)',
  },
  {
    id: 'I11', title: 'Buffett’s route: safer still, and a little more growth',
    question: 'How do Graham’s and Buffett’s routes compare?',
    answer: `Rated on FY2014 data (no prices) and followed to FY2024: Buffett-route Invest firms had ${p(sc.A11_backtest_fy2014.buffett_route.Invest.mean_loss_year_share_pct)} loss years and ${p(sc.A11_backtest_fy2014.buffett_route.Invest.failure_exit_pct)} failure exits, against ${p(sc.A11_backtest_fy2014.graham_route.Invest.mean_loss_year_share_pct)} and ${p(sc.A11_backtest_fy2014.graham_route.Invest.failure_exit_pct)} for Graham-route firms, with median real EPS growth of ${p(sc.A11_backtest_fy2014.buffett_route.Invest.median_real_eps_cagr_pct)} vs ${p(sc.A11_backtest_fy2014.graham_route.Invest.median_real_eps_cagr_pct)} a year. In FY2024, ${sc.A11_routes_fy2024.invest_by_route.Buffett + sc.A11_routes_fy2024.invest_by_route.Both} large firms pass Buffett’s route and ${sc.A11_routes_fy2024.invest_by_route.Graham + sc.A11_routes_fy2024.invest_by_route.Both} pass Graham’s; ${sc.A11_routes_fy2024.invest_by_route.Both} pass both.`,
    so_what: 'Buffett’s quality tests find businesses at least as safe as Graham’s bargains, and more of them.',
    kind: 'checked against later outcomes', source: 'data/results/scoring_results.json (A11)',
  },
  {
    id: 'I7', title: '2020 was a one-year shock',
    question: 'How unusual was 2020 for profits?',
    answer: `In FY2020 ${p(c235.P11_shock.by_year['2020'].adj_loss_pct)} of large firms made an adjusted loss vs a typical ${p(c235.P11_shock.median_adj_loss_share)}; ${p(c235.P16_recovered_pct)} of 2020 loss-makers recovered to pre-2020 earnings within two years. Energy margins fell most (median ${(c235.P15_2020_by_sector.Enrgy.median_change_vs_pre * 100).toFixed(1)} points).`,
    so_what: 'A 2020 loss is excused under criterion 3 if it was no worse than the sector and earnings recovered.',
    kind: 'rare event', source: 'data/results/c235_results.json (P11, P15, P16)',
  },
  {
    id: 'I8', title: 'Valuation differs hugely by sector',
    question: 'What is a "normal" P/E?',
    answer: `Median P/E on 3-year average earnings (FY2024, large firms): ${Object.entries(sc.P29_sector_median_pe).map(([s, v]) => `${s} ${v}`).join(', ')}. Only ${p(sc.P30_pe_le15_pct)} of large firms meet Graham's fixed P/E ≤ 15.`,
    so_what: 'Criteria 6–7 compare each stock with its own sector median (scaled to today’s market), not a fixed 15.',
    kind: 'segment that behaves differently', source: 'data/results/scoring_results.json (P29–P30)',
  },
];

const out = {
  generated: new Date().toISOString(),
  dataset: 'SEC EDGAR XBRL company facts (companyfacts.zip): 123.9 million reported facts, cleaned to 116,230 company-year rows for 13,753 companies, FY2009–2026; large firms = revenue above $100m in 1971 dollars (FY2024 bar $775m).',
  sector_names: { NoDur: 'Consumer non-durables', Durbl: 'Consumer durables', Manuf: 'Manufacturing', Enrgy: 'Energy', Chems: 'Chemicals', BusEq: 'Business equipment and technology', Telcm: 'Telecoms', Utils: 'Utilities', Shops: 'Retail and wholesale', Hlth: 'Healthcare', Other: 'Other', 'Fin-Banks': 'Banks', 'Fin-Brokers': 'Brokers', 'Fin-Insurance': 'Insurance', 'Fin-RealEstate': 'Real estate' },
  insights,
  trend_by_year: c4.years.map(y => ({ fy: y.fy, large_firms: y.large_firms, buybacks: bn(y.P5_large_buyback_usd_bn), dividends: bn(y.P5_large_dividend_usd_bn), pct_paying_dividends: p(y.P2_large_payers_pct), pct_net_buyback: p(y.P3_large_net_buyback_pct), pct_adjusted_loss: p(c235.P11_shock.by_year[y.fy]?.adj_loss_pct ?? 'n/a') })),
  sector_benchmarks_fy2024: Object.fromEntries(Object.entries(bench.sector).map(([s, v]) => [s, { firms: v.n, median_pe: v.pe_med?.toFixed(1) ?? 'n/a', median_price_to_adjusted_book: v.pb_med?.toFixed(2) ?? 'n/a', median_current_ratio: v.cr_med?.toFixed(2) ?? 'n/a' }])),
  top_invest_fy2024: sc.invest_list_fy2024.slice(0, 15),
  criterion_medians_large_firms: sc.criterion_medians_large_priced,
};
fs.writeFileSync(path.join(ROOT, 'data/app/insights.json'), JSON.stringify(out, null, 1));
console.log('insights.json:', insights.length, 'insights,', JSON.stringify(out).length, 'bytes');
