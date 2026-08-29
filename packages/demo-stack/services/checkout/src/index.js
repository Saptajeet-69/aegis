const http = require('node:http');

const PORT = Number(process.env.PORT ?? 9101);
const PAYMENTS_URL = process.env.PAYMENTS_URL ?? 'http://localhost:9102';
const INVENTORY_URL = process.env.INVENTORY_URL ?? 'http://localhost:9103';
const METRICS_URL = process.env.METRICS_EXPORTER_URL ?? 'http://localhost:9104';
const ORDERS_LEDGER_URL = process.env.ORDERS_LEDGER_URL ?? 'http://localhost:9205';
const REVISION = process.env.IMAGE_TAG ?? 'good';

// Timeout-regression incident fixture (deterministic).
//
// GOOD checkout  : REQUEST_TIMEOUT_MS=2000  → every /reserve call completes
//                  (inventory's 1200ms slow path is well within budget)
// BAD  checkout  : REQUEST_TIMEOUT_MS=500   → inventory's 1200ms slow path
//                  crosses the budget → 502 to ~31% of requests
//
// The "31%" comes from inventory's DOWNSTREAM_DELAY_PERCENT env (set to 31
// by the timeout-regression compose override). Inventory is slow on exactly
// 31% of /reserve calls (deterministic counter, not Math.random), so the
// observed checkout error rate under the bad config is also ~31% — and
// exactly reproducible across runs (a judge can re-run and see the same
// number). With DOWNSTREAM_DELAY_PERCENT=0 (the good baseline), no slow
// path is taken and the good config shows 0% errors.
const TIMEOUT_MS = Number(process.env.REQUEST_TIMEOUT_MS ?? 2000);

let requestsTotal = 0;
let errorsTotal = 0;
let orderRefSeq = 0;
const latencies = [];
let p95Latency = 0;

function recordLatency(ms) {
  latencies.push(ms);
  if (latencies.length > 1000) latencies.shift();
  const sorted = [...latencies].sort((a, b) => a - b);
  p95Latency = sorted[Math.floor(sorted.length * 0.95)] ?? ms;
}

function fetchJSON(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const bodyStr = JSON.stringify(body);
    const req = http.request({
      method: 'POST',
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(bodyStr) },
      timeout: timeoutMs,
    }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.write(bodyStr);
    req.end();
  });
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
    res.end(JSON.stringify({ ok: true, image_tag: REVISION, timeout_ms: TIMEOUT_MS }));
    return;
  }
  if (req.method === 'GET' && req.url === '/metrics') {
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
    res.end([
      `# HELP service_requests_total Counter of /place-order calls.`,
      `# TYPE service_requests_total counter`,
      `service_requests_total{service="checkout"} ${requestsTotal}`,
      `# HELP service_errors_total Counter of failed /place-order calls.`,
      `# TYPE service_errors_total counter`,
      `service_errors_total{service="checkout"} ${errorsTotal}`,
      `# HELP service_p95_latency_ms P95 latency in ms over the last 1000 requests.`,
      `# TYPE service_p95_latency_ms gauge`,
      `service_p95_latency_ms{service="checkout"} ${p95Latency}`,
    ].join('\n'));
    return;
  }
  if (req.method === 'POST' && req.url === '/place-order') {
    const t0 = Date.now();
    requestsTotal++;
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body;
    try { body = JSON.parse(raw); } catch { body = {}; }
    const orderRef = `ord_${(++orderRefSeq).toString(36).padStart(8, '0')}`;
    const amount = body.amount ?? 499;
    try {
      const inv = await fetchJSON(`${INVENTORY_URL}/reserve`, { sku: body.sku ?? 'demo', qty: body.qty ?? 1 }, TIMEOUT_MS);
      if (inv.status >= 400) throw new Error(`inventory ${inv.status}`);
      const pay = await fetchJSON(`${PAYMENTS_URL}/charge`, { amount, order_ref: orderRef }, TIMEOUT_MS);
      if (pay.status >= 400) throw new Error(`payments ${pay.status}`);
      recordLatency(Date.now() - t0);
      postLedger({ order_ref: orderRef, amount_cents: amount, status: 'paid', service_path: 'checkout->inventory->payments' });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, order_ref: orderRef }));
    } catch (e) {
      errorsTotal++;
      recordLatency(Date.now() - t0);
      postLedger({ order_ref: orderRef, amount_cents: amount, status: 'failed', error: String(e.message ?? e), service_path: 'checkout->inventory->payments' });
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, order_ref: orderRef, error: String(e.message ?? e), timeout_ms: TIMEOUT_MS }));
    }
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

setInterval(() => {
  fetchJSON(`${METRICS_URL}/ingest`, {
    service: 'checkout',
    requests_total: requestsTotal,
    errors_total: errorsTotal,
    p95_latency_ms: p95Latency,
  }, 2000).catch(() => {});
}, 1000);

server.listen(PORT, () => {
  console.log(`[checkout] listening on http://localhost:${PORT} revision=${REVISION} timeout=${TIMEOUT_MS}ms`);
});
