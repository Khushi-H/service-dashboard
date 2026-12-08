# Service health dashboard

The page an operations lead opens first: three numbers, what stands out, and a worst-first table of services, built from 30 days of usage data.

## Run it (one command)

Needs Node 18+ and nothing else (no `npm install`, zero dependencies).

```bash
npm start          # then open http://localhost:3000
npm test           # 14 tests: data cleaning, analytics, API, and the real file end to end
```

The real dataset is already in `data/service-usage.json`. To use another file, replace it (or set `DATA_FILE`) and restart.
If that file is missing, the app falls back to `data/sample-service-usage.json` (messy sample from `npm run generate-sample`) and says so in a banner.
Options: `PORT=4000 npm start`, `DATA_FILE=/path/to/file.json npm start`.

## What the page shows

- **Error rate** (last 7 days, with change vs the 7 days before), **services needing attention** (critical or getting worse), **latency** (same comparison).
- **What stands out**: plain-sentence callouts, e.g. "payments is getting worse: error rate 1.2% -> 3.6%".
- A service table sorted worst first, with a daily-error sparkline. Click a row to filter.
- Filters: service, date range, name search. Charts of daily error rate and latency.
- A **Data quality** panel listing everything that was fixed or dropped.

How a service is judged: critical if error rate >= 5%; worsening if the last 7 days are >= 1 point and >= 25% worse than the prior 7 (or latency is >= 20% and >= 50 ms worse); watch if >= 2%. Thresholds are constants at the top of `src/analytics.js`.

## Rough edges in the data, and what I did

Every action is counted and shown on the page and at `/api/quality`. Principle: never invent numbers; a gap stays a gap.

| Problem | Handling |
|---|---|
| Same service spelled differently (`Search `, `SEARCH`, `search_`) | Merged under the most common spelling |
| Exact duplicate rows | Dropped |
| Same service+day with different values | Keep the row using the service's usual spelling, else the later one (counted). In the real file a `Payments-API` row (588k requests, 46 ms, looks like web-gateway) collides with the real payments-api row for 2026-10-19; the real one is kept and web-gateway shows that day as missing. Worth confirming at the source. |
| Negative cost (`-130.28` for search on 10-09) | Left blank, excluded from cost totals |
| `null` p95 latency (2 rows) | Left blank, excluded from latency averages |
| Numbers as strings (`"312,450"`), `null`, NaN | Parsed if possible; otherwise treated as missing |
| Missing or unusable error count | Left blank and excluded from the error rate (not treated as 0) |
| Errors greater than requests (impossible) | Left blank, not capped: a capped value would still fake a 100% day |
| Latency of -1 / 0 (sentinels) | Left blank, excluded from averages |
| Unreadable or impossible dates (`31-11-2026`) | Row dropped |
| Ambiguous `03/04/2026` | Rejected rather than guessed; `25/12/2026` is accepted |
| Missing service names / non-object rows | Dropped |
| Missing days | Reported per service, flagged on the page, not filled |

Rates are request-weighted (total errors / total requests), not an average of daily percentages.

## Layout

```
src/data.js        load + clean + quality report
src/analytics.js   filters, aggregates, trend + status, insights
src/server.js      node:http API + static files
public/            index.html, app.js, styles.css (no CDN, works offline)
test/              node:test
```

API: `GET /api/summary?service=&from=YYYY-MM-DD&to=YYYY-MM-DD&q=`, `GET /api/services`, `GET /api/quality`.

## What the real data shows

Search is the one to look at: error rate went from 0.8% (7 days before) to 2.7% (last 7 days) and p95 latency from 336 ms to 1105 ms, with the climb starting around 10-21. Everything else is stable. Stretch goals (date range, search, self-flagged trends, tests for data handling) are all in.

## What I'd change

- The trend thresholds (7 days, +1 point, +25%) are my judgement. I'd base them on each service's normal day-to-day noise so low-volume services don't cause false alarms.
- A mislabeled row is detected only when it collides with a real row. A mislabeled row with no collision would be taken at face value; ideally the source system would be fixed.
- Not done: browser UI tests, a loading state, a region filter (region is shown but not filterable).
