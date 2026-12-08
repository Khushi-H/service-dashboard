'use strict';
// Builds a deliberately messy 30-day, 8-service sample so the app runs without the real file.
// Deterministic (seeded). Usage: npm run generate-sample
const fs = require('node:fs');
const path = require('node:path');

let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const services = [
  ['auth', 120000, 0.004, 90], ['payments', 60000, 0.012, 220], ['search', 200000, 0.006, 140],
  ['notifications', 80000, 0.01, 110], ['catalog', 150000, 0.003, 70], ['checkout', 50000, 0.015, 260],
  ['reports', 20000, 0.02, 800], ['gateway', 300000, 0.002, 40],
];
const END = Date.UTC(2026, 11, 7); // 2026-12-07
const rows = [];
for (const [name, base, err, lat] of services) {
  for (let i = 29; i >= 0; i--) {
    const d = new Date(END - i * 86400000);
    let requests = Math.round(base * (0.85 + rnd() * 0.3));
    let rate = err * (0.7 + rnd() * 0.6);
    let latency = Math.round(lat * (0.9 + rnd() * 0.2));
    if (name === 'payments' && i < 7) { rate += 0.025 * ((7 - i) / 7) + 0.01; latency += 90; } // getting worse
    if (name === 'reports' && i < 5) rate += 0.04;                                              // critical lately
    rows.push({ service: name, date: d.toISOString().slice(0, 10), requests, errors: Math.round(requests * rate), latency_ms: latency });
  }
}
// Rough edges
const find = (s, date) => rows.find((r) => r.service === s && r.date === date);
rows.filter((r) => r.service === 'search' && r.date < '2026-11-20').forEach((r, i) => { if (i % 3 === 0) r.service = 'Search '; else if (i % 3 === 1) r.service = 'SEARCH'; });
rows.push({ ...find('auth', '2026-12-01') });                                   // exact duplicate
rows.push({ ...find('catalog', '2026-12-02'), requests: 99999, errors: 10 });    // conflicting duplicate
find('gateway', '2026-11-15').requests = '312,450';                              // numeric string
find('gateway', '2026-11-16').latency_ms = -1;                                   // sentinel latency
find('notifications', '2026-11-20').errors = null;                               // missing errors
find('checkout', '2026-11-21').errors = 999999;                                  // errors > requests
find('auth', '2026-11-22').date = '2026/11/22';                                  // alt date format
find('catalog', '2026-11-23').date = '31-11-2026';                               // impossible date
rows.splice(rows.indexOf(find('reports', '2026-11-12')), 1);                     // missing days
rows.splice(rows.indexOf(find('reports', '2026-11-13')), 1);
rows.splice(rows.indexOf(find('reports', '2026-11-14')), 1);
rows.push({ service: '', date: '2026-12-03', requests: 5, errors: 0, latency_ms: 10 }); // no service

fs.writeFileSync(path.join(__dirname, '..', 'data', 'sample-service-usage.json'), JSON.stringify(rows, null, 1));
console.log('wrote data/sample-service-usage.json with', rows.length, 'rows');
