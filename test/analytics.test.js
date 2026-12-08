'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { cleanRecords, addDays } = require('../src/data');
const { summarize } = require('../src/analytics');
const { createServer } = require('../src/server');

// 20 days: "bad" is fine for 13 days then jumps; "ok" stays flat.
function fixture() {
  const rows = [];
  for (let i = 0; i < 20; i++) {
    const date = addDays('2026-11-18', i);
    rows.push({ service: 'ok', date, requests: 1000, errors: 5, latency_ms: 100 });
    rows.push({ service: 'bad', date, requests: 1000, errors: i >= 13 ? 40 : 10, latency_ms: i >= 13 ? 300 : 100 });
  }
  return cleanRecords(rows);
}

test('flags the worsening service and not the stable one', () => {
  const { records, quality } = fixture();
  const s = summarize(records, quality);
  const bad = s.services.find((x) => x.name === 'bad');
  const ok = s.services.find((x) => x.name === 'ok');
  assert.equal(bad.status, 'worsening');
  assert.match(bad.reasons.join(' '), /error rate/);
  assert.equal(ok.status, 'healthy');
  assert.equal(s.services[0].name, 'bad', 'worst first');
  assert.equal(s.kpis.needAttention.count, 1);
  assert.ok(s.insights.some((i) => /bad is getting worse/.test(i.text)));
});

test('error rate is request-weighted and ignores missing error counts', () => {
  const { records, quality } = cleanRecords([
    { service: 'a', date: '2026-12-01', requests: 100, errors: 10, latency_ms: 10 },
    { service: 'a', date: '2026-12-02', requests: 900, errors: null, latency_ms: 10 },
  ]);
  const s = summarize(records, quality);
  assert.equal(s.services[0].errorRate, 0.1); // not 10/1000
});

test('service, date range and search filters work', () => {
  const { records, quality } = fixture();
  assert.equal(summarize(records, quality, { service: 'ok' }).services.length, 1);
  assert.equal(summarize(records, quality, { q: 'BA' }).services[0].name, 'bad');
  const r = summarize(records, quality, { from: '2026-11-20', to: '2026-11-22' });
  assert.equal(r.days.length, 3);
  assert.equal(r.range.comparisonAvailable, false, 'too short to compare weeks');
  assert.equal(summarize(records, quality, { service: 'nope' }).services.length, 0);
});

test('API serves summary and rejects bad dates', async () => {
  const server = createServer();
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p) => new Promise((resolve, reject) => http.get(base + p, (res) => {
    let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b }));
  }).on('error', reject));
  try {
    const ok = await get('/api/summary');
    assert.equal(ok.status, 200);
    const j = JSON.parse(ok.body);
    assert.ok(j.services.length > 0 && j.kpis && j.quality);
    assert.equal((await get('/api/summary?from=yesterday')).status, 400);
    assert.equal((await get('/')).status, 200);
    assert.equal((await get('/../package.json')).status, 404);
  } finally { server.close(); }
});
