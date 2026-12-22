// Offline tests for the Worker relay: fake KV, fake upstreams (SEC, Alpha Vantage, Sheet, Anthropic). No keys.
import worker from '../worker/src/index.mjs';
const ORIGIN = 'https://example.github.io';
const kv = new Map();
const env = {
  ALLOWED_ORIGIN: ORIGIN, SHEET_WATCHLIST_CSV: 'https://sheet.test/watch.csv',
  ALPHA_VANTAGE_KEY: 'test-av', SEC_USER_AGENT: 'test agent', ANTHROPIC_API_KEY: 'test-anthropic',
  BUDGET: { get: async (k, t) => kv.has(k) ? (t === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null, put: async (k, v) => kv.set(k, v) },
};
const calls = { av: 0, sec: [], anthropic: [] };
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith('https://sheet.test')) return new Response('ticker,company,notes\nNUE,Nucor,\nKO,"Coca-Cola, Inc",x\n');
  if (u.includes('finnhub.io')) { calls.fh = (calls.fh || 0) + 1; return init?.headers?.['X-Finnhub-Token'] === 'test-fh' && !u.includes('test-fh') ? Response.json({ c: 161.2, d: 1.75, dp: 1.0975, pc: 159.45, t: 1764633600 }) : new Response('{}', { status: 401 }); }
  if (u.includes('alphavantage')) { calls.av++; return Response.json({ 'Global Quote': { '05. price': '161.20', '07. latest trading day': '2026-12-01', '08. previous close': '159.45', '09. change': '1.75', '10. change percent': '1.0975%' } }); }
  if (u.includes('data.sec.gov')) { calls.sec.push(init.headers?.['User-Agent']); return Response.json({ cik: 73309, facts: {} }); }
  if (u.includes('api.anthropic.com')) { calls.anthropic.push(JSON.parse(init.body)); return Response.json({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }); }
  throw new Error('unexpected fetch ' + u);
};
const req = (path, opts = {}) => worker.fetch(new Request('https://w.test' + path, { headers: { Origin: opts.origin ?? ORIGIN, 'CF-Connecting-IP': '1.2.3.4', ...(opts.headers || {}) }, method: opts.method || 'GET', body: opts.body }), env);
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${m}`); };

ok((await req('/status', { origin: 'https://evil.test' })).status === 403, 'other origins are refused (403)');
const st = await (await req('/status')).json();
ok(st.searches_left === 10 && st.ai_left === 60, `status: ${st.searches_left} searches, ${st.ai_left} AI questions`);
const sec = await req('/sec?cik=73309');
ok(sec.status === 200 && calls.sec[0] === 'test agent' && sec.headers.get('x-fetched-at'), 'SEC relay sends the contact User-Agent and a fetched-at time');
ok((await req('/sec?cik=abc')).status === 400, 'SEC relay rejects a non-numeric CIK');

// searches: 10 per day, the 11th is refused without calling the price service
let last;
for (let i = 0; i < 10; i++) last = await req('/quote?symbol=MSFT&mode=search');
ok(last.status === 200 && last.headers.get('x-searches-left') === '0', 'ten live searches work and the counter reaches 0');
const avBefore = calls.av, eleventh = await req('/quote?symbol=MSFT&mode=search');
ok(eleventh.status === 429 && calls.av === avBefore, '11th search refused (429) without spending a price call');

// watchlist: Sheet tickers only, fetched once per day then cached
kv.clear(); calls.av = 0;
const w1 = await (await req('/quote?symbol=NUE&mode=watch')).json(), w2 = await (await req('/quote?symbol=NUE&mode=watch')).json();
ok(!w1.cached && w2.cached && calls.av === 1 && w1.change_pct === 1.0975, 'watchlist price: live once, then cached for the day (1 price call)');
ok((await (await req('/quote?symbol=KO&mode=watch')).json()).close === 161.2, 'quoted company name with a comma does not break the Sheet ticker check');
ok((await req('/quote?symbol=TSLA&mode=watch')).status === 403, 'a stock not on the Sheet cannot use the watchlist allowance');
ok((await (await req('/status')).json()).searches_left === 10, 'watchlist prices do not use the 10 searches');
await req('/quote?symbol=SPY&mode=spy'); await req('/quote?symbol=SPY&mode=spy');
ok(calls.av === 3, 'SPY cached for the day');

// AI: model allowlist, web search injected by the Worker, 60/hour limit
ok((await req('/ask', { method: 'POST', body: JSON.stringify({ model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }] }) })).status === 400, 'only Haiku 5.5 is allowed');
const a1 = await req('/ask', { method: 'POST', body: JSON.stringify({ model: 'claude-haiku-5-5', system: 'S', messages: [{ role: 'user', content: 'news?' }], web_search: true, tools: [{ type: 'bash' }] }) });
const sent = calls.anthropic.at(-1);
ok(a1.status === 200 && sent.tools?.length === 1 && sent.tools[0].type === 'web_search_20250305' && sent.tools[0].max_uses === 2, 'web search added by the Worker (max 2 uses); page-supplied tools ignored');
for (let i = 0; i < 59; i++) await req('/ask', { method: 'POST', body: JSON.stringify({ model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'q' }] }) });
ok((await req('/ask', { method: 'POST', body: JSON.stringify({ model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'q' }] }) })).status === 429, '61st AI question in the hour refused (429)');
// Finnhub (preferred when its key is set): key goes in a header, never in the URL
kv.clear(); env.FINNHUB_KEY = 'test-fh'; const avNow = calls.av;
const fh = await (await req('/quote?symbol=NUE&mode=watch')).json();
ok(fh.close === 161.2 && fh.change_pct === 1.0975 && fh.prev_close === 159.45 && fh.source === 'Finnhub quote' && calls.fh === 1 && calls.av === avNow, 'Finnhub used when FINNHUB_KEY is set (key in header, Alpha Vantage untouched)');
const m1 = await req('/quote?symbol=TSLA&mode=mine'), m2 = await req('/quote?symbol=TSLA&mode=mine');
ok(m1.status === 200 && (await m2.json()).cached && (await (await req('/status')).json()).searches_left === 10, 'browser-added stock: priced once, cached, no search used');
ok((await req('/quote?symbol=bad!!&mode=mine')).status === 400, 'mine mode rejects an invalid ticker');
{ const d = new Date().toISOString().slice(0, 10); kv.set('fh:' + d, '250');   // searches/look-ups have used everything outside the watchlist reserve
  const blocked = await req('/quote?symbol=AMZN&mode=mine'), watch = await req('/quote?symbol=KO&mode=watch');
  ok(blocked.status >= 400 && watch.status === 200 && (await watch.json()).close === 161.2, 'watchlist reserve: at 250 Finnhub calls added stocks are refused but watchlist prices still load');
  kv.delete('fh:' + d); }
// price history (Twelve Data): key in the Authorization header only; daily cached for the day; errors mapped
ok((await req('/history?symbol=NUE&kind=daily')).status === 503, 'history without TWELVE_DATA_KEY says it is not set up (503)');
env.TWELVE_DATA_KEY = 'test-td'; calls.td = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (!u.includes('twelvedata.com')) return realFetch(url, init);
  calls.td.push({ u, auth: init.headers?.Authorization });
  if (u.includes('symbol=NOPE')) return Response.json({ code: 404, message: 'not found', status: 'error' });
  const intra = u.includes('interval=5min');
  return Response.json({ meta: { symbol: 'NUE', exchange_timezone: 'America/New_York' }, status: 'ok',
    values: intra ? [{ datetime: '2026-12-02 09:30:00', close: '160.10' }, { datetime: '2026-12-02 09:35:00', close: '160.40' }] : [{ datetime: '2026-11-30', close: '158.00' }, { datetime: '2026-12-01', close: '161.20' }] });
};
const h1 = await (await req('/history?symbol=NUE&kind=daily')).json(), h2 = await (await req('/history?symbol=NUE&kind=daily')).json();
ok(h1.points.length === 2 && h1.points[1][1] === 161.2 && !h1.cached && h2.cached && calls.td.length === 1, 'daily history: compact [date, close] points, fetched once then cached');
ok(calls.td[0].auth === 'apikey test-td' && !calls.td[0].u.includes('test-td') && calls.td[0].u.includes('order=asc'), 'Twelve Data key sent in the header, never in the URL');
const hi = await (await req('/history?symbol=NUE&kind=intraday')).json();
ok(hi.kind === 'intraday' && hi.points[0][0] === '2026-12-02 09:30:00' && calls.td.at(-1).u.includes('interval=5min'), 'intraday history uses 5-minute closes');
ok((await req('/history?symbol=NOPE&kind=daily')).status === 404, 'unknown stock: friendly 404');
ok((await req('/history?symbol=NUE&kind=weekly')).status === 400, 'only daily, intraday or max are accepted');
const hm = await (await req('/history?symbol=NUE&kind=max')).json();
ok(hm.kind === 'max' && hm.points.length === 2 && calls.td.at(-1).u.includes('interval=1week') && calls.td.at(-1).u.includes('outputsize=5000'), 'MAX uses weekly closes, as far back as available');
// Stocks the screen does not rate: look-up and company profile (Finnhub), no live search used, cached for the day
{ const before = globalThis.fetch; calls.lk = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('finnhub.io/api/v1/search')) { calls.lk.push({ u, tok: init.headers?.['X-Finnhub-Token'] }); return Response.json({ count: u.includes('anthropic') ? 0 : 1, result: u.includes('anthropic') ? [] : [{ symbol: 'TSM', description: 'TAIWAN SEMICONDUCTOR-SP ADR', type: 'ADR' }] }); }
    if (u.includes('finnhub.io/api/v1/stock/profile2')) { calls.lk.push({ u, tok: init.headers?.['X-Finnhub-Token'] }); return Response.json({ name: 'Taiwan Semiconductor', country: 'TW', exchange: 'NEW YORK STOCK EXCHANGE, INC.', ipo: '1997-10-09', finnhubIndustry: 'Semiconductors', marketCapitalization: 1000000 }); }
    return before(url, init);
  };
  const left0 = (await (await req('/status')).json()).searches_left;
  const l1 = await (await req('/lookup?q=taiwan%20semi')).json(), l2 = await (await req('/lookup?q=Taiwan%20Semi')).json();
  ok(l1.results[0].symbol === 'TSM' && l1.results[0].type === 'ADR' && l2.cached && calls.lk.length === 1, 'look-up finds a stock outside the rated list, then is cached for the day');
  ok(calls.lk[0].tok === 'test-fh' && !calls.lk[0].u.includes('test-fh') && calls.lk[0].u.includes('exchange=US'), 'look-up key in the header, US stocks only');
  ok((await (await req('/lookup?q=anthropic')).json()).results.length === 0, 'a private company (no shares) returns no results');
  const p = await (await req('/profile?symbol=TSM')).json();
  ok(p.found && p.country === 'TW' && p.ipo === '1997-10-09' && p.market_cap_usd === 1e12, 'profile: country, listing date, size in dollars');
  ok((await (await req('/status')).json()).searches_left === left0, 'look-ups and profiles do not use the 10 live searches');
  ok((await req('/lookup?q=%3Cscript%3E')).status === 400 && (await req('/profile?symbol=bad!!')).status === 400, 'look-up rejects odd input');
  globalThis.fetch = before; }

// Every major-exchange US listing (SEC daily ticker file), for searching new listings; fetched once a day
{ const before = globalThis.fetch; let n = 0, ua = null;
  globalThis.fetch = async (url, init = {}) => String(url).includes('company_tickers_exchange') ? (n++, ua = init.headers?.['User-Agent'], Response.json({ fields: ['cik', 'name', 'ticker', 'exchange'], data: [[1, 'Newco Inc', 'NEWC', 'Nasdaq'], [2, 'Otc Thing', 'OTCX', 'OTC'], [3, 'Big Corp', 'BIG', 'NYSE']] })) : before(url, init);
  const a = await (await req('/listed')).json(), b = await (await req('/listed')).json();
  ok(a.rows.length === 2 && a.rows[0][0] === 'NEWC' && !a.rows.some(r => r[0] === 'OTCX') && b.cached && n === 1 && ua === 'test agent', 'listed: NYSE/Nasdaq/Cboe tickers from the SEC file (contact sent), OTC dropped, fetched once a day');
  globalThis.fetch = before; }

// A11: Treasury 10-year yield parsed by column name (the column moves between years)
{ const { parseTreasuryCsv } = await import('../worker/src/index.mjs');
  const y26 = parseTreasuryCsv('Date,"1 Mo","1.5 Month","2 Mo","3 Mo","4 Mo","6 Mo","1 Yr","2 Yr","3 Yr","5 Yr","7 Yr","10 Yr","20 Yr","30 Yr"\n12/21/2026,4.1,4.1,4.1,4.1,4.1,4.1,4.1,4.1,4.1,4.5,4.8,5.02,5.3,5.2\n');
  ok(y26?.y10 === 0.0502 && y26.date === '2026-12-21', 'A11: 2026 Treasury header (extra columns) parsed by name');
  const y20 = parseTreasuryCsv('Date,"1 Mo","2 Mo","3 Mo","6 Mo","1 Yr","2 Yr","3 Yr","5 Yr","7 Yr","10 Yr","20 Yr","30 Yr"\n12/31/2020,0.08,0.09,0.09,0.09,0.1,0.13,0.17,0.36,0.65,0.93,1.45,1.65\n');
  ok(y20?.y10 === 0.0093, 'A11: 2020 Treasury header parsed by name');
  ok(parseTreasuryCsv('nonsense') === null && parseTreasuryCsv('') === null, 'A11: bad Treasury file gives null, not a crash'); }

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
