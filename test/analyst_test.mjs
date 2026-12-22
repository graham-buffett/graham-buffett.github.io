// Offline tests for the AI layer (no AI calls): request shape, DATA placement, notes as untrusted text,
// answer reading (citations, refusals, cut-offs), and chat-memory trimming. Run: node test/analyst_test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openZip } from '../pipeline/lib/zip.mjs';
import { scoreFromFacts, summarise, myList } from '../app/engine.mjs';
import { buildActionRequest, buildChatSystem, buildChatRequest, readAnswer, readActionCard, trimHistory, MODEL } from '../app/analyst.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const J = p => JSON.parse(fs.readFileSync(path.join(ROOT, p)));
const tickers = J('data/app/tickers.json').tickers, bench = J('data/app/benchmarks.json'), insights = J('data/app/insights.json');
const zip = openZip(path.join(ROOT, 'companyfacts.zip'));
const facts = cik => JSON.parse(zip.readEntry(zip.entries.find(e => e.name === `CIK${String(cik).padStart(10, '0')}.json`)));
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); };

const sheet = { rows: myList({}, tickers) };
const results = {};
for (const r of sheet.rows) { const [cik, name, sector] = tickers[r.ticker]; results[r.ticker] = scoreFromFacts(facts(cik), { cik, ticker: r.ticker, name, sector }, { close: { NUE: 161.2, CAT: 402.75, MSFT: 468.1, AAPL: 231.4, KO: 70.05, JNJ: 158.3, XOM: 117.85, PG: 168.6, TGT: 129.9, CVX: 151.15 }[r.ticker], date: '2026-12-01', source: 'test' }, { close: 604.2 }, bench); }
const watch = summarise(sheet.rows, results, { KO: { decision: 'Invest' } });

// Watchlist check request
const ar = buildActionRequest(watch, results);
ok(ar.model === MODEL && ar.max_tokens === 16000 && ar.output_config.effort === 'low', 'watchlist card: Haiku 5.5, max_tokens 16000, low effort');
ok(ar.output_config.format?.type === 'json_schema' && !ar.output_config.format.schema.required.includes('approve'), 'watchlist card asks for structured JSON, with no approve-amounts line');
ok(ar.messages.length === 1 && !/[{}]/.test(ar.messages[0].content), 'watchlist card: the message is a plain question, the data sits in the system prompt');
ok(ar.system.includes('How the screen rates a stock') && ar.system.includes('NUE (Nucor)') && ar.system.includes('private individual'), 'system prompt carries the rating rules, the stocks and the personal framing');
ok(/Never suggest an amount of money or a position size/.test(ar.system) && !/\$[0-9]{3},000|budget|Finance Business Manager|Sheet/.test(ar.system), 'no money, budget, manager or Sheet in the watchlist card prompt');
ok(ar.system.includes('"investors_own_call": "Invest"'), "the investor's own call reaches the AI");
ok(!/"c[1-7]"|adj_cr|pe_med|margin_of_safety/.test(ar.system), 'no code field names in the data the AI sees');

// Chat: two-turn conversation keeps messages as pure dialogue, data in system
const history = [{ role: 'user', content: 'Why is NUE at Invest?' }, { role: 'assistant', content: 'Nucor clears every bar.' }, { role: 'user', content: 'And the next best one?' }];
const sys = buildChatSystem({ insights, watch, results, searched: null, focus: 'NUE' });
const cr = buildChatRequest(sys, history);
ok(cr.messages.every(m => typeof m.content === 'string' && !m.content.includes('{')), 'chat messages contain only the dialogue (no JSON)');
ok(cr.web_search === true && cr.output_config.effort === 'medium', 'chat asks the Worker for web search, medium effort');
ok(sys.includes('Buybacks have overtaken dividends') && sys.includes('$834bn'), 'chat system prompt includes the big-data summary');
ok(sys.includes('MSFT (Microsoft)') && sys.includes('CAT (Caterpillar)'), 'chat sees every watchlist stock, not only the Invest ones');
ok(/witty|gentlemanly/.test(sys) && /Never refuse with an error/.test(sys) && /not Benjamin Graham/.test(sys), 'persona: witty redirect, no error refusals, never claims to be Graham');
ok(/private investor/.test(sys) && /Never suggest how much money to put in/.test(sys) && /licensed financial adviser/.test(sys) && !/Finance Business Manager|budget|Sheet|rehearsal|investment committee/i.test(sys.split('THE SCREEN')[0]), 'personal framing: helps a private investor, never sizes positions, no manager, budget or Sheet');
ok(/conflict or are unconfirmed/.test(sys) && /News never changes a score/.test(sys), 'news rules: cite, flag unconfirmed reports, never change scores');

// Reading answers
const web = { stop_reason: 'end_turn', usage: { server_tool_use: { web_search_requests: 1 } }, content: [
  { type: 'server_tool_use', name: 'web_search', input: { query: 'x' } }, { type: 'web_search_tool_result', content: [] },
  { type: 'text', text: 'Reports say X happened', citations: [{ url: 'https://news.example/a', title: 'Example News' }] }, { type: 'text', text: '; the screen is unchanged.' }] };
const a = readAnswer(web);
ok(a.text === 'Reports say X happened; the screen is unchanged.' && a.cites.length === 1 && a.searches === 1, 'web answer: text joined, citation and search count read');
ok(readAnswer({ stop_reason: 'refusal', content: [] }).text.includes('watchlist'), 'refusal becomes a polite redirect, not a blank');
ok(readAnswer({ stop_reason: 'max_tokens', content: [] }).error, 'cut-off answer gives a clear message');
const card = readActionCard({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ headline: 'Two stand out today', summary: 's', reasons: [], warnings: ['w'] }) }] });
ok(card.card?.headline === 'Two stand out today' && card.card.warnings.length === 1, 'watchlist card JSON is parsed');
ok(readActionCard({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] }).error, 'bad card JSON gives an error, not a crash');

// Memory trimming: whole pairs from the front, first message stays a user turn
const h = []; for (let i = 0; i < 9; i++) { h.push({ role: 'user', content: 'q' + i }); h.push({ role: 'assistant', content: 'a' + i }); trimHistory(h); }
ok(h.length === 12 && h[0].role === 'user' && h[0].content === 'q3', 'history trimmed to the last 6 turns, starting on a user message');

// Follow-ups: the stock is read correctly and the earlier question travels with the request
{ const { detectFocus, buildChatRequest: bcr, buildChatSystem: bcs } = await import('../app/analyst.mjs');
  const T = JSON.parse((await import('node:fs')).readFileSync(new URL('../data/app/tickers.json', import.meta.url))).tickers;
  const conv = [{ role: 'user', content: 'Any headline news about NVDA?' }, { role: 'assistant', content: 'Nvidia reported…' }];
  ok(detectFocus('how about AAPL?', conv, T) === 'AAPL' && detectFocus('how about aapl?', conv, T) === 'AAPL', 'follow-up "how about AAPL?" focuses on AAPL (caps or lower case)');
  ok(detectFocus('is it a buy now?', conv, T) === 'NVDA' && detectFocus('what about its P/E?', conv, T) === 'NVDA', 'plain words (it, a, P/E) are not read as tickers; falls back to the stock just discussed');
  const req = bcr(bcs({ insights: {}, watch: null, results: {}, searched: null, focus: 'AAPL' }), [...conv, { role: 'user', content: 'how about AAPL?' }]);
  ok(req.messages.length === 3 && req.messages[0].content.includes('headline news') && req.web_search, 'the earlier "headline news" question is sent with the follow-up, web search on');
  ok(/how about AAPL\?.*headline news/s.test(req.system), 'system prompt tells the AI a "how about X?" follow-up repeats the previous question'); }

// H15: "should i buy nvda now or later" → NVDA's stored nightly rating reaches the AI; unrated tickers are named as such
{ const { detectFocus: df, storedBlock: sb, unratedMentions: um } = await import('../app/analyst.mjs');
  const scores = J('data/app/scores.json').stocks, nv = scores.find(s => s.tickers.includes('NVDA'));
  ok(df('should i buy nvda now or later', [], tickers, null) === 'NVDA' && df('is it a good time to sell all my shares', [], tickers, null) === null, 'lower-case "nvda" is found; English words that are also tickers ("it", "all", "now") are not');
  const blk = sb('NVDA', nv), sys = buildChatSystem({ insights: {}, watch: null, results: {}, searched: null, focus: 'NVDA', focusStored: blk, unrated: um('Is ANT a buy?', tickers).map(t => ({ ticker: t, name: 'Anthropic, PBC', exchange: 'Nasdaq' })) });
  ok(blk.rating === nv.band && sys.includes('"asked_about_stock"') && sys.includes(`NVDA (${nv.name})`), `NVDA's stored rating (${nv.band}) is in the chat data, no live search needed`);
  ok(sys.includes('ANT (Anthropic, PBC): listed on Nasdaq') && sys.includes('does NOT use one of the 10 live searches') && /Never guess that it may be foreign/.test(sys), 'H17: ANT is described from the SEC listing (Anthropic, Nasdaq, likely Too new), opening it uses no live search, and the AI may not guess 20-F'); }

// H18–H19: unrated names in lower case / by company name; no home-made figures
{ const { unratedMentions: um2 } = await import('../app/analyst.mjs');
  const L = [['ANT', 'Anthropic, PBC', 'Nasdaq'], ['BIXI', 'Bitcoin Fund X', 'Nasdaq'], ['CHKP', 'Check Point Software', 'Nasdaq']];
  ok(um2('how about ant?', tickers, L)[0] === 'ANT' && um2('what about anthropic', tickers, L)[0] === 'ANT', 'H18: "how about ant?" and "what about anthropic" both find ANT on the SEC listing');
  ok(um2('Should I put some of my savings into Bitcoin?', tickers, L).length === 0 && um2('What is the first thing to check today', tickers, L).length === 0, 'ordinary words ("Bitcoin", "check") do not pull in unrelated listings');
  ok(/Never work out new figures from them yourself/.test(buildChatSystem({ insights: {}, watch: null, results: {}, searched: null })), 'H19: the AI is told not to derive its own figures (e.g. "one in fourteen")'); }

// H20–H22: company names, today's price for the asked-about stock, action card keeps notes and warnings apart
{ const { detectFocus: df3, storedBlock: sb3, buildActionRequest: bar3 } = await import('../app/analyst.mjs');
  ok(df3("What is Nucor's price today?", [], tickers, null) === 'NUE' && df3('How unusual was 2020 for profits?', [], tickers, null) === null && df3('Did higher-rated firms in the past do better afterwards?', [], tickers, null) === null, 'H20: "Nucor" is found by name; ordinary words ("unusual", "better") are not company names');
  const nue = J('data/app/scores.json').stocks.find(s => s.tickers.includes('NUE'));
  const blk3 = sb3('NUE', nue, { close: 258.73, source: 'Finnhub quote', date: '2026-12-02', change_pct: -3.757 });
  ok(blk3.price_today === '$258.73 (Finnhub quote, trading day 2026-12-02, down 3.8% on the day)' && /Never use web search for a price the data gives/.test(buildChatSystem({ insights: {}, watch: null, results: {}, searched: null })), 'H20: today\'s price (source, trading day) is given for the stock asked about; no web search for prices');
}

// H23: gentlemanly, view-first answers that follow the rating
{ const sys4 = buildChatSystem({ insights: {}, watch: null, results: {}, searched: null });
  ok(/kind, steady father/.test(sys4) && /never contradicts it/.test(sys4) && /at most 45 words/.test(sys4) && /give the count and the percentage together/.test(sys4) && !/Two to four sentences/.test(sys4), 'H23: chat opens with a considered, gentlemanly view that follows the rating, with at most two key numbers'); }

// H24: past-year analysis scores are not today's rating; no unfounded retractions
{ const sys5 = buildChatSystem({ insights: {}, watch: null, results: {}, searched: null });
  ok(/they are not today's rating and do not contradict it/.test(sys5) && /Never take back an earlier answer unless the data now in front of you shows it was wrong/.test(sys5), 'H24: FY2024 analysis score is not today\'s rating; no retracting correct earlier answers'); }

// H31: data that changed mid-conversation is not a reason to correct an earlier answer
{ const sys8 = buildChatSystem({ insights: {}, watch: null, results: {}, searched: null });
  ok(/An earlier answer that matched the data at the time was right; never correct it/.test(sys8), 'H31: data changes mid-conversation never trigger a correction of earlier answers'); }

{ const { detectFocus: dfh } = await import('../app/analyst.mjs');   // H39
  const T = JSON.parse((await import('node:fs')).readFileSync(new URL('../data/app/tickers.json', import.meta.url))).tickers;
  ok(dfh('i m broke TT', [], T) === null, 'H39: "i m broke TT" (crying face) is not read as Trane (TT)');
  ok(dfh('ngl NGL that was fun', [], T) === null, 'H39: "NGL" slang is not read as a ticker');
  ok(dfh('how is $TT doing?', [], T) === 'TT' && dfh('what about Trane?', [], T) === 'TT', 'H39: Trane still found by $TT or by name'); }

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
