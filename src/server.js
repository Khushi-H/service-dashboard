'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { loadFile } = require('./data');
const { summarize } = require('./analytics');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const REAL_FILE = process.env.DATA_FILE || path.join(ROOT, 'data', 'service-usage.json');
const SAMPLE_FILE = path.join(ROOT, 'data', 'sample-service-usage.json');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

function pickDataFile() {
  if (fs.existsSync(REAL_FILE)) return { file: REAL_FILE, sample: false };
  return { file: SAMPLE_FILE, sample: true };
}

function createServer() {
  const { file, sample } = pickDataFile();
  const { records, quality } = loadFile(file);
  const source = { file: path.basename(file), sample };

  const json = (res, code, body) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });

    if (url.pathname === '/api/summary') {
      const p = url.searchParams;
      const from = p.get('from') || '', to = p.get('to') || '';
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      if ((from && !dateRe.test(from)) || (to && !dateRe.test(to))) {
        return json(res, 400, { error: 'from/to must be YYYY-MM-DD' });
      }
      if (from && to && from > to) return json(res, 400, { error: 'from must not be after to' });
      const result = summarize(records, quality, {
        service: p.get('service') || '', from, to, q: p.get('q') || '',
      });
      return json(res, 200, { ...result, quality, source });
    }
    if (url.pathname === '/api/services') return json(res, 200, { services: quality.services });
    if (url.pathname === '/api/quality') return json(res, 200, { ...quality, source });

    // Static files (guarded against path traversal)
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const full = path.normalize(path.join(PUBLIC, rel));
    if (!full.startsWith(PUBLIC + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return json(res, 404, { error: 'not found' });
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, () => {
    const { file, sample } = pickDataFile();
    console.log(`Dashboard: http://localhost:${port}`);
    console.log(`Data: ${path.relative(ROOT, file)}${sample ? '  (SAMPLE data: put the real file at data/service-usage.json)' : ''}`);
  });
}

module.exports = { createServer };
