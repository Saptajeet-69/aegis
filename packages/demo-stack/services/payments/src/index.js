const http = require('node:http');

const PORT = Number(process.env.PORT ?? 9102);
const METRICS_URL = process.env.METRICS_EXPORTER_URL ?? 'http://localhost:9104';
const ORDERS_LEDGER_URL = process.env.ORDERS_LEDGER_URL ?? 'http://localhost:9205';

// Bad-env-var incident fixture (deterministic).
//
// GOOD config: PAYMENTS_API_KEY is anything NOT in KNOWN_BAD_KEYS → 100% 200 OK.
// BAD  config: PAYMENTS_API_KEY in {invalid, broken, bad, ''}    → 100% 402.
//
// The previous version had a synthetic `Math.random() > 0.05` 5% decline
// on top of the good path "to keep things interesting". That 5% made the
// demo's headline error rate non-deterministic (sometimes 5%, sometimes
// 8%, never exactly the documented 31% under the bad checkout config).
// Removed. The good config now shows exactly 0% errors; the bad-env-var
// config shows exactly 100% 402; the timeout-regression config (on
// checkout) shows exactly 31% 502 from the inventory delay path. The
// bisection threshold of 5% still separates good from bad cleanly.
const PAYMENTS_API_KEY = process.env.PAYMENTS_API_KEY ?? 'demo-key';
const KNOWN_BAD_KEYS = new Set(['invalid', 'broken', 'bad', '']);
const BAD_KEY = KNOWN_BAD_KEYS.has(PAYMENTS_API_KEY);
const REVISION = process.env.IMAGE_TAG ?? 'good';

let chargesTotal = 0;
let failuresTotal = 0;
let cardDeclinesTotal = 0;
let p95Latency = 0;
const latencies = [];

function recordLatency(ms) {
  latencies.push(ms);
  if (latencies.length > 1000) latencies.shift();
  const sorted = [...latencies].sort((a, b) => a - b);
  p95Latency = sorted[Math.floor(sorted.length * 0.95)] ?? ms;
}

function postLedger(payload) {
  try {
    const u = new URL(`${ORDERS_LEDGER_URL}/order`);
    const data = JSON.stringify(payload);
    const req = http.request({
      method: 'POST',
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) },
      timeout: 1000,
    }, () => {});
    req.on('error', () => {});
    req.write(data);
    req.end();
  } catch {}
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: !BAD_KEY, image_tag: REVISION, payments_api_key: PAYMENTS_API_KEY }));
    return;
  }
  if (req.method === 'POST' && req.url === '/charge') {
    const t0 = Date.now();
    chargesTotal++;
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try { body = JSON.parse(raw); } catch {}
    const amount = body.amount ?? 0;
    const orderRef = body.order_ref ?? `ord_${Date.now()}`;
    recordLatency(Date.now() - t0);

    if (BAD_KEY) {
      failuresTotal++;
      postLedger({ order_ref: orderRef, amount_cents: amount, status: 'failed', error: 'invalid_api_key' });
      res.writeHead(402, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_api_key', amount }));
      return;
    }
    postLedger({ order_ref: orderRef, amount_cents: amount, status: 'paid' });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, amount }));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

setInterval(() => {
  const body = { service: 'payments', requests_total: chargesTotal, errors_total: failuresTotal, p95_latency_ms: p95Latency };
  const data = JSON.stringify(body);
  const u = new URL(`${METRICS_URL}/ingest`);
  const req = http.request({ method: 'POST', hostname: u.hostname, port: u.port, path: u.pathname, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) }, timeout: 2000 }, () => {});
  req.on('error', () => {});
  req.write(data);
  req.end();
}, 1000);

server.listen(PORT, () => {
  console.log(`[payments] listening on http://localhost:${PORT} revision=${REVISION} api_key=${BAD_KEY ? 'INVALID (100% 402)' : 'valid'}`);
});
