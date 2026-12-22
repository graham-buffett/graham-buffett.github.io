// Cloudflare Worker for the Graham-Buffett screener. It holds every key server-side and only RELAYS data;
// the page does the scoring (free plan: 10 ms CPU per request, scoring needs 20-50 ms).
//   GET  /status                       -> live searches left today, AI questions left this hour
//   GET  /sec?cik=73309                -> SEC companyfacts JSON, fetched now with the contact User-Agent
//   GET  /quote?symbol=NUE&mode=search -> live price; uses 1 of the 10 daily live searches
//   GET  /quote?symbol=NUE&mode=watch  -> watchlist price: first request of the day fetches live, then cached for the day
//   GET  /quote?symbol=XOM&mode=mine   -> a stock the visitor added in their browser: cached for the day, 60 new ones a day in total
//   GET  /quote?symbol=SPY&mode=spy    -> SPY for market scaling, plus the 10-year Treasury yield (A11), both cached for the day
//   GET  /history?symbol=NUE&kind=daily|intraday|max -> closing prices for the stock-page chart (Twelve Data):
//        daily = about 5 years of daily closes and max = weekly closes as far back as available (both cached for the UTC day);
//        intraday = last 5 trading days of 5-minute closes, cached 10 min
//   GET  /lookup?q=anthropic           -> any US-listed stock by name or ticker (Finnhub symbol search), cached for the day; no live search used
//   GET  /profile?symbol=CRWV          -> company basics (exchange, country, listing date, industry, size) for stocks the screen does not rate
//   POST /ask                          -> Anthropic Messages API (Haiku 5.5 only, optional web search, 20/hour/visitor)
// Secrets (set in the Cloudflare dashboard, never in this file): ANTHROPIC_API_KEY, TWELVE_DATA_KEY (price history), FINNHUB_KEY (prices; Alpha Vantage
// via ALPHA_VANTAGE_KEY is the fallback, but it refuses requests from Cloudflare's shared servers, F13), SEC_USER_AGENT.
// Vars (wrangler.toml): ALLOWED_ORIGIN, SHEET_WATCHLIST_CSV. KV binding: BUDGET.

export const DAILY_SEARCH_LIMIT = 10;
export const DAILY_AV_LIMIT = 24;          // Alpha Vantage free tier ~25/day; keep 1 spare
export const DAILY_FINNHUB_LIMIT = 300;
export const WATCHLIST_RESERVE = 50;     // Finnhub calls only the Sheet watchlist and SPY may use: searches and look-ups stop at 250, so they can never block Today's action
export const DAILY_MINE_LIMIT = 60;        // uncached prices for stocks visitors add in their own browser    // Finnhub free tier is 60/minute; this only bounds a runaway day
export const DAILY_LOOKUP_LIMIT = 150;    // Finnhub symbol searches + company profiles for stocks the screen does not rate
export const DAILY_HISTORY_LIMIT = 700;   // Twelve Data free plan: 800 credits a day, 8 a minute; keep 100 spare
const HOURLY_AI_LIMIT = 60;               // per visitor; raised from 20 (Victor's feedback: the marker must not be cut off)
const ALLOWED_MODELS = ['claude-haiku-5-5'];
const MAX_TOKENS = 16000;
const MAX_BODY_BYTES = 200_000;
const WEB_SEARCH_MAX_USES = 2;

const today = () => new Date().toISOString().slice(0, 10);   // UTC day
const hourKey = () => Math.floor(Date.now() / 3_600_000);

function cors(env, origin) {
  return {
    'Access-Control-Allow-Origin': origin && origin === env.ALLOWED_ORIGIN ? origin : 'null',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Expose-Headers': 'x-searches-left, x-ai-left, x-fetched-at',
    'Access-Control-Max-Age': '86400', 'Vary': 'Origin',
  };
}
const json = (env, origin, body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...cors(env, origin), ...extra } });

async function counter(env, key) { return +(await env.BUDGET.get(key)) || 0; }
async function bump(env, key, ttl) { const n = (await counter(env, key)) + 1; await env.BUDGET.put(key, String(n), { expirationTtl: ttl }); return n; }
export async function searchesLeft(env) { return Math.max(0, DAILY_SEARCH_LIMIT - await counter(env, 'searches:' + today())); }

async function finnhub(env, symbol, reserved = false) {
  if (await counter(env, 'fh:' + today()) >= DAILY_FINNHUB_LIMIT - (reserved ? 0 : WATCHLIST_RESERVE)) throw new Error("Today's price allowance is used up; prices refresh after 00:00 UTC.");
  await bump(env, 'fh:' + today(), 2 * 86400);
  const r = await fetch(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}`, { headers: { 'X-Finnhub-Token': env.FINNHUB_KEY } });
  if (r.status === 429) throw new Error('The price service is busy; please try again in a minute.');
  if (!r.ok) throw new Error(`Price service returned HTTP ${r.status}`);
  const q = await r.json();
  if (!q || !(q.c > 0)) throw new Error(`No price found for ${symbol}.`);
  return {
    symbol, close: +q.c, date: q.t ? new Date(q.t * 1000).toISOString().slice(0, 10) : today(), prev_close: +q.pc || null,
    change: +q.d || 0, change_pct: +q.dp || 0, source: 'Finnhub quote', fetched_at: new Date().toISOString(),
  };
}
const priceQuote = (env, symbol, reserved = false) => env.FINNHUB_KEY ? finnhub(env, symbol, reserved) : alphaVantage(env, symbol);
async function alphaVantage(env, symbol) {
  if (!env.ALPHA_VANTAGE_KEY) throw new Error('The price service key has not been set up yet.');
  if (await counter(env, 'av:' + today()) >= DAILY_AV_LIMIT) throw new Error("Today's price allowance is used up; prices refresh after 00:00 UTC.");
  await bump(env, 'av:' + today(), 2 * 86400);
  const r = await fetch(`https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${encodeURIComponent(symbol)}&apikey=${env.ALPHA_VANTAGE_KEY}`);
  if (!r.ok) throw new Error(`Price service returned HTTP ${r.status}`);
  const j = await r.json(), q = j['Global Quote'];
  if (!q || !q['05. price']) { const msg = String(j.Note || j.Information || j['Error Message'] || '').replaceAll(env.ALPHA_VANTAGE_KEY, '***'); throw new Error(!msg ? `No price found for ${symbol}.` : /per day|rate limit|requests/i.test(msg) ? 'Price service limit reached for today (Alpha Vantage free tier: 25 a day).' : 'Price service said: ' + msg.slice(0, 160)); }
  return {
    symbol, close: +q['05. price'], date: q['07. latest trading day'], prev_close: +q['08. previous close'] || null,
    change: +q['09. change'] || 0, change_pct: parseFloat(q['10. change percent']) || 0,
    source: 'Alpha Vantage GLOBAL_QUOTE', fetched_at: new Date().toISOString(),
  };
}

let sheetCache = { at: 0, tickers: null };
async function sheetTickers(env) {             // which symbols may use the daily watchlist allowance
  if (sheetCache.tickers && Date.now() - sheetCache.at < 300e3) return sheetCache.tickers;
  const r = await fetch(env.SHEET_WATCHLIST_CSV, { redirect: 'follow' });
  if (!r.ok) throw new Error(`Sheet returned HTTP ${r.status}`);
  const lines = (await r.text()).split(/\r?\n/);
  const head = lines[0].split(',').map(s => s.trim().replace(/^"|"$/g, ''));
  const i = head.indexOf('ticker');
  const set = new Set(lines.slice(1, 11).map(l => (l.split(',')[i] || '').replace(/"/g, '').trim().toUpperCase()).filter(Boolean));
  sheetCache = { at: Date.now(), tickers: set };
  return set;
}

// A11: 10-year US Treasury par yield from the Treasury's public daily file (no key), cached for the UTC day.
// Parsed by column name ("10 Yr"): the file's columns change between years.
export function parseTreasuryCsv(text) {
  const lines = String(text || '').trim().split(/\r?\n/); if (lines.length < 2) return null;
  const head = lines[0].split(',').map(s => s.trim().replace(/^"|"$/g, '')); const i = head.indexOf('10 Yr');
  if (i < 0) return null;
  for (const l of lines.slice(1)) {   // newest first
    const a = l.split(','), v = parseFloat(a[i]), m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((a[0] || '').trim());
    if (m && isFinite(v) && v > 0) return { y10: +(v / 100).toFixed(5), date: `${m[3]}-${m[1]}-${m[2]}`, source: 'U.S. Treasury daily par yield curve' };
  }
  return null;
}
async function treasury10y(env) {
  const key = 'ust10:' + today();
  const hit = await env.BUDGET.get(key, 'json'); if (hit) return hit;
  const y = +today().slice(0, 4);
  for (const yr of [y, y - 1]) {
    try {
      const r = await fetch(`https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${yr}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${yr}&page&_format=csv`, { headers: { 'User-Agent': 'Mozilla/5.0 (Graham-Buffett screener)' } });
      if (!r.ok) continue;
      const v = parseTreasuryCsv(await r.text());
      if (v) { await env.BUDGET.put(key, JSON.stringify(v), { expirationTtl: 2 * 86400 }); return v; }
    } catch {}
  }
  return null;
}

async function quote(env, symbol, mode) {
  if (mode === 'search') {
    const key = 'searches:' + today();
    if (await counter(env, key) >= DAILY_SEARCH_LIMIT) return { status: 429, body: { error: `Today's ${DAILY_SEARCH_LIMIT} live searches are used up. They reset at 00:00 UTC; meanwhile you can see last night's score.` } };
    const q = await priceQuote(env, symbol);               // only count the search once the price arrived
    await bump(env, key, 3 * 86400);
    await env.BUDGET.put(`q:${symbol}:${today()}`, JSON.stringify(q), { expirationTtl: 2 * 86400 });
    return { status: 200, body: { ...q, cached: false } };
  }
  if (mode === 'mine') {
    if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) return { status: 400, body: { error: 'Not a valid ticker.' } };
    const key = `q:${symbol}:${today()}`;
    const hit = await env.BUDGET.get(key, 'json');
    if (hit) return { status: 200, body: { ...hit, cached: true } };
    if (await counter(env, 'mine:' + today()) >= DAILY_MINE_LIMIT) return { status: 429, body: { error: 'Prices for added stocks are used up for today; they return after 00:00 UTC.' } };
    const q = await priceQuote(env, symbol);
    await bump(env, 'mine:' + today(), 2 * 86400);
    await env.BUDGET.put(key, JSON.stringify(q), { expirationTtl: 2 * 86400 });
    return { status: 200, body: { ...q, cached: false } };
  }
  if (mode === 'watch' || mode === 'spy') {
    if (mode === 'spy' && symbol !== 'SPY') return { status: 400, body: { error: 'spy mode is for SPY only' } };
    if (mode === 'watch' && !(await sheetTickers(env)).has(symbol)) return { status: 403, body: { error: `${symbol} is not on the watchlist Sheet; use the search bar for other stocks.` } };
    const key = `q:${symbol}:${today()}`;
    const ust = mode === 'spy' ? { treasury: await treasury10y(env) } : {};   // A11: SPY response also carries the 10-year Treasury yield
    const hit = await env.BUDGET.get(key, 'json');
    if (hit) return { status: 200, body: { ...hit, ...ust, cached: true } };
    const q = await priceQuote(env, symbol, true);         // may use the watchlist reserve
    await env.BUDGET.put(key, JSON.stringify(q), { expirationTtl: 2 * 86400 });
    return { status: 200, body: { ...q, ...ust, cached: false } };
  }
  return { status: 400, body: { error: 'mode must be search, watch, mine or spy' } };
}

// Price history for the stock-page chart. Keeps only [time, close] pairs so the page gets a small reply.
export async function history(env, symbol, kind) {
  if (!env.TWELVE_DATA_KEY) return { status: 503, body: { error: 'Price history has not been set up yet.' } };
  const intraday = kind === 'intraday';
  const slot = intraday ? Math.floor(Date.now() / 600_000) : today();
  const key = `h:${kind}:${symbol}:${slot}`;
  const hit = await env.BUDGET.get(key, 'json');
  if (hit) return { status: 200, body: { ...hit, cached: true } };
  if (await counter(env, 'td:' + today()) >= DAILY_HISTORY_LIMIT) return { status: 429, body: { error: 'Price charts are used up for today; they return after 00:00 UTC.' } };
  const [interval, outputsize] = { intraday: ['5min', '390'], daily: ['1day', '1260'], max: ['1week', '5000'] }[kind];
  const q = new URLSearchParams({ symbol, interval, outputsize, order: 'asc', timezone: 'America/New_York' });
  const r = await fetch('https://api.twelvedata.com/time_series?' + q, { headers: { Authorization: 'apikey ' + env.TWELVE_DATA_KEY } });
  await bump(env, 'td:' + today(), 2 * 86400);
  const j = await r.json().catch(() => ({}));
  if (j.status !== 'ok' || !Array.isArray(j.values)) {
    const code = j.code || r.status;
    const msg = code === 429 ? 'The chart service is busy; please try again in a minute.' : code === 404 || code === 400 ? 'No price history for this stock.' : 'The chart service is unavailable just now.';
    return { status: code === 429 ? 429 : code === 404 || code === 400 ? 404 : 502, body: { error: msg } };
  }
  const body = { symbol, kind, tz: j.meta?.exchange_timezone || 'America/New_York', source: 'Twelve Data time_series', fetched_at: new Date().toISOString(),
    points: j.values.map(v => [v.datetime, +v.close]).filter(p => p[1] > 0) };
  await env.BUDGET.put(key, JSON.stringify(body), { expirationTtl: intraday ? 900 : 2 * 86400 });
  return { status: 200, body: { ...body, cached: false } };
}

// Stocks outside the rated list: find them and describe them. Free Finnhub endpoints, cached for the UTC day.
async function finnhubJson(env, path) {
  if (!env.FINNHUB_KEY) throw new Error('Company look-up has not been set up yet.');
  if (await counter(env, 'lk:' + today()) >= DAILY_LOOKUP_LIMIT || await counter(env, 'fh:' + today()) >= DAILY_FINNHUB_LIMIT - WATCHLIST_RESERVE) throw Object.assign(new Error('Company look-ups are used up for today; they return after 00:00 UTC.'), { status: 429 });
  await bump(env, 'lk:' + today(), 2 * 86400); await bump(env, 'fh:' + today(), 2 * 86400);
  const r = await fetch('https://finnhub.io/api/v1/' + path, { headers: { 'X-Finnhub-Token': env.FINNHUB_KEY } });
  if (r.status === 429) throw Object.assign(new Error('The look-up service is busy; please try again in a minute.'), { status: 429 });
  if (!r.ok) throw new Error(`Look-up service returned HTTP ${r.status}`);
  return r.json();
}
export async function lookup(env, q) {
  const key = `lk:q:${q.toLowerCase()}:${today()}`, hit = await env.BUDGET.get(key, 'json');
  if (hit) return { ...hit, cached: true };
  const j = await finnhubJson(env, 'search?exchange=US&q=' + encodeURIComponent(q));
  const body = { q, results: (j.result || []).filter(r => /^[A-Z][A-Z0-9.-]{0,9}$/.test(r.symbol || '')).slice(0, 8).map(r => ({ symbol: r.symbol, name: r.description || r.symbol, type: r.type || '' })), source: 'Finnhub symbol search' };
  await env.BUDGET.put(key, JSON.stringify(body), { expirationTtl: 2 * 86400 });
  return { ...body, cached: false };
}
export async function profile(env, symbol) {
  const key = `lk:p:${symbol}:${today()}`, hit = await env.BUDGET.get(key, 'json');
  if (hit) return { ...hit, cached: true };
  const p = await finnhubJson(env, 'stock/profile2?symbol=' + encodeURIComponent(symbol));
  const body = { symbol, found: !!p?.name, name: p?.name || null, exchange: p?.exchange || null, country: p?.country || null, ipo: p?.ipo || null,
    industry: p?.finnhubIndustry || null, market_cap_usd: p?.marketCapitalization ? p.marketCapitalization * 1e6 : null, weburl: p?.weburl || null, source: 'Finnhub company profile' };
  await env.BUDGET.put(key, JSON.stringify(body), { expirationTtl: 2 * 86400 });
  return { ...body, cached: false };
}

// Every company listed on a major US exchange (SEC's daily ticker file), so new listings are searchable the
// day the SEC adds them. Fetched with the SEC contact once a day and kept in KV; no Finnhub, no live search.
export async function listed(env) {
  const key = `listed:${today()}`, hit = await env.BUDGET.get(key, 'json');
  if (hit) return { ...hit, cached: true };
  const r = await fetch('https://www.sec.gov/files/company_tickers_exchange.json', { headers: { 'User-Agent': env.SEC_USER_AGENT, 'Accept': 'application/json' } });
  if (!r.ok) { const e = new Error('The SEC ticker list is unavailable right now.'); e.status = 502; throw e; }
  const j = await r.json(), f = j.fields || ['cik', 'name', 'ticker', 'exchange'], at = k => f.indexOf(k);
  const rows = (j.data || []).filter(d => /^(NYSE|Nasdaq|CBOE)$/i.test(d[at('exchange')] || '') && /^[A-Z][A-Z0-9.-]{0,9}$/.test(d[at('ticker')] || ''))
    .map(d => [d[at('ticker')], d[at('name')], d[at('exchange')]]);
  const body = { asof: today(), source: 'SEC company_tickers_exchange.json', rows };
  await env.BUDGET.put(key, JSON.stringify(body), { expirationTtl: 2 * 86400 });
  return { ...body, cached: false };
}

async function ask(env, origin, request) {
  if (!env.ANTHROPIC_API_KEY) return json(env, origin, { error: { message: 'The AI key has not been set up yet.' } }, 503);
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return json(env, origin, { error: { message: 'Request too large.' } }, 413);
  let body; try { body = JSON.parse(raw); } catch { return json(env, origin, { error: { message: 'Invalid JSON.' } }, 400); }
  if (!ALLOWED_MODELS.includes(body.model)) return json(env, origin, { error: { message: `Only ${ALLOWED_MODELS.join(', ')} is allowed.` } }, 400);
  if (!Array.isArray(body.messages) || !body.messages.length) return json(env, origin, { error: { message: 'No messages.' } }, 400);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown', rl = `rl:${ip}:${hourKey()}`;
  const used = await counter(env, rl);
  if (used >= HOURLY_AI_LIMIT) return json(env, origin, { error: { message: `The Analyst has answered ${HOURLY_AI_LIMIT} questions from you this hour; please try again next hour.` } }, 429, { 'x-ai-left': '0' });
  await env.BUDGET.put(rl, String(used + 1), { expirationTtl: 7200 });
  const forward = { model: body.model, max_tokens: Math.min(+body.max_tokens || MAX_TOKENS, MAX_TOKENS), system: body.system, messages: body.messages };
  const effort = body.output_config?.effort;
  if (effort && ['low', 'medium'].includes(effort)) forward.output_config = { effort };
  if (body.output_config?.format) forward.output_config = { ...(forward.output_config || {}), format: body.output_config.format };
  if (body.web_search === true) forward.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: WEB_SEARCH_MAX_USES }];
  const up = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(forward),
  });
  return new Response(up.body, { status: up.status, headers: { 'content-type': up.headers.get('content-type') || 'application/json', 'x-ai-left': String(HOURLY_AI_LIMIT - used - 1), ...cors(env, origin) } });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(env, origin) });
    if (origin !== env.ALLOWED_ORIGIN) return json(env, origin, { error: 'This service only answers its own page.' }, 403);
    try {
      if (url.pathname === '/status' && request.method === 'GET') {
        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        return json(env, origin, { searches_left: await searchesLeft(env), search_limit: DAILY_SEARCH_LIMIT, ai_left: Math.max(0, HOURLY_AI_LIMIT - await counter(env, `rl:${ip}:${hourKey()}`)), ai_limit: HOURLY_AI_LIMIT, day: today() });
      }
      if (url.pathname === '/sec' && request.method === 'GET') {
        const cik = url.searchParams.get('cik') || '';
        if (!/^\d{1,10}$/.test(cik)) return json(env, origin, { error: 'cik must be digits' }, 400);
        if (!env.SEC_USER_AGENT) return json(env, origin, { error: 'The SEC contact has not been set up yet.' }, 503);
        const r = await fetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik.padStart(10, '0')}.json`, { headers: { 'User-Agent': env.SEC_USER_AGENT, 'Accept': 'application/json' }, cf: { cacheTtl: 900 } });
        if (!r.ok) return json(env, origin, { error: `SEC returned HTTP ${r.status}` }, r.status === 404 ? 404 : 502);
        return new Response(r.body, { status: 200, headers: { 'content-type': 'application/json', 'x-fetched-at': new Date().toISOString(), ...cors(env, origin) } });
      }
      if (url.pathname === '/quote' && request.method === 'GET') {
        const symbol = (url.searchParams.get('symbol') || '').toUpperCase();
        if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol)) return json(env, origin, { error: 'bad symbol' }, 400);
        const { status, body } = await quote(env, symbol, url.searchParams.get('mode'));
        return json(env, origin, body, status, { 'x-searches-left': String(await searchesLeft(env)) });
      }
      if (url.pathname === '/history' && request.method === 'GET') {
        const symbol = (url.searchParams.get('symbol') || '').toUpperCase(), kind = url.searchParams.get('kind');
        if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol) || !['daily', 'intraday', 'max'].includes(kind)) return json(env, origin, { error: 'bad symbol or kind' }, 400);
        const { status, body } = await history(env, symbol, kind);
        return json(env, origin, body, status);
      }
      if (url.pathname === '/lookup' && request.method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim();
        if (!/^[A-Za-z0-9][A-Za-z0-9 .&',-]{0,39}$/.test(q)) return json(env, origin, { error: 'Type a company name or ticker (letters and numbers).' }, 400);
        try { return json(env, origin, await lookup(env, q)); } catch (e) { return json(env, origin, { error: e.message }, e.status || 502); }
      }
      if (url.pathname === '/profile' && request.method === 'GET') {
        const symbol = (url.searchParams.get('symbol') || '').toUpperCase();
        if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(symbol)) return json(env, origin, { error: 'bad symbol' }, 400);
        try { return json(env, origin, await profile(env, symbol)); } catch (e) { return json(env, origin, { error: e.message }, e.status || 502); }
      }
      if (url.pathname === '/listed' && request.method === 'GET') {
        if (!env.SEC_USER_AGENT) return json(env, origin, { error: 'The SEC contact has not been set up yet.' }, 503);
        try { return json(env, origin, await listed(env), 200, { 'cache-control': 'public, max-age=3600' }); } catch (e) { return json(env, origin, { error: e.message }, e.status || 502); }
      }
      if (url.pathname === '/ask' && request.method === 'POST') return ask(env, origin, request);
      return json(env, origin, { error: 'Not found.' }, 404);
    } catch (e) {
      return json(env, origin, { error: String(e.message || e) }, 502, { 'x-searches-left': String(await searchesLeft(env).catch(() => '')) });
    }
  },
};
