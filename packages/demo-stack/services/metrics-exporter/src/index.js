const http = require('node:http');

const PORT = Number(process.env.PORT ?? 9104);

// Time-series ring buffer. Each service pushes a sample every second via
// POST /ingest. We retain the last N minutes so the metrics MCP server
// can compute genuine counter deltas over a window — not "current
// cumulative counter labeled as if it were a window".
const WINDOW_MIN = Number(process.env.METRICS_WINDOW_MIN ?? 30);
const CAPACITY = WINDOW_MIN * 60;
const series = {
  checkout:   { requests_total: 0, errors_total: 0, p95_latency_ms: 0, samples: [] },
  payments:   { requests_total: 0, errors_total: 0, p95_latency_ms: 0, samples: [] },
  inventory:  { requests_total: 0, errors_total: 0, p95_latency_ms: 0, samples: [] },
};

function pushSample(svc, sample) {
  const s = series[svc];
  if (!s) return;
  s.requests_total = sample.requests_total;
  s.errors_total   = sample.errors_total;
  s.p95_latency_ms = sample.p95_latency_ms;
  s.samples.push({ ts: Date.now(), requests_total: sample.requests_total, errors_total: sample.errors_total, p95_latency_ms: sample.p95_latency_ms });
  if (s.samples.length > CAPACITY) s.samples.shift();
}

function windowedDelta(svc, windowMinutes) {
  const s = series[svc];
  if (!s || s.samples.length === 0) return { requests: 0, errors: 0, p95_latency_ms: 0, sample_count: 0 };
  const cutoff = Date.now() - windowMinutes * 60 * 1000;
  let first = null, last = null;
  for (const sample of s.samples) {
    if (sample.ts < cutoff) continue;
    if (first === null) first = sample;
    last = sample;
  }
  if (!first || !last) return { requests: 0, errors: 0, p95_latency_ms: last?.p95_latency_ms ?? 0, sample_count: 0 };
  return {
    requests: Math.max(0, last.requests_total - first.requests_total),
    errors:   Math.max(0, last.errors_total   - first.errors_total),
    p95_latency_ms: last.p95_latency_ms,
    sample_count: s.samples.filter(s => s.ts >= cutoff).length,
  };
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, services: Object.keys(series) }));
    return;
  }
  if (req.method === 'GET' && req.url === '/metrics') {
    // Prometheus exposition. Single metric family with a service label,
    // so the MCP server's label-aware parser can find them regardless of
    // how it names its queries.
    const lines = [
      '# HELP service_requests_total Counter of incoming requests per service.',
      '# TYPE service_requests_total counter',
      '# HELP service_errors_total Counter of failed requests per service.',
      '# TYPE service_errors_total counter',
      '# HELP service_p95_latency_ms P95 latency per service.',
      '# TYPE service_p95_latency_ms gauge',
    ];
    for (const [svc, m] of Object.entries(series)) {
      lines.push(`service_requests_total{service="${svc}"} ${m.requests_total}`);
      lines.push(`service_errors_total{service="${svc}"} ${m.errors_total}`);
      lines.push(`service_p95_latency_ms{service="${svc}"} ${m.p95_latency_ms}`);
    }
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
    res.end(lines.join('\n'));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/window/')) {
    const parts = new URL(req.url, `http://localhost:${PORT}`).pathname.split('/');
    const svc = parts[3], min = Number(parts[4] ?? 3);
    if (!series[svc]) { res.writeHead(404); res.end('no such service'); return; }
    const d = windowedDelta(svc, min);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ service: svc, window_minutes: min, ...d }));
    return;
  }
  if (req.method === 'POST' && req.url === '/ingest') {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try {
        const body = JSON.parse(raw);
        if (!body.service || !(body.service in series)) { res.writeHead(400); res.end('bad service'); return; }
        pushSample(body.service, body);
        res.writeHead(204);
        res.end();
      } catch {
        res.writeHead(400);
        res.end('bad json');
      }
    });
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, () => {
  console.log(`[metrics-exporter] listening on http://localhost:${PORT} (ring-buffer ${WINDOW_MIN}min)`);
});
