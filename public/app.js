'use strict';
// All text is inserted via textContent / DOM nodes (service names come from data).
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v; else if (k === 'on') for (const [e, f] of Object.entries(v)) n.addEventListener(e, f);
    else n.setAttribute(k, v);
  }
  for (const c of kids) n.append(c);
  return n;
};
const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, text) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text !== undefined) n.textContent = text;
  return n;
};
const pct = (x, d = 1) => (x === null || x === undefined ? 'n/a' : (x * 100).toFixed(d) + '%');
const ms = (x) => (x === null || x === undefined ? 'n/a' : Math.round(x) + ' ms');
const num = (x) => x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : x >= 1e3 ? (x / 1e3).toFixed(0) + 'k' : String(x);

let debounce;
function params() {
  const p = new URLSearchParams();
  for (const k of ['q', 'service', 'from', 'to']) if ($(k).value) p.set(k, $(k).value);
  return p;
}

async function load(keepServiceList = true) {
  $('error').hidden = true;
  try {
    const res = await fetch('/api/summary?' + params());
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);
    render(data, keepServiceList);
  } catch (e) {
    $('error').textContent = 'Could not load data: ' + e.message;
    $('error').hidden = false;
  }
}

function render(d, keepServiceList) {
  if (!keepServiceList || $('service').options.length === 1) {
    const cur = $('service').value;
    for (const s of d.quality.services) $('service').append(el('option', { value: s }, s));
    $('service').value = cur;
  }
  const r = d.range;
  $('from').min = $('to').min = r.availableFrom || '';
  $('from').max = $('to').max = r.availableTo || '';
  $('subtitle').textContent = r.to
    ? `${r.from} to ${r.to} · ${d.services.length} service${d.services.length === 1 ? '' : 's'} shown` + (d.kpis.totalCost ? ` · $${Math.round(d.kpis.totalCost).toLocaleString()} spend` : '')
    : 'No data for these filters';
  const b = $('banner');
  b.hidden = !d.source.sample;
  b.textContent = 'Showing built-in SAMPLE data. Put the real file at data/service-usage.json and restart.';

  renderKpis(d);
  $('insights').replaceChildren(...d.insights.map((i) => el('li', { class: i.level }, i.text)));
  renderTable(d);
  $('chart-err').replaceChildren(lineChart(d.daily.map((x) => x.date), d.daily.map((x) => x.errorRate), (v) => pct(v)));
  $('chart-lat').replaceChildren(lineChart(d.daily.map((x) => x.date), d.daily.map((x) => x.latency), (v) => Math.round(v)));
  renderQuality(d.quality);
}

function delta(cur, prev, fmt, higherIsBad = true) {
  if (cur === null || prev === null || prev === undefined) return el('span', {}, 'no prior week to compare');
  const diff = cur - prev;
  if (Math.abs(diff) < 1e-9) return el('span', {}, 'flat vs prior 7d');
  const bad = higherIsBad ? diff > 0 : diff < 0;
  return el('span', { class: bad ? 'bad' : 'good' }, `${diff > 0 ? '▲' : '▼'} ${fmt(Math.abs(diff))} vs prior 7d (was ${fmt(prev, true)})`);
}

function renderKpis(d) {
  const k = d.kpis;
  const w = d.range.comparisonAvailable ? 'Last 7 days' : 'Whole range';
  const cards = [
    el('div', { class: 'kpi' },
      el('div', { class: 'label' }, `Error rate · ${w}`),
      el('div', { class: 'value' }, pct(k.errorRate.value)),
      el('div', { class: 'sub' }, delta(k.errorRate.value, k.errorRate.previous, (v, abs) => (abs ? pct(v) : (v * 100).toFixed(1) + ' pts')))),
    el('div', { class: 'kpi' },
      el('div', { class: 'label' }, 'Services needing attention'),
      el('div', { class: 'value ' + (k.needAttention.count ? 'bad' : 'good') }, `${k.needAttention.count} of ${k.needAttention.total}`),
      el('div', { class: 'sub' }, k.needAttention.names.length ? k.needAttention.names.join(', ') : 'None critical or worsening')),
    el('div', { class: 'kpi' },
      el('div', { class: 'label' }, `Latency · ${w}`),
      el('div', { class: 'value' }, ms(k.latency.value)),
      el('div', { class: 'sub' }, delta(k.latency.value, k.latency.previous, (v) => Math.round(v) + ' ms'))),
  ];
  $('kpis').replaceChildren(...cards);
}

function renderTable(d) {
  const body = document.querySelector('#services tbody');
  if (!d.services.length) {
    body.replaceChildren(el('tr', {}, el('td', { colspan: 8, class: 'empty' }, 'No services match these filters.')));
    return;
  }
  body.replaceChildren(...d.services.map((s) => {
    const trend = s.priorErrorRate !== null && s.recentErrorRate !== null
      ? `${pct(s.priorErrorRate)} → ${pct(s.recentErrorRate)}` : 'n/a';
    const title = s.missingDays ? `${s.missingDays} days missing` : '';
    return el('tr', { title, on: { click: () => { $('service').value = s.name; load(); } } },
      el('td', {}, s.name + (s.missingDays ? ' ⚠' : ''), s.region ? el('div', { class: 'muted small' }, s.region) : ''),
      el('td', {}, el('span', { class: 'pill ' + s.status }, s.status)),
      el('td', { class: 'num' }, pct(s.errorRate)),
      el('td', { class: 'num' }, trend),
      el('td', { class: 'num' }, ms(s.latency)),
      el('td', { class: 'num' }, num(s.requests)),
      el('td', { class: 'num' }, s.cost ? '$' + Math.round(s.cost).toLocaleString() : 'n/a'),
      el('td', {}, spark(s.spark)));
  }));
}

function spark(values) {
  const w = 110, h = 24, pts = values.filter((v) => v !== null);
  const s = svg('svg', { width: w, height: h, viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': 'daily error rate' });
  if (pts.length < 2) return s;
  const max = Math.max(...pts) || 1;
  const x = (i) => (i / (values.length - 1)) * (w - 2) + 1;
  const y = (v) => h - 2 - (v / max) * (h - 4);
  let path = '', pen = false;
  values.forEach((v, i) => { if (v === null) { pen = false; return; } path += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
  s.append(svg('path', { d: path, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 1.5 }));
  return s;
}

function lineChart(labels, values, fmt) {
  const W = 520, H = 200, L = 46, R = 8, T = 10, B = 22;
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'img' });
  const pts = values.filter((v) => v !== null);
  if (pts.length < 2) { s.append(svg('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }, 'Not enough data')); return s; }
  const max = Math.max(...pts), min = 0;
  const x = (i) => L + (i / (values.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - min) / ((max - min) || 1)) * (H - T - B);
  for (const f of [0, 0.5, 1]) {
    const v = min + f * (max - min);
    s.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--line)' }));
    s.append(svg('text', { x: L - 4, y: y(v) + 3, 'text-anchor': 'end' }, String(fmt(v))));
  }
  let path = '', pen = false;
  values.forEach((v, i) => { if (v === null) { pen = false; return; } path += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
  s.append(svg('path', { d: path, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2 }));
  s.append(svg('text', { x: L, y: H - 6 }, labels[0]));
  s.append(svg('text', { x: W - R, y: H - 6, 'text-anchor': 'end' }, labels[labels.length - 1]));
  return s;
}

function renderQuality(q) {
  const kids = [el('p', { class: 'muted' }, `${q.rowsRead} rows read, ${q.rowsKept} kept (${q.firstDay} to ${q.lastDay}). Nothing is silently invented: gaps stay gaps.`)];
  if (!q.issues.length) kids.push(el('p', {}, 'No problems found.'));
  else kids.push(el('table', {},
    el('thead', {}, el('tr', {}, el('th', {}, 'What'), el('th', { class: 'num' }, 'Count'))),
    el('tbody', {}, ...q.issues.map((i) => el('tr', {}, el('td', {}, i.message), el('td', { class: 'num' }, String(i.count)))))));
  $('quality-body').replaceChildren(...kids);
}

$('service').addEventListener('change', () => load());
$('from').addEventListener('change', () => load());
$('to').addEventListener('change', () => load());
$('q').addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(() => load(), 200); });
$('reset-filters').addEventListener('click', () => { $('filters').reset(); load(); });
$('filters').addEventListener('submit', (e) => e.preventDefault());
load(false);