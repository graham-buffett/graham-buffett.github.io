// Local preview: page on http://localhost:8787 (?worker=http://localhost:8788&sheet=sample),
// the REAL Worker code on :8788 with fake upstreams (SEC from the local zip, fixed test prices,
// the sample Sheet, a canned AI answer). No keys, no internet. Run: node test/dev_server.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openZip } from '../pipeline/lib/zip.mjs';
import worker from '../worker/src/index.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const zip = openZip(path.join(ROOT, 'companyfacts.zip'));
const byName = new Map(zip.entries.map(e => [e.name, e]));
const PRICES = { NUE: [161.2, 1.1], CAT: [402.75, 0.4], MSFT: [468.1, -0.7], AAPL: [231.4, -1.3], KO: [70.05, 0.2], JNJ: [158.3, -0.3], XOM: [117.85, 0.9], PG: [168.6, -0.1], TGT: [129.9, -2.4], CVX: [151.15, 0.6], SPY: [604.2, 0.3] };
fs.mkdirSync(path.join(ROOT, 'data/test'), { recursive: true });

// Stubbed upstreams for the Worker under test (only inside this local process).
const stubFetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes('company_tickers_exchange')) return Response.json({ fields: ['cik', 'name', 'ticker', 'exchange'], data: [[1, 'NEWCO HOLDINGS INC', 'NEWCO', 'Nasdaq'], [2, 'CoreWeave, Inc.', 'CRWV', 'Nasdaq'], [3, 'Some Otc Co', 'SOTC', 'OTC'], [4, 'Anthropic, PBC', 'ANT', 'Nasdaq']] });   // STUB SEC ticker list
  if (u.includes('data.sec.gov')) { const e = byName.get(u.match(/(CIK\d{10}\.json)/)[1]); return e ? new Response(zip.readEntry(e)) : new Response('{}', { status: 404 }); }
  if (u.includes('alphavantage')) {
    const s = new URL(u).searchParams.get('symbol'); const [p, c] = PRICES[s] || [100, 0];
    return Response.json({ 'Global Quote': { '05. price': String(p), '07. latest trading day': '2026-12-01', '08. previous close': String(p / (1 + c / 100)), '09. change': '0', '10. change percent': c + '%' } });
  }
  if (u.includes('twelvedata.com')) {   // STUB price history: a deterministic random walk ending at the stub price
    const q = new URL(u).searchParams, [p] = PRICES[q.get('symbol')] || [100, 0], intra = q.get('interval') === '5min', n = intra ? 390 : 1260;
    let seed = [...q.get('symbol')].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    const v = [p]; for (let i = 1; i < n; i++) v.unshift(v[0] / (1 + (intra ? 0 : 0.0004) + (rnd() - 0.5) * (intra ? 0.004 : 0.03)));
    const values = v.map((c, i) => { const d = new Date(Date.UTC(2026, 11, 1)); if (intra) { const day = 4 - Math.floor((n - 1 - i) / 78), k = (n - 1 - i) % 78; d.setUTCDate(d.getUTCDate() - (4 - day)); return { datetime: d.toISOString().slice(0, 10) + ' ' + String(9 + Math.floor((30 + (77 - k) * 5) / 60)).padStart(2, '0') + ':' + String((30 + (77 - k) * 5) % 60).padStart(2, '0') + ':00', close: c.toFixed(2) }; } d.setUTCDate(d.getUTCDate() - Math.round((n - 1 - i) * 1.45)); return { datetime: d.toISOString().slice(0, 10), close: c.toFixed(2) }; });
    return Response.json({ meta: { symbol: q.get('symbol'), exchange_timezone: 'America/New_York' }, values, status: 'ok' });
  }
  if (u.includes('finnhub.io/api/v1/search')) {   // STUB look-up: a foreign ADR, a fund, a new listing; nothing for private names
    const q = new URL(u).searchParams.get('q').toLowerCase();
    const all = [{ symbol: 'TSM', description: 'TAIWAN SEMICONDUCTOR-SP ADR', type: 'ADR' }, { symbol: 'VOO', description: 'VANGUARD S&P 500 ETF', type: 'ETP' }, { symbol: 'NEWCO', description: 'NEWCO HOLDINGS INC', type: 'Common Stock' }, { symbol: 'NUE', description: 'NUCOR CORP', type: 'Common Stock' }];
    return Response.json({ result: all.filter(r => (r.symbol + ' ' + r.description).toLowerCase().includes(q)) });
  }
  if (u.includes('finnhub.io/api/v1/stock/profile2')) {
    const s = new URL(u).searchParams.get('symbol');
    const P = { TSM: { name: 'Taiwan Semiconductor Manufacturing', country: 'TW', exchange: 'NEW YORK STOCK EXCHANGE, INC.', ipo: '1997-10-09', finnhubIndustry: 'Semiconductors', marketCapitalization: 1150000, weburl: 'https://www.tsmc.com' },
      NEWCO: { name: 'Newco Holdings Inc', country: 'US', exchange: 'NASDAQ NMS - GLOBAL MARKET', ipo: '2026-10-15', finnhubIndustry: 'Technology', marketCapitalization: 8200 }, VOO: {}, NUE: { name: 'Nucor Corp', country: 'US', exchange: 'NEW YORK STOCK EXCHANGE, INC.', ipo: '1972-01-01', finnhubIndustry: 'Metals & Mining', marketCapitalization: 37000, weburl: 'https://www.nucor.com/' } };
    return Response.json(P[s] || {});
  }
  if (u.includes('finnhub.io/api/v1/quote')) { const s = new URL(u).searchParams.get('symbol'); const [p, c] = PRICES[s] || [100, 0]; return Response.json({ c: p, d: p * c / 100, dp: c, pc: p / (1 + c / 100), t: 1764633600 }); }
  if (u.startsWith('http://localhost:8787/')) return new Response(fs.readFileSync(path.join(ROOT, new URL(u).pathname)));
  if (u.includes('api.anthropic.com')) {
    fs.writeFileSync(path.join(ROOT, 'data/test/last_ask.json'), init.body);
    // Stub answers shaped like the real API (labelled STUB so a screenshot can never pass for a real answer)
    const b = JSON.parse(init.body);
    let content;
    if (b.output_config?.format) content = [{ type: 'text', text: JSON.stringify({ headline: 'STUB: one buy, nine to watch or avoid', summary: 'STUB answer. Nucor is the only stock clearing the Invest bar today, so it takes its full 25% cap and the rest of the budget stays unallocated.', reasons: [{ ticker: 'NUE', reason: 'STUB: clears all seven bars; P/E 14 against a sector median of 24.' }], approve: 'Approve: NUE $250,000 (STUB)', warnings: ['STUB: JNJ note says hold.'] }) }];
    else if (b.tools?.length) content = [{ type: 'server_tool_use', name: 'web_search', input: { query: 'stub' } }, { type: 'web_search_tool_result', content: [] }, { type: 'text', text: 'STUB answer with a web source: this is where a cited news answer appears.', citations: [{ url: 'https://example.com/news', title: 'Example source (stub)' }] }];
    else content = [{ type: 'text', text: 'STUB answer: a two-sentence explanation of this stock’s rating appears here.' }];
    return new Response(JSON.stringify({ content, stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { 'content-type': 'application/json' } });
  }
  if (u.includes('home.treasury.gov')) return new Response('Date,"1 Mo","10 Yr","30 Yr"\n12/21/2026,4.10,5.02,5.20\n12/18/2026,4.10,4.99,5.18\n');   // STUB 10-year Treasury (A11)
  throw new Error('dev server: unexpected fetch ' + u);
};
globalThis.fetch = stubFetch;

const kv = new Map();
const env = {
  ALLOWED_ORIGIN: 'http://localhost:8787', SHEET_WATCHLIST_CSV: 'http://localhost:8787/data/sample/watchlist.csv',
  ALPHA_VANTAGE_KEY: 'dev', FINNHUB_KEY: 'dev', SEC_USER_AGENT: 'dev', ANTHROPIC_API_KEY: 'dev', TWELVE_DATA_KEY: 'dev',
  BUDGET: { get: async (k, t) => kv.has(k) ? (t === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null, put: async (k, v) => kv.set(k, v) },
};
const MIME = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.csv': 'text/csv', '.png': 'image/png', '.svg': 'image/svg+xml' };

http.createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const p = path.join(ROOT, pathname === '/' ? 'index.html' : pathname);
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}).listen(8787);

http.createServer(async (req, res) => {
  const body = req.method === 'POST' ? await new Promise(r => { let b = ''; req.on('data', d => b += d).on('end', () => r(b)); }) : undefined;
  const r = await worker.fetch(new Request('http://localhost:8788' + req.url, { method: req.method, headers: { ...req.headers, 'CF-Connecting-IP': '127.0.0.1' }, body }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()));
}).listen(8788);

console.log('page  http://localhost:8787/?worker=http://localhost:8788&sheet=sample');
