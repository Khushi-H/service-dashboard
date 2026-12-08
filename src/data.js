'use strict';
// Loads and cleans the raw usage file. Never throws on bad rows: every row we
// drop or repair is counted in the returned `quality` report.

const ALIASES = {
  service: ['service', 'service_name', 'servicename', 'name', 'svc', 'app'],
  date: ['date', 'day', 'timestamp', 'ts', 'time', 'recorded_at'],
  requests: ['requests', 'request_count', 'requests_count', 'total_requests', 'calls', 'call_count', 'hits'],
  errors: ['errors', 'error_count', 'errors_count', 'failures', 'failed', 'failed_requests'],
  latency: ['latency_ms', 'p95_latency_ms', 'avg_latency_ms', 'latency', 'p95', 'p95_ms', 'response_time_ms'],
  region: ['region', 'zone', 'location'],
  cost: ['cost', 'cost_usd', 'spend', 'spend_usd'],
};

function pick(row, field) {
  const lower = {};
  for (const k of Object.keys(row)) lower[k.toLowerCase()] = row[k];
  for (const a of ALIASES[field]) if (a in lower) return lower[a];
  return undefined;
}

// Accepts: [ {...} ], { data|records|items|usage|rows: [ ... ] }, or { "svc": [ ... ] }
function extractRows(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    for (const k of ['data', 'records', 'items', 'usage', 'rows', 'services']) {
      if (Array.isArray(raw[k])) return extractRows(raw[k]);
    }
    const rows = [];
    for (const [svc, v] of Object.entries(raw)) {
      if (Array.isArray(v)) for (const r of v) rows.push(r && typeof r === 'object' ? { service: svc, ...r } : r);
    }
    return rows;
  }
  return [];
}

function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.replace(/[,\s]/g, '').replace(/(ms|s|usd|\$)$/i, '');
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

function validDay(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

// Returns 'YYYY-MM-DD' (UTC day) or null. Ambiguous dd/mm vs mm/dd is rejected, not guessed.
function toDay(v) {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = v > 1e12 ? v : v > 1e9 ? v * 1000 : null;
    return ms === null ? null : new Date(ms).toISOString().slice(0, 10);
  }
  if (typeof v !== 'string') return null;
  const s = v.trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[T\s])/);
  if (m) return validDay(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const a = +m[1], b = +m[2], y = +m[3];
    if (a > 12 && b <= 12) return validDay(y, b, a); // unambiguous dd/mm/yyyy
    if (b > 12 && a <= 12) return validDay(y, a, b); // unambiguous mm/dd/yyyy
  }
  return null;
}

function addDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function serviceKey(name) {
  return name.toLowerCase().replace(/[\s_]+/g, '-').replace(/^-+|-+$/g, '');
}

function cleanRecords(raw) {
  const rows = extractRows(raw);
  const counts = {};
  const bump = (code, n = 1) => { counts[code] = (counts[code] || 0) + n; };

  const staged = [];
  const variants = {}; // key -> { original: count }
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) { bump('not_an_object'); continue; }
    const rawName = pick(row, 'service');
    const name = typeof rawName === 'string' ? rawName.trim().replace(/\s+/g, ' ') : '';
    if (!name) { bump('missing_service'); continue; }
    const day = toDay(pick(row, 'date'));
    if (!day) { bump('bad_date'); continue; }
    const requests = toNumber(pick(row, 'requests'));
    if (requests === null || requests < 0) { bump('bad_requests'); continue; }

    let errors = toNumber(pick(row, 'errors'));
    if (errors === null || errors < 0) { errors = null; bump('bad_or_missing_errors'); }
    else if (errors > requests) { errors = null; bump('errors_exceed_requests'); }

    let latency = toNumber(pick(row, 'latency'));
    if (latency === null || latency <= 0) { latency = null; bump('bad_or_missing_latency'); }

    const rawCost = pick(row, 'cost');
    let cost = toNumber(rawCost);
    if (cost !== null && cost < 0) cost = null;
    if (cost === null && rawCost !== undefined && rawCost !== null) bump('bad_cost');
    else if (cost === null) bump('missing_cost');
    const rawRegion = pick(row, 'region');
    const region = typeof rawRegion === 'string' ? rawRegion.trim() : '';
    const key = serviceKey(name);
    (variants[key] = variants[key] || {})[name] = (variants[key][name] || 0) + 1;
    staged.push({ key, orig: name, region, day, requests, errors, latency, cost });
  }

  // One display name per service: the most common spelling.
  const display = {};
  for (const [key, vs] of Object.entries(variants)) {
    const sorted = Object.entries(vs).sort((a, b) => b[1] - a[1]);
    display[key] = sorted[0][0];
    if (sorted.length > 1) bump('service_name_variants_merged', sorted.slice(1).reduce((n, [, c]) => n + c, 0));
  }

  // Duplicates per service+region+day: identical -> drop. Conflicting -> keep the row written with the
  // service's usual spelling (a stray "Payments-API" row is more likely a mislabeled row than the real one);
  // if that doesn't decide it, the later row wins.
  const byKeyDay = new Map();
  for (const r of staged) {
    const id = r.key + '|' + r.region + '|' + r.day;
    const prev = byKeyDay.get(id);
    if (prev) {
      const same = prev.requests === r.requests && prev.errors === r.errors && prev.latency === r.latency;
      if (same) bump('duplicate_rows_dropped');
      else {
        bump('conflicting_duplicates_resolved');
        const usual = display[r.key];
        if (prev.orig === usual && r.orig !== usual) continue; // keep prev
      }
    }
    byKeyDay.set(id, r);
  }
  const records = [...byKeyDay.values()]
    .map((r) => ({ service: display[r.key], region: r.region, date: r.day, requests: r.requests, errors: r.errors, latency: r.latency, cost: r.cost }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.service.localeCompare(b.service)));

  // Missing days (reported, never invented).
  const services = [...new Set(records.map((r) => r.service))].sort();
  const minDay = records.length ? records[0].date : null;
  const maxDay = records.length ? records[records.length - 1].date : null;
  const missing = {};
  if (minDay) {
    for (const s of services) {
      const have = new Set(records.filter((r) => r.service === s).map((r) => r.date));
      const gaps = [];
      for (let d = minDay; d <= maxDay; d = addDays(d, 1)) if (!have.has(d)) gaps.push(d);
      if (gaps.length) missing[s] = gaps;
    }
    const total = Object.values(missing).reduce((n, g) => n + g.length, 0);
    if (total) bump('missing_service_days', total);
  }

  const MESSAGES = {
    not_an_object: 'Rows that were not objects were dropped.',
    missing_service: 'Rows with no service name were dropped.',
    bad_date: 'Rows with an unreadable or ambiguous date were dropped.',
    bad_requests: 'Rows with a missing, non-numeric or negative request count were dropped.',
    bad_or_missing_errors: 'Missing or invalid error counts were left blank (excluded from error rate, not treated as zero).',
    errors_exceed_requests: 'Error counts larger than the request count are impossible; they were left blank (excluded from error rate) rather than guessed.',
    bad_or_missing_latency: 'Missing, zero or negative latency values were left blank (excluded from averages).',
    service_name_variants_merged: 'Rows whose service name differed only by case, spacing or _/- were merged into one service.',
    duplicate_rows_dropped: 'Exact duplicate rows were dropped.',
    conflicting_duplicates_resolved: 'Same service and day appeared twice with different values. Kept the row using the usual spelling of the name (else the later one). The dropped row may be another service mislabeled: check the source.',
    bad_cost: 'Negative or non-numeric cost values were left blank (excluded from cost totals).',
    missing_cost: 'Rows with no cost value (excluded from cost totals).',
    missing_service_days: 'Service/day combinations with no data. Not filled in; totals for those services may be understated.',
  };
  const issues = Object.entries(counts).map(([code, count]) => ({ code, count, message: MESSAGES[code] || code }));

  return {
    records,
    quality: {
      rowsRead: rows.length,
      rowsKept: records.length,
      issues,
      services,
      firstDay: minDay,
      lastDay: maxDay,
      missingDays: missing,
    },
  };
}

function loadFile(path) {
  const fs = require('node:fs');
  return cleanRecords(JSON.parse(fs.readFileSync(path, 'utf8')));
}

module.exports = { cleanRecords, loadFile, toNumber, toDay, addDays, extractRows };
