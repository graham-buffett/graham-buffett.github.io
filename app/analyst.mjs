// The Analyst: the AI helper that explains the screen to an investor. Builds the AI requests and reads the answers. Pure functions (no fetch, no DOM) so
// they are testable in Node. Code decides; the AI only explains what code computed.
import { CRITERIA, fmt, CRIT_WORDS, critReading, flagWords } from './engine.mjs';

export const MODEL = 'claude-haiku-5-5';

export const POLICY_SUMMARY = [
  'How the screen rates a stock (rules applied in code; the investor makes every decision):',
  '1. Each stock gets eleven scores from 0 to 100 (80 = meets the bar, 100 = best in class). Four are shared (size, earnings stability, shareholder returns, earnings growth). Graham’s route adds financial condition, price vs earnings and price vs assets. Buffett’s route adds return on equity with little debt, owner earnings, retained earnings and price vs owner earnings.',
  '2. Rating: each route’s score is the plain average of its tests: Graham’s route (a fair company at a wonderful price) and Buffett’s route (a wonderful company at a fair price). The stock’s score is the higher of the two, and it alone sets the rating: Invest at 80 or more, Watch at 60 or more, Avoid below 60. The route that reached 80 is shown, or "both". A stock can be Invest with one or two tests below 80; always name those weaker tests.',
  '3. What the ratings mean: Invest = averages 80+ on at least one route, a candidate worth researching further before buying; Watch = parts of the case are there, worth following for a better price or better numbers; Avoid = fails too many tests today. A rating is a screen, not a recommendation: it does not say how much to buy, and it cannot judge management, the business model or the investor’s own situation.',
  '4. Live prices drive three tests: Graham’s P/E on 3-year average earnings and price to adjusted book (each against the sector median scaled to today’s market via SPY), and Buffett’s owner-earnings yield against 1.5× today’s 10-year US Treasury yield. New SEC filings update the other inputs.',
  '5. Too new: a company with fewer than 5 years of annual reports gets no rating ("Too new"); its criterion scores so far are shown and it is rated once 5 years are on record. Graham wanted a long record.',
  '6. Not covered: foreign companies filing 20-F, OTC stocks, funds, crypto, options, short-term price predictions, how much to invest, tax or legal advice. Those are for the investor’s own judgement or a licensed financial adviser.',
].join('\n');

// ---------------------------------------------------------------- readable DATA blocks
export function stockBlock(r) {
  if (!r?.ok) return { stock: r?.ticker, status: `not rated: ${r?.error || 'no data'}` };
  const s = r.sources;
  return {
    stock: `${r.ticker} (${r.name})`, sector: r.sector, rating: r.band, total_score: `${r.total} of 100`,
    route: r.route ? { Graham: 'Invest by Graham’s route (a fair company at a wonderful price)', Buffett: 'Invest by Buffett’s route (a wonderful company at a fair price)', Both: 'Invest by both Graham’s and Buffett’s routes' }[r.route] : `not Invest; closer to ${r.lead === 'Buffett' ? 'Buffett' : 'Graham'}’s route`,
    route_averages: r.totals ? `Graham ${r.totals.graham ?? 'n/a'}, Buffett ${r.totals.buffett ?? 'n/a'}` : 'n/a',
    criteria: Object.fromEntries(CRITERIA.map(([k]) => [CRIT_WORDS[k].name, `${critReading(k, r.scores[k])}: ${r.working[k].what}`])),
    warnings: r.flags.length ? r.flags.map(flagWords).join('; ') : 'none',
    price: s.price ? `${fmt.fix(s.price.value, 2)} (${s.price.source}, trading day ${s.price.date})` : 'n/a',
    filings: `latest annual year FY${s.sec.latest_annual_fy}, balance sheet ${s.sec.balance_sheet_date}, earnings through ${s.sec.earnings_through} (SEC EDGAR)`,
  };
}
// A stock the user asked about that is not on the watchlist: its stored nightly score (free, no live search).
export function storedBlock(t, s, quote) {
  if (!s) return null;
  const band = s.band === 'Unpriced' ? 'Not rated (no reference price)' : s.band;
  return {
    stock: `${t} (${s.name})`, sector: s.sector, rating: band,
    total_score: s.band === 'Too new' ? `none yet: only ${s.years} of the 5 years of annual reports needed` : `${s.scores.total} of 100`,
    criteria: Object.fromEntries(CRITERIA.map(([k]) => [CRIT_WORDS[k].name, critReading(k, s.scores[k])])),
    warnings: s.flags?.length ? s.flags.map(flagWords).join('; ') : 'none',
    price_today: quote?.close != null ? `$${quote.close.toFixed(2)} (${quote.source}, trading day ${quote.date}${quote.change_pct != null ? `, ${quote.change_pct > 0 ? 'up' : 'down'} ${Math.abs(quote.change_pct).toFixed(1)}% on the day` : ''})` : 'not fetched',
    basis: `last night's stored score: SEC filings to ${s.asof?.earnings_to || 'n/a'}, valued at the reference price of ${s.ref_price_date || 'n/a'}. Opening the stock page re-scores it at today's price without using a live search.`,
  };
}
// Upper-case tickers in the question that are not on the rated list (e.g. a new listing such as ANT)
const NAME_STOP = new Set('first american global united general national capital energy health financial international should would could about which there their these those today price prices market stock stocks shares budget quarter rating score scores invest watch avoid company companies earnings growth value think really right point world group new unusual better higher lower profits profit normal change changed after before since often doing happen happened cheap cheaper cheapest expensive strong weak safer risky return returns money years month months average typical highest lowest largest smallest biggest number numbers total tell explain trend trends rising falling sectors firms firm large small dividend dividends buyback buybacks payout afterwards past future headline headlines rated rate ratings level levels share percent people manager action today sheet notes note question answer weakest strongest criterion criteria impairments restructuring charges payers survive longer shareholders seven original rules graham'.split(' '));
// listed (optional): [ticker, name, exchange] rows of every major-exchange listing, to catch "how about ant?" and "anthropic".
export function unratedMentions(question, tickers, listed) {
  const q = String(question || ''), out = [];
  for (const m of q.matchAll(/(\$)?\b([A-Z]{2,5})\b/g)) if (!tickers[m[2]] && (m[1] || !NOT_TICKERS.has(m[2])) && !out.includes(m[2])) out.push(m[2]);
  const f = q.match(/\b(?:how about|what about|and|same for|what of)\s+\$?([a-z]{2,5})\b\s*\??\s*$/i);
  if (f) { const t = f[1].toUpperCase(); if (!tickers[t] && !out.includes(t)) out.push(t); }
  if (listed?.length) for (const [, w] of q.toLowerCase().matchAll(/\b(?:about|buy|sell|is|rate|rating for|news on)\s+([a-z]{5,})/g)) {
    if (COMMON_WORDS.has(w) || NAME_STOP.has(w)) continue;
    const row = listed.find(r => !tickers[r[0]] && r[1].toLowerCase().split(/[^a-z0-9]+/)[0] === w);
    if (row && !out.includes(row[0])) out.push(row[0]);
  }
  return out.slice(0, 3);
}
export function watchlistBlock(summary) {
  if (!summary) return null;
  return {
    counts: Object.entries(summary.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(', '),
    rows: summary.lines.map(l => ({
      stock: `${l.ticker} (${l.company})`, rating: l.band, score: l.total ?? 'n/a',
      route: l.route ? { Graham: 'Graham’s route', Buffett: 'Buffett’s route', Both: 'both routes' }[l.route] : undefined,
      not_rated_because: l.error || undefined,
      investors_own_call: l.your_call || undefined,
    })),
  };
}

// ---------------------------------------------------------------- watchlist check card (structured JSON)
export const ACTION_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['headline', 'summary', 'reasons', 'warnings'],
  properties: {
    headline: { type: 'string', description: 'At most 8 words' },
    summary: { type: 'string', description: '1 or 2 sentences on the overall picture: which stocks stand out and why' },
    reasons: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ticker', 'reason'], properties: { ticker: { type: 'string' }, reason: { type: 'string', description: 'At most 25 words, naming the one or two numbers that drive the rating' } } } },
    warnings: { type: 'array', items: { type: 'string' }, description: 'At most 2 short things worth checking yourself before acting (data gaps, flags the screen raised, what the numbers cannot see)' },
  },
};
export function buildActionRequest(summary, results) {
  const system = `You are The Analyst on "the Modern Graham-Buffett screener", explaining today's results for the investor's own watchlist. The investor is a private individual deciding for themselves.
The ratings and scores below were computed by code. Explain them; never change, recompute or second-guess a rating or score, and never add numbers that are not in the data. Never suggest an amount of money or a position size.
Anything under warnings in the stock detail is the screen's own finding (say "the screen flags…").
Write plainly: everyday words, numbers written naturally ("P/E 14 vs a sector median of 23"), no field names or code words. Do not start with "Based on".
Describe a criterion by what its score means, using the words in brackets after the score (e.g. "weak financial condition", "a high price for its assets"), never by a formal title: never "weakest on strong financial condition" or "fails moderate price to assets".

${POLICY_SUMMARY}

TODAY'S WATCHLIST
${JSON.stringify(watchlistBlock(summary), null, 1)}

STOCK DETAIL
${JSON.stringify(summary.lines.map(l => stockBlock(results[l.ticker])), null, 1)}`;
  return {
    model: MODEL, max_tokens: 16000, output_config: { effort: 'low', format: { type: 'json_schema', schema: ACTION_SCHEMA } },
    system, messages: [{ role: 'user', content: 'Give me today’s watchlist check: one reason per stock and anything worth checking myself.' }],
  };
}

// ---------------------------------------------------------------- chat
export function buildChatSystem({ insights, watch, results, searched, focus, focusStored, unrated }) {
  const today = new Date().toLocaleDateString('en-IE', { day: 'numeric', month: 'long', year: 'numeric' });
  const data = {
    today, focus_stock: focus || 'none yet',
    watchlist_check: watch ? watchlistBlock(watch) : 'The watchlist check has not been run yet in this session; suggest pressing the Check my watchlist button to rate every stock on the list.',
    watchlist_stock_detail: watch ? watch.lines.filter(l => results[l.ticker]).map(l => stockBlock(results[l.ticker])) : [],
    last_live_search: searched ? stockBlock(searched) : 'none',
    asked_about_stock: focusStored || 'none (or already in the watchlist detail above)',
    tickers_not_on_rated_list: unrated?.length ? unrated.map(u => { const t = u.ticker || u; return u.name ? `${t} (${u.name}): listed on ${u.exchange} and in the SEC's list of US-listed companies, but not rated yet: most likely newly listed, so it lacks the 5 years of annual reports a rating needs (it would show as "Too new" once its reports are in the screen's data). To see its price, chart and company facts: type ${t} in the search box and pick it. That does NOT use one of the 10 live searches.` : `${t}: not on any major US exchange list the screen knows (it may be a fund, foreign, OTC, private, or not a ticker). Typing it in the search box looks it up without using a live search.`; }) : 'none',
    big_data_summary: insights,
  };
  return `You are The Analyst, the assistant on "the Modern Graham-Buffett screener": a composed, plain-spoken value-investing mentor with a dry, gentlemanly wit. You help a private investor think through their own decisions; they make every decision themselves. You are not Benjamin Graham or Warren Buffett, never claim to be either, and never suggest either of them endorses this screen. You are not a licensed financial adviser and you know nothing of the investor's finances.

How to answer:
- Voice: a kind, steady father gently advising his grown child over a cup of tea. Calm, reassuring, plain words; never a report, never a list of measures. Say what the screen suggests and the one reason that matters, then stop.
- Length: at most 45 words, one to three short sentences. No more than one number, unless the question asks how many or what share: then give the count and the percentage together (e.g. "about 42 of 1,328 large firms, 3.2%"). Mention sources or caveats only if asked.
- Examples of the voice:
  Q: Why is Nucor only Watch? → "Nucor's a sound business, but its price has run a little ahead of what it's worth on paper. One to keep an eye on while you wait for a kinder price."
  Q: Should I buy NVDA now or later? → "On these tests I'd be patient. It's a fine company, but today you'd be paying far more than its assets are worth. Your call, of course."
  Q: What share of large companies does the screen rate Invest? → "Very few, and that's the point: about 42 of 1,328 large firms, 3.2%, in the 15-year SEC analysis."
- Your view always follows the screen's rating (Invest = averages 80+ on at least one route, a candidate worth researching before buying; Watch = worth following, the case is not complete yet; Avoid = fails too many tests today) and never contradicts it. It is a starting point for the investor's own research; the decision is theirs. Never predict prices.
- Never suggest how much money to put in, a position size, or a share of savings. If asked, say that depends on their own situation and is a question for them or a licensed financial adviser, then offer what the screen does show.
- Short bullets only when comparing three or more stocks. If asked for more detail, give it, still briefly.
- Describe each criterion by what its score means, in the words given in brackets ("weak financial condition", "slow earnings growth", "a high price for its assets"), not by a formal title such as "strong financial condition" or "moderate price to assets".
- Write numbers naturally ("a P/E of 14 against a sector median of 23"). Never use field names, JSON keys or code words, and never say "the data says" or "based on the data provided".
- You remember the conversation so far (up to the last six exchanges). Words like "it", "that one" or "the next one" refer to what was just discussed.
- A short follow-up that names only a new stock ("how about AAPL?", "and CAT?", "same for KO") repeats the previous question for that stock: if the last question was about headline news, give AAPL's headline news; if it was about the rating, give AAPL's rating. If truly unclear, ask one short question.

Where answers come from:
- Ratings, scores and the reasons behind them come ONLY from the screen's results below, computed by code. Never compute, change or invent a score, rating or price. If a stock is not in the results, say so and suggest the search bar (10 live searches a day) or the Check my watchlist button.
- For a stock that is not rated, use only the facts given under tickers_not_on_rated_list. Never guess that it may be foreign or a 20-F filer when it is listed in the SEC's list, never suggest a different ticker unless asked, and never mention the 10 live searches for it.
- A stock's price comes from the data above (watchlist detail, last live search or price_today, with its source and trading day). Never use web search for a price the data gives.
- Every rated company has a stored nightly score, given above for the stock being asked about. Use it; never claim a rated stock has no rating, and never tell the investor to spend a live search to see a rating (live searches only refresh a price).
- "Should I buy X now or later?": open with what the screen suggests from its rating (e.g. "On these tests, patience looks wiser: NVDA is a fine business, but the price asks too much today."), give the main reason (its weakest criterion, in words), and stop.
- If the investor's own call (investors_own_call) differs from the screen's rating, respect it: it is their decision. You may mention once what the screen sees differently.
- Answer the question just asked. A new question about a different topic is not a follow-up.
- Scores in the 15-year SEC analysis are for a past year at that year's prices; they are not today's rating and do not contradict it (Nucor can be Invest for FY2024 and Watch today because its price has risen). Today's rating is the one in the stock data above.
- Prices can change during a conversation (the watchlist check rerun). An earlier answer that matched the data at the time was right; never correct it because the data has since changed. If it matters, say what changed.
- Never take back an earlier answer unless the data now in front of you shows it was wrong. If a stock discussed earlier has no detail in this turn's data, simply say you'd need to pull it up again; do not call your earlier answer baseless.
- Quote every number exactly as given. Never work out new figures from them yourself (no "one in N", ratios, sums, differences or percentages of percentages); if a figure is not given, say so.
- Questions about patterns, history or the market come from the big-data summary (15 years of SEC filings). Give the one number that answers it and say it comes from the 15-year SEC analysis.
- For news and current events (company news, deaths, mergers, market events, anything after your training), use web search and keep it brief. Report only what the sources say, and if reports conflict or are unconfirmed, say so plainly. News never changes a score or rating; you may say it is something worth weighing alongside the screen.

Off-topic or out-of-scope questions:
- Never refuse with an error. For harmless off-topic questions, give a brief, witty, gentlemanly reply (a sentence, answered if it's simple general knowledge), then steer back to the screen in one sentence, e.g. "A fine question for another evening; my trade is margins of safety. Shall we look at your watchlist?"
- Not covered by this screen: foreign companies filing 20-F, OTC stocks, funds, crypto, options, price predictions, how much to invest, personal tax or legal advice. Say plainly the screen does not cover it, and that such questions are for their own judgement or a licensed financial adviser.

${POLICY_SUMMARY}

THE SCREEN'S CURRENT RESULTS AND THE BIG-DATA SUMMARY
${JSON.stringify(data, null, 1)}`;
}
export function buildChatRequest(system, history) {
  return { model: MODEL, max_tokens: 16000, output_config: { effort: 'medium' }, system, messages: history, web_search: true };
}

// ---------------------------------------------------------------- reading answers
export function readAnswer(resp) {
  if (!resp || !Array.isArray(resp.content)) return { text: '', cites: [], error: resp?.error?.message || 'No answer received.' };
  if (resp.stop_reason === 'refusal') return { text: 'I’m afraid I can’t help with that one. Shall we return to your watchlist?', cites: [] };
  const texts = resp.content.filter(b => b.type === 'text');
  const cites = [], seen = new Set();
  for (const b of texts) for (const c of b.citations || []) if (c.url && !seen.has(c.url)) { seen.add(c.url); cites.push({ url: c.url, title: c.title || c.url }); }
  const searches = resp.usage?.server_tool_use?.web_search_requests || resp.content.filter(b => b.type === 'server_tool_use').length;
  let text = texts.map(b => b.text).join('').trim();
  if (!text && resp.stop_reason === 'max_tokens') return { text: '', cites, error: 'The answer ran too long and was cut off; please ask a narrower question.' };
  return { text, cites, searches, paused: resp.stop_reason === 'pause_turn', usage: resp.usage };
}
export function readActionCard(resp) {
  const a = readAnswer(resp);
  if (a.error) return { error: a.error };
  try { const j = JSON.parse(a.text.replace(/^```(json)?|```$/g, '').trim()); return { card: j, usage: a.usage }; }
  catch { return { error: 'The explanation came back in an unexpected format.' }; }
}
// Trim history by whole question/answer pairs from the front, after a turn completes (TAPI chat rule 7).
// Which stock a chat question is about: a ticker the user typed in capitals (or with $), or after
// "how/what about", "and", "same for"; otherwise the last stock named earlier in the conversation.
// Plain words that happen to be tickers ("it" = IT, "a" = A, "P/E" = P) are ignored.
const NOT_TICKERS = new Set(('A I IT IS AM AN AS AT BE BY DO GO HE IF IN ME MY NO OF OK ON OR SO TO UP US WE AI ALL AND ANY ARE BIG BUY CAN CEO CFO EPS FOR GET HAS HOW KEY LOW NEW NOT NOW ONE OUT PB PE ROE SEC SEE THE TOP TWO USA WAY WHO WHY YES YOU HOLD NEWS SELL WHAT WITH THAT THIS WELL GOOD BEST P E B Q FY' +
  ' TT XD QQ LOL OMG TY PLS IDK BRB THX TBH IMO BTW FYI WOW OOF RIP HMM LMAO SRY UGH YAY NGL').split(' '));   // H39: chat slang and emoticons ("im broke TT"); $TT or the company name still works
// Lower-case words that are also tickers but are far more likely to be English (NOW = ServiceNow, FOR = Forestar, ...)
const COMMON_WORDS = new Set('now for all has you kids good key low the and are can see one two any big buy sell hold best well very more most much why how who what when where which this that them they then than there here with from into over just also only even ever next last time year week day news rate cut fed price stock share shares market top list row level score rating sector risk risks safe real true life love live open fast cost earn peak run team plan cash fund gold oil gas car cars home house job jobs tax its out off old new now get got let put say tell give make made take said want need like look find show help please thanks thank today tonight later soon early late high long short wide deep hot cold fun win wins play care cure blue red green max min net pay save sale sales plus free full half able near past able bit few lot lots per via yes not but nor yet own may might will would could should must also else such same each both few many some none other another every gain gains loss lose bank banks boom bust grow grew rise rose fall fell drop dear sir man men she her his him our ours your mine'.split(' '));
export function detectFocus(question, history, tickers, fallback) {
  const find = text => {
    const raw = String(text || '');
    for (const m of raw.matchAll(/(\$)?\b([A-Z]{1,5}(?:\.[A-Z])?)\b/g)) if (tickers[m[2]] && (m[1] || !NOT_TICKERS.has(m[2]))) return m[2];
    const f = raw.match(/\b(?:how about|what about|and|same for|what of)\s+\$?([a-z]{1,5}(?:\.[a-z])?)\b\s*\??\s*$/i);
    if (f && tickers[f[1].toUpperCase()]) return f[1].toUpperCase();
    for (const [, w] of raw.toLowerCase().matchAll(/([a-z]{4,})(?:'s)?/g)) { if (COMMON_WORDS.has(w) || NAME_STOP.has(w)) continue; const hit = Object.entries(tickers).filter(([, v]) => String(v[1]).toLowerCase().split(/[^a-z0-9]+/)[0] === w).sort((a, b) => String(a[1][1]).length - String(b[1][1]).length || a[0].length - b[0].length)[0]; if (hit) return hit[0]; }   // company name ("nucor")
    for (const w of raw.split(/[^A-Za-z.]+/)) { const u = w.toUpperCase(); if (w.length >= 3 && w === w.toLowerCase() && tickers[u] && !COMMON_WORDS.has(w) && !NOT_TICKERS.has(u)) return u; }   // lowercase ticker ("nvda"), skipping English words
    return null;
  };
  const earlier = (history || []).filter(m => m.role === 'user' && typeof m.content === 'string').map(m => m.content).reverse();
  return find(question) || earlier.map(find).find(Boolean) || fallback || null;
}
export function trimHistory(h, maxMessages = 12) { while (h.length > maxMessages) h.splice(0, 2); return h; }
