// Node-only loader for the batch pipeline (file access); the Worker builds the same ctx from fetched data.
import fs from 'node:fs';
import path from 'node:path';
import { readCsv } from './csv.mjs';

export function ff12Mapper(sicText) {
  const ff = []; let cur = null;
  for (const line of sicText.split(/\r?\n/)) {
    const h = line.match(/^\s*(\d+)\s+(\w+)\s+(.*)$/), r = line.match(/^\s+(\d{4})-(\d{4})/);
    if (r && cur) ff.push([+r[1], +r[2], cur]); else if (h) cur = h[2];
  }
  return sicRaw => {
    const sic = +sicRaw || 0;
    if (sic >= 6000 && sic <= 6199) return 'Fin-Banks';
    if (sic >= 6200 && sic <= 6299) return 'Fin-Brokers';
    if (sic >= 6300 && sic <= 6499) return 'Fin-Insurance';
    if (sic >= 6500 && sic <= 6799) return 'Fin-RealEstate';
    if (!sic) return 'Unclassified';
    for (const [a, b, n] of ff) if (sic >= a && sic <= b) return n;
    return 'Other';
  };
}

export function loadData(ROOT, { prices = true } = {}) {
  const D = p => path.join(ROOT, 'data', p);
  const panel = readCsv(D('derived/panel.csv'), true);
  const companies = new Map(readCsv(D('derived/companies.csv')).map(c => [c.cik, c]));
  const P = new Map();
  for (const r of panel) { if (!P.has(r.cik)) P.set(r.cik, new Map()); P.get(r.cik).set(r.fy, r); }
  const latestQ = fs.existsSync(D('derived/latest_quarter.csv')) ? new Map(readCsv(D('derived/latest_quarter.csv'), true).map(r => [r.cik, r])) : new Map();
  const cpi = JSON.parse(fs.readFileSync(D('ref/cpi_annual.json'))).avg;
  const tj = fs.existsSync(D('ref/treasury_10y.json')) ? JSON.parse(fs.readFileSync(D('ref/treasury_10y.json'))) : {}; const treasury = { ...(tj.year_end || {}), reference_price_date: tj.reference_price_date ?? null };   // A11 (B4)
  const pricesFye = new Map(), latest = new Map();
  if (prices && fs.existsSync(D('derived/prices_fye.csv'))) {
    for (const p of readCsv(D('derived/prices_fye.csv'), true)) pricesFye.set(p.cik + ':' + p.fy, p);
    for (const p of readCsv(D('derived/prices_latest.csv'), true)) latest.set(p.cik, p);
  }
  const shockFile = D('results/c235_results.json');
  const shock = fs.existsSync(shockFile) ? JSON.parse(fs.readFileSync(shockFile)).P11_shock.shock_years : JSON.parse(fs.readFileSync(D('app/benchmarks.json'))).shock_years;
  const toSector = ff12Mapper(fs.readFileSync(D('ref/Siccodes12.txt'), 'utf8'));
  const sectorOf = cik => toSector(companies.get(cik)?.sic);
  return { P, companies, latestQ, cpi, treasury, prices: pricesFye, latest, shock, sectorOf };
}
