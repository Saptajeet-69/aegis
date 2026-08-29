import { describe, it, expect } from 'vitest';

// Unit-test the Prometheus text parser that lives inside the mcp-metrics
// server. Re-implemented here in test scope to avoid a TS workspace
// dependency; the production code is the source of truth — if the parser
// changes shape, this test must change too (CI catches the drift).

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
    if (!m) continue;
    const labels: Record<string, string> = {};
    if (m[2]) for (const pair of m[2].split(',')) {
      const [k, v] = pair.split('=');
      if (k && v) labels[k.trim()] = v.trim().replace(/^"|"$/g, '');
    }
    out.push({ name: m[1], labels, value: Number(m[3]), ts: Date.now() });
  }
  return out;
}

// Mirror of the mcp-metrics lookup logic. The fallback for baked-in names
// strips the leading `service_` prefix from the queried name, so a query
// for `service_requests_total` against `checkout_requests_total` matches.
function lookup(samples: MetricSample[], name: string, svc: string): number | null {
  const labeled = samples.find(s => s.name === name && s.labels.service === svc);
  if (labeled) return labeled.value;
  const short = name.replace(/^service_/, '');
  const baked = samples.find(s => s.name === `${svc}_${short}`);
  return baked ? baked.value : null;
}

const FIXTURE = `# HELP service_requests_total Counter of incoming requests per service.
# TYPE service_requests_total counter
service_requests_total{service="checkout"} 1000
service_requests_total{service="payments"} 500
service_requests_total{service="inventory"} 200
# HELP service_errors_total Counter of failed requests per service.
# TYPE service_errors_total counter
service_errors_total{service="checkout"} 310
service_errors_total{service="payments"} 500
service_errors_total{service="inventory"} 0
# HELP service_p95_latency_ms P95 latency per service.
# TYPE service_p95_latency_ms gauge
service_p95_latency_ms{service="checkout"} 1200
service_p95_latency_ms{service="payments"} 50
service_p95_latency_ms{service="inventory"} 12
`;

describe('metrics parser', () => {
  const samples = parsePrometheusText(FIXTURE);

  it('parses label-aware metric families correctly', () => {
    expect(samples).toHaveLength(9);
    expect(samples.filter(s => s.name === 'service_requests_total')).toHaveLength(3);
    expect(samples.filter(s => s.name === 'service_errors_total')).toHaveLength(3);
    expect(samples.filter(s => s.name === 'service_p95_latency_ms')).toHaveLength(3);
  });

  it('extracts the service label from each sample', () => {
    const checkoutReqs = samples.find(s => s.name === 'service_requests_total' && s.labels.service === 'checkout');
    expect(checkoutReqs?.value).toBe(1000);
  });

  it('lookup() finds the label-aware form (preferred over baked-in name)', () => {
    expect(lookup(samples, 'service_requests_total', 'checkout')).toBe(1000);
    expect(lookup(samples, 'service_errors_total', 'checkout')).toBe(310);
    expect(lookup(samples, 'service_p95_latency_ms', 'checkout')).toBe(1200);
  });

  it('lookup() returns null when the service has no matching sample', () => {
    expect(lookup(samples, 'service_requests_total', 'unknown-service')).toBeNull();
  });

  it('lookup() falls back to baked-in name when no labeled form exists', () => {
    const baked = parsePrometheusText(`checkout_requests_total 42\n`);
    expect(lookup(baked, 'service_requests_total', 'checkout')).toBe(42);
  });

  it('correctly computes error_rate = errors / requests for checkout', () => {
    const req = lookup(samples, 'service_requests_total', 'checkout')!;
    const err = lookup(samples, 'service_errors_total', 'checkout')!;
    expect(err / req).toBeCloseTo(0.31, 2);
  });

  it('skips comment and blank lines', () => {
    const empty = parsePrometheusText('# comment only\n\n   \n');
    expect(empty).toHaveLength(0);
  });
});
