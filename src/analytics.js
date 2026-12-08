'use strict';
const { addDays } = require('./data');

const WINDOW_DAYS = 7;
const ERR_CRITICAL = 0.05;
const ERR_WATCH = 0.02;

function agg(rows) {
  const a = { requests: 0, errors: 0, errReqs: 0, latW: 0, latReqs: 0, cost: 0, days: new Set() };
  for (const r of rows) {
    a.requests += r.requests;
    a.days.add(r.date);
    if (r.errors !== null) { a.errors += r.errors; a.errReqs += r.requests; }
    if (r.latency !== null) { a.latW += r.latency * r.requests; a.latReqs += r.requests; }
    if (r.cost !== null) a.cost += r.cost;
  }
  return {
    requests: a.requests,
    days: a.days.size,
    errorRate: a.errReqs > 0 ? a.errors / a.errReqs : null,
    latency: a.latReqs > 0 ? a.latW / a.latReqs : null,
    cost: a.cost,
  };
}

function filterRecords(records, { service, from, to, q } = {}) {
  const needle = q ? String(q).trim().toLowerCase() : '';
  return records.filter(
    (r) =>
      (!service || r.service === service) &&
      (!from || r.date >= from) &&
      (!to || r.date <= to) &&
      (!needle || r.service.toLowerCase().includes(needle))
  );
}

function classify(overall, recent, prior) {
  const cur = recent && recent.errorRate !== null ? recent : overall;
  const reasons = [];
  let worsening = false;
  if (recent && prior) {
    if (recent.errorRate !== null && prior.errorRate !== null &&
        recent.errorRate - prior.errorRate >= 0.01 && recent.errorRate >= prior.errorRate * 1.25) {
      worsening = true;
      reasons.push(`error rate ${pct(prior.errorRate)} -> ${pct(recent.errorRate)}`);
    }
    if (recent.latency !== null && prior.latency !== null &&
        recent.latency >= prior.latency * 1.2 && recent.latency - prior.latency >= 50) {
      worsening = true;
      reasons.push(`latency ${Math.round(prior.latency)}ms -> ${Math.round(recent.latency)}ms`);
    }
  }
  let status = 'healthy';
  if (cur.errorRate !== null && cur.errorRate >= ERR_CRITICAL) status = 'critical';
  else if (worsening) status = 'worsening';
  else if (cur.errorRate !== null && cur.errorRate >= ERR_WATCH) status = 'watch';
  return { status, reasons };
}

const pct = (x) => (x === null ? 'n/a' : (x * 100).toFixed(1) + '%');
const SEVERITY = { critical: 0, worsening: 1, watch: 2, healthy: 3 };

function summarize(records, quality, filters = {}) {
  const rows = filterRecords(records, filters);
  const days = [...new Set(rows.map((r) => r.date))].sort();
  const lastDay = days[days.length - 1] || null;
  const recentFrom = lastDay ? addDays(lastDay, -(WINDOW_DAYS - 1)) : null;
  const priorFrom = lastDay ? addDays(lastDay, -(2 * WINDOW_DAYS - 1)) : null;
  const inRecent = (r) => r.date >= recentFrom;
  const inPrior = (r) => r.date >= priorFrom && r.date < recentFrom;
  const hasPrior = lastDay && days[0] <= addDays(recentFrom, -1);

  const names = [...new Set(rows.map((r) => r.service))].sort();
  const services = names.map((name) => {
    const own = rows.filter((r) => r.service === name);
    const overall = agg(own);
    const recent = agg(own.filter(inRecent));
    const prior = hasPrior ? agg(own.filter(inPrior)) : null;
    const { status, reasons } = classify(overall, recent.days ? recent : null, prior && prior.days ? prior : null);
    const byDay = new Map(own.map((r) => [r.date, r]));
    const spark = days.map((d) => {
      const r = byDay.get(d);
      return r && r.errors !== null && r.requests > 0 ? r.errors / r.requests : null;
    });
    const missing = (quality.missingDays[name] || []).filter(
      (d) => (!filters.from || d >= filters.from) && (!filters.to || d <= filters.to)
    );
    return {
      name, status, reasons, spark,
      region: [...new Set(own.map((r) => r.region).filter(Boolean))].join(', '),
      requests: overall.requests,
      cost: overall.cost,
      errorRate: overall.errorRate,
      latency: overall.latency,
      recentErrorRate: recent.days ? recent.errorRate : null,
      priorErrorRate: prior && prior.days ? prior.errorRate : null,
      recentLatency: recent.days ? recent.latency : null,
      priorLatency: prior && prior.days ? prior.latency : null,
      daysWithData: overall.days,
      missingDays: missing.length,
    };
  }).sort((a, b) => SEVERITY[a.status] - SEVERITY[b.status] || (b.errorRate ?? 0) - (a.errorRate ?? 0));

  const overall = agg(rows);
  const recent = agg(rows.filter(inRecent));
  const prior = hasPrior ? agg(rows.filter(inPrior)) : null;
  const attention = services.filter((s) => s.status === 'critical' || s.status === 'worsening');

  const daily = days.map((d) => {
    const a = agg(rows.filter((r) => r.date === d));
    return { date: d, requests: a.requests, errorRate: a.errorRate, latency: a.latency };
  });

  const insights = [];
  for (const s of services.filter((x) => x.status === 'critical')) {
    insights.push({ level: 'critical', text: `${s.name} is at ${pct(s.recentErrorRate ?? s.errorRate)} errors, above the ${pct(ERR_CRITICAL)} line.` });
  }
  for (const s of services.filter((x) => x.status === 'worsening')) {
    insights.push({ level: 'warn', text: `${s.name} is getting worse (last ${WINDOW_DAYS}d vs the ${WINDOW_DAYS}d before): ${s.reasons.join(', ')}.` });
  }
  for (const s of services.filter((x) => x.missingDays >= 3)) {
    insights.push({ level: 'info', text: `${s.name} has ${s.missingDays} days with no data, so its totals may be understated.` });
  }
  if (!insights.length && rows.length) insights.push({ level: 'ok', text: 'Nothing stands out. No service is critical or trending worse.' });

  return {
    range: {
      from: days[0] || null, to: lastDay,
      availableFrom: quality.firstDay, availableTo: quality.lastDay,
      windowDays: WINDOW_DAYS, comparisonAvailable: Boolean(prior && prior.days),
    },
    kpis: {
      errorRate: { value: recent.days ? recent.errorRate : overall.errorRate, previous: prior && prior.days ? prior.errorRate : null },
      latency: { value: recent.days ? recent.latency : overall.latency, previous: prior && prior.days ? prior.latency : null },
      needAttention: { count: attention.length, total: services.length, names: attention.map((s) => s.name) },
      totalRequests: overall.requests,
      totalCost: overall.cost,
    },
    services, daily, days, insights,
  };
}

module.exports = { summarize, filterRecords, classify, ERR_CRITICAL, ERR_WATCH, WINDOW_DAYS };
