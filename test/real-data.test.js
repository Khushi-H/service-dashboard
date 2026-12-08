'use strict';
// Runs the whole pipeline on the real dataset shipped in data/service-usage.json.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadFile } = require('../src/data');
const { summarize } = require('../src/analytics');

const { records, quality } = loadFile(path.join(__dirname, '..', 'data', 'service-usage.json'));
const issue = (c) => (quality.issues.find((i) => i.code === c) || {}).count || 0;

test('real file: 8 services over 30 days, bad rows handled', () => {
  assert.equal(quality.services.length, 8);
  assert.equal(quality.firstDay, '2026-10-01');
  assert.equal(quality.lastDay, '2026-10-30');
  assert.equal(issue('duplicate_rows_dropped'), 1);        // payments-api 10-12 twice
  assert.equal(issue('bad_cost'), 1);                       // search 10-09 cost -130.28
  assert.equal(issue('bad_or_missing_latency'), 2);         // two null p95_ms
  assert.equal(records.filter((r) => r.service === 'payments-api' && r.date === '2026-10-12').length, 1);
});

test('real file: mislabeled "Payments-API" row must not overwrite the real payments-api row', () => {
  const p = records.find((r) => r.service === 'payments-api' && r.date === '2026-10-19');
  assert.equal(p.requests, 95398);
  assert.deepEqual(quality.missingDays, { 'web-gateway': ['2026-10-19'] }); // reported, not invented
  assert.equal(issue('conflicting_duplicates_resolved'), 1);
});

test('real file: negative cost is excluded from totals', () => {
  const s = summarize(records, quality, { service: 'search' });
  assert.ok(s.services[0].cost > 0);
  assert.ok(!records.some((r) => r.cost !== null && r.cost < 0));
});

test('real file: search is called out as getting worse, others are not', () => {
  const s = summarize(records, quality);
  const search = s.services.find((x) => x.name === 'search');
  assert.equal(search.status, 'worsening');
  assert.equal(s.services[0].name, 'search', 'search listed first');
  assert.deepEqual(s.kpis.needAttention.names, ['search']);
  assert.ok(search.recentErrorRate > 2 * search.priorErrorRate);
  assert.ok(s.insights.some((i) => /search is getting worse/.test(i.text)));
});
