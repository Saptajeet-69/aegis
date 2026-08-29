const http = require('node:http');

const PORT = Number(process.env.PORT ?? 9103);
const METRICS_URL = process.env.METRICS_EXPORTER_URL ?? 'http://localhost:9104';
const REVISION = process.env.IMAGE_TAG ?? 'good';

// Downstream delay fixture (deterministic).
//
// DOWNSTREAM_DELAY_PERCENT sets the % of /reserve calls that take a slow
// path (default 1200ms) instead of the fast path (default 0ms). The slow
// path is chosen by a monotonic counter mod 100, NOT Math.random, so the
// exact same set of requests is slow across runs — a judge can replay the
// demo and see the same 31% checkout error rate every time.
//
// The timeout-regression compose override sets DOWNSTREAM_DELAY_PERCENT=31
// and REQUEST_TIMEOUT_MS=500 on checkout. The good baseline sets both to
// 0 (or omits them). Inventory code is identical in both configs — the
// behavior is purely runtime-env driven, no separate image needed.
const DELAY_PERCENT = Math.min(100, Math.max(0, Number(process.env.DOWNSTREAM_DELAY_PERCENT ?? 0)));
const DELAY_SLOW_MS = Number(process.env.DOWNSTREAM_SLOW_MS ?? 1200);

let reservationsTotal = 0;
let outOfStockTotal = 0;
let p95Latency = 0;
let reservationSeq = 0;
const latencies = [];

const stock = { 'demo': 100000 };

function recordLatency(ms) {
  latencies.push(ms);
  if (latencies.length > 1000) latencies.shift();
  const sorted = [...latencies].sort((a, b) => a - b);
  p95Latency = sorted[Math.floor(sorted.length * 0.95)] ?? ms;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, image_tag: REVISION, stock, delay_percent: DELAY_PERCENT, delay_slow_ms: DELAY_SLOW_MS }));
    return;
  }
  if (req.method === 'POST' && req.url === '/reserve') {
    const t0 = Date.now();
    reservationsTotal++;
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = JSON.parse(raw); } catch {}

    // Deterministic slow path: counter mod 100 < DELAY_PERCENT.
    // First N of every 100 calls are slow (N = DELAY_PERCENT).
    reservationSeq++;
    const isSlow = DELAY_PERCENT > 0 && (reservationSeq % 100) < DELAY_PERCENT;
    if (isSlow) {
      await new Promise((r) => setTimeout(r, DELAY_SLOW_MS));
    }

    const current = stock[body.sku] ?? 0;
    if (current < (body.qty ?? 1)) {
      outOfStockTotal++;
      recordLatency(Date.now() - t0);
      res.writeHead(409, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'out_of_stock', slow: isSlow }));
      return;
    }
    stock[body.sku] = current - (body.qty ?? 1);
    recordLatency(Date.now() - t0);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, remaining: stock[body.sku], slow: isSlow }));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

setInterval(() => {
  const body = { service: 'inventory', requests_total: reservationsTotal, errors_total: outOfStockTotal, p95_latency_ms: p95Latency };
  const data = JSON.stringify(body);
  const u = new URL(`${METRICS_URL}/ingest`);
  const req = http.request({ method: 'POST', hostname: u.hostname, port: u.port, path: u.pathname, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }, timeout: 2000 }, () => {});
  req.on('error', () => {});
  req.write(data);
  req.end();
}, 1000);

server.listen(PORT, () => {
  console.log(`[inventory] listening on http://localhost:${PORT} revision=${REVISION} delay_percent=${DELAY_PERCENT} delay_slow_ms=${DELAY_SLOW_MS}`, stock);
});
