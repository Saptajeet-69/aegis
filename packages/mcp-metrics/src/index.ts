import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { z } from 'zod';

const METRICS_EXPORTER_URL = process.env.METRICS_EXPORTER_URL ?? 'http://localhost:9104';
const PORT = Number(process.env.MCP_METRICS_PORT ?? 9201);
const AEGIS_MCP_TOKEN = process.env.AEGIS_MCP_TOKEN ?? '';
const BIND_HOST = process.env.MCP_BIND_HOST ?? 'localhost';

// Fail-closed auth posture: empty token is fine ONLY on localhost. Off
// localhost, an empty token is a hard error — the server refuses to
// start. This is the "no auth on the public internet" footgun the
// architecture review flagged (P1 #19).
if (!AEGIS_MCP_TOKEN && BIND_HOST !== 'localhost' && BIND_HOST !== '127.0.0.1') {
  console.error('[mcp-metrics] AEGIS_MCP_TOKEN is required when MCP_BIND_HOST is non-localhost.');
  console.error('[mcp-metrics] Generate one with: openssl rand -hex 32');
  process.exit(1);
}
if (!AEGIS_MCP_TOKEN) {
  console.warn('[mcp-metrics] AEGIS_MCP_TOKEN is unset — running without auth. Safe only on localhost.');
}

// Label-aware Prometheus text parser. The exporter emits metric families
// with a `service="<name>"` label rather than baking the service into the
// metric name. The previous version searched for `checkout_errors_total`
// while the exporter was emitting `service_errors_total{service="checkout"}`
// — so the agent's "confirm the spike" step returned 0 every time. This
// version parses both forms, with the label-aware form winning.
interface MetricSample {
  name: string;
  labels: Record<string, string>;
  value: number;
  ts: number;
}

function parsePrometheusText(text: string): MetricSample[] {
  const out: MetricSample[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const m = t.match(/^([a-z_:][a-z0-9_:]*)(?:\{([^}]*)\})?\s+([+-]?[0-9.]+(?:e[+-]?[0-9]+)?)$/i);
    if (!m || !m[1] || !m[3]) continue;
    const name = m[1];
    const value = Number(m[3]);
    const labels: Record<string, string> = {};
    if (m[2]) for (const pair of m[2].split(',')) {
      const [k, v] = pair.split('=');
      if (k && v) labels[k.trim()] = v.trim().replace(/^"|"$/g, '');
    }
    out.push({ name, labels, value, ts: Date.now() });
  }
  return out;
}

// Pull a labeled counter for a specific service. Looks for samples where
// the metric family name matches `name` AND the `service` label matches
// `svc`. Falls back to the old baked-in name form (e.g. when the exporter
// emits `checkout_requests_total` instead of
// `service_requests_total{service="checkout"}`) by stripping the
// `service_` prefix from the queried name.
function lookup(samples: MetricSample[], name: string, svc: string): number | null {
  const labeled = samples.find(s => s.name === name && s.labels.service === svc);
  if (labeled) return labeled.value;
  const short = name.replace(/^service_/, '');
  const baked = samples.find(s => s.name === `${svc}_${short}`);
  return baked ? baked.value : null;
}

function lookupLatest(samples: MetricSample[], name: string, svc: string): number | null {
  const matching = samples.filter(s => s.name === name && s.labels.service === svc);
  const latest = matching.at(-1);
  if (latest) return latest.value;
  const short = name.replace(/^service_/, '');
  const baked = samples.filter(s => s.name === `${svc}_${short}`).at(-1);
  return baked ? baked.value : null;
}

async function fetchMetrics(): Promise<MetricSample[]> {
  const r = await fetch(`${METRICS_EXPORTER_URL}/metrics`);
  if (!r.ok) throw new Error(`metrics exporter returned ${r.status}`);
  return parsePrometheusText(await r.text());
}

async function errorRate(service: string, windowMinutes: number) {
  const r = await fetch(`${METRICS_EXPORTER_URL}/window/${service}/${windowMinutes}`);
  if (r.ok) {
    const w = await r.json() as { requests: number; errors: number; p95_latency_ms: number; sample_count: number };
    return {
      service,
      error_rate: w.requests === 0 ? 0 : w.errors / w.requests,
      requests: w.requests,
      errors: w.errors,
      window_minutes: windowMinutes,
      sample_count: w.sample_count,
      source: 'windowed',
    };
  }
  const samples = await fetchMetrics();
  const req = lookup(samples, 'service_requests_total', service) ?? 0;
  const err = lookup(samples, 'service_errors_total', service) ?? 0;
  return {
    service,
    error_rate: req === 0 ? 0 : err / req,
    requests: req,
    errors: err,
    window_minutes: windowMinutes,
    sample_count: 1,
    source: 'cumulative_fallback',
  };
}

const server = new McpServer({
  name: 'metrics',
  version: '0.2.0',
});

server.registerTool(
  'query_error_rate',
  {
    description: 'Windowed error rate (errors / requests) for a demo-stack service over the last N minutes. Returns 0..1 plus raw counts and sample_count (so the agent can judge whether the number is trustworthy).',
    inputSchema: {
      service: z.enum(['checkout', 'payments', 'inventory']),
      window_minutes: z.number().int().min(1).max(60),
    },
  },
  async (args) => {
    const r = await errorRate(args.service, args.window_minutes);
    return { content: [{ type: 'text', text: JSON.stringify(r) }] };
  },
);

server.registerTool(
  'query_p95_latency',
  {
    description: 'P95 latency in milliseconds for a demo-stack service (latest sample).',
    inputSchema: {
      service: z.enum(['checkout', 'payments', 'inventory']),
      window_minutes: z.number().int().min(1).max(60),
    },
  },
  async (args) => {
    const samples = await fetchMetrics();
    const p95 = lookupLatest(samples, 'service_p95_latency_ms', args.service);
    return { content: [{ type: 'text', text: JSON.stringify({ service: args.service, p95_latency_ms: p95 ?? 0, window_minutes: args.window_minutes }) }] };
  },
);

server.registerTool(
  'list_active_alerts',
  {
    description: 'List currently-firing alerts on the demo stack. An alert fires iff the windowed error rate over the last 3 minutes is > 0.05.',
    inputSchema: {},
  },
  async () => {
    const out: { service: string; alert: string; severity: string; since: string; error_rate: number }[] = [];
    for (const svc of ['checkout', 'payments', 'inventory'] as const) {
      const r = await errorRate(svc, 3);
      if (r.error_rate > 0.05) {
        out.push({
          service: svc,
          alert: 'high_error_rate',
          severity: r.error_rate > 0.5 ? 'critical' : 'warning',
          since: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
          error_rate: r.error_rate,
        });
      }
    }
    return { content: [{ type: 'text', text: JSON.stringify(out) }] };
  },
);

// Wire the MCP server to a Hono route at /mcp using the Web-standard
// streamable-http transport (the one that takes Request and returns
// Response — the Node-http variant needs IncomingMessage/ServerResponse,
// which Hono's c.req.raw doesn't satisfy). Header auth is checked before
// the route handler runs.
const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
await server.server.connect(transport);

const app = new Hono();
app.use('/mcp', async (c, next) => {
  if (AEGIS_MCP_TOKEN) {
    const auth = c.req.header('Authorization');
    if (auth !== `Bearer ${AEGIS_MCP_TOKEN}`) return c.text('Unauthorized', 401);
  }
  await next();
});
app.all('/mcp', (c) => transport.handleRequest(c.req.raw));
app.get('/health', (c) => c.text('ok'));

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`[mcp-metrics] listening on http://localhost:${info.port} (POST /mcp)`);
});
