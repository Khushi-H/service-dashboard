'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanRecords, toDay, toNumber } = require('../src/data');

const row = (o = {}) => ({ service: 'auth', date: '2026-12-01', requests: 100, errors: 2, latency_ms: 50, ...o });
const issue = (q, code) => (q.issues.find((i) => i.code === code) || {}).count || 0;

test('toNumber / toDay parse messy values and reject bad ones', () => {
  assert.equal(toNumber('1,234'), 1234);
  assert.equal(toNumber('N/A'), null);
  assert.equal(toNumber(NaN), null);
  assert.equal(toDay('2026/12/01'), '2026-12-01');
  assert.equal(toDay('2026-12-01T10:00:00Z'), '2026-12-01');
  assert.equal(toDay('31-11-2026'), null, 'impossible date');
  assert.equal(toDay('03/04/2026'), null, 'ambiguous dd/mm vs mm/dd is rejected, not guessed');
  assert.equal(toDay('25/12/2026'), '2026-12-25');
});

test('merges service name variants into the most common spelling', () => {
  const { records, quality } = cleanRecords([
    row({ date: '2026-12-01' }), row({ date: '2026-12-02' }),
    row({ service: 'AUTH ', date: '2026-12-03' }), row({ service: 'auth_', date: '2026-12-04' }),
  ]);
  assert.deepEqual([...new Set(records.map((r) => r.service))], ['auth']);
  assert.equal(issue(quality, 'service_name_variants_merged'), 2);
});

test('drops exact duplicates; conflicting duplicates are resolved (usual spelling, else the later row)', () => {
  const { records, quality } = cleanRecords([
    row(), row(), row({ date: '2026-12-02', requests: 10 }), row({ date: '2026-12-02', requests: 20 }),
  ]);
  assert.equal(records.length, 2);
  assert.equal(records.find((r) => r.date === '2026-12-02').requests, 20, 'same spelling: later row wins');
  assert.equal(issue(quality, 'duplicate_rows_dropped'), 1);
  assert.equal(issue(quality, 'conflicting_duplicates_resolved'), 1);
});

test('a stray differently-spelled row does not overwrite the real row for that day', () => {
  // Mirrors the real file: a "Payments-API" row that is really another service's data.
  const { records } = cleanRecords([
    row({ service: 'payments-api', date: '2026-12-01', requests: 100 }),
    row({ service: 'payments-api', date: '2026-12-02', requests: 200 }),
    row({ service: 'payments-api', date: '2026-12-03', requests: 300 }),
    row({ service: 'Payments-API', date: '2026-12-03', requests: 999999 }), // stray, comes later in the file
  ]);
  assert.equal(records.find((r) => r.date === '2026-12-03').requests, 300);
});

test('repairs or drops bad values without treating them as zero', () => {
  const { records, quality } = cleanRecords([
    row({ date: '2026-12-01', requests: '1,000', errors: null }),
    row({ date: '2026-12-02', errors: 500 }),          // errors > requests -> blank
    row({ date: '2026-12-03', latency_ms: -1 }),       // sentinel -> null
    row({ date: '2026-12-04', requests: 'abc' }),      // unusable -> dropped
    row({ date: 'garbage' }),                           // dropped
    row({ service: '' }),                               // dropped
    'not an object',
  ]);
  assert.equal(records.length, 3);
  assert.equal(records[0].requests, 1000);
  assert.equal(records[0].errors, null);
  assert.equal(records[1].errors, null);
  assert.equal(records[2].latency, null);
  assert.equal(issue(quality, 'bad_requests'), 1);
  assert.equal(issue(quality, 'bad_date'), 1);
  assert.equal(issue(quality, 'missing_service'), 1);
  assert.equal(issue(quality, 'not_an_object'), 1);
});

test('reports missing days instead of filling them', () => {
  const { quality } = cleanRecords([
    row({ date: '2026-12-01' }), row({ date: '2026-12-02' }), row({ date: '2026-12-03' }),
    row({ service: 'b', date: '2026-12-01' }), row({ service: 'b', date: '2026-12-03' }),
  ]);
  assert.deepEqual(quality.missingDays, { b: ['2026-12-02'] });
});

test('understands alternative field names and wrapped / keyed shapes', () => {
  const a = cleanRecords({ data: [{ service_name: 'x', day: '2026-12-01', request_count: 5, error_count: 1, p95_latency_ms: 9 }] });
  assert.equal(a.records.length, 1);
  assert.equal(a.records[0].latency, 9);
  const b = cleanRecords({ x: [{ date: '2026-12-01', requests: 5, errors: 0 }] });
  assert.equal(b.records[0].service, 'x');
  assert.equal(cleanRecords(null).records.length, 0);
});
