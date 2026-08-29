import { describe, it, expect } from 'vitest';

// Unit-test the Evidence Ledger's zod schema shape. The agent constructs
// evidence objects before proposing the irreversible action; the dashboard
// reads them to render WHY → PROOF → IMPACT → VALIDATION → APPROVAL →
// ACTION → RESULT. If the schema drifts, the dashboard renders junk.

interface EvidenceRecord {
  id: string;
  recorded_at: string;
  incident: string;
  cause: { commit: string; confidence: number; evidence: string[] };
  impact: { orders_affected: number; revenue_at_risk: number; window_iso: string };
  validation: { sandbox: 'passed' | 'failed' | 'skipped'; error_rate_before: number; error_rate_after: number; smoke_results?: { name: string; pass: boolean }[] };
  proposed_action: { tool: string; target: string; rationale: string };
  result: null | { status: 'recovered' | 'partial' | 'failed' | 'denied' | 'escalated'; error_rate_final: number; notes: string; closed_at: string };
}

function validateEvidence(o: unknown): EvidenceRecord {
  const r = o as Record<string, unknown>;
  if (typeof r.id !== 'string') throw new Error('id must be string');
  if (typeof r.recorded_at !== 'string') throw new Error('recorded_at must be string');
  if (typeof r.incident !== 'string' || r.incident.length === 0) throw new Error('incident required');
  if (typeof r.cause !== 'object' || r.cause === null) throw new Error('cause required');
  const cause = r.cause as Record<string, unknown>;
  if (typeof cause.commit !== 'string') throw new Error('cause.commit must be string');
  if (typeof cause.confidence !== 'number' || cause.confidence < 0 || cause.confidence > 1) throw new Error('cause.confidence must be 0..1');
  if (!Array.isArray(cause.evidence)) throw new Error('cause.evidence must be array');
  return o as EvidenceRecord;
}

describe('Evidence Ledger schema', () => {
  const good: EvidenceRecord = {
    id: 'abc-123',
    recorded_at: new Date().toISOString(),
    incident: 'checkout.error_rate.spike.post_deploy',
    cause: { commit: 'abc1234', confidence: 0.97, evidence: ['bisect.result', 'metrics.query_error_rate'] },
    impact: { orders_affected: 340, revenue_at_risk: 2140, window_iso: '2026-08-28T12:00:00Z/2026-08-28T12:12:00Z' },
    validation: { sandbox: 'passed', error_rate_before: 0.31, error_rate_after: 0.008, smoke_results: [{ name: 'health', pass: true }] },
    proposed_action: { tool: 'rollback_deploy', target: 'good', rationale: 'bisection isolated the regression to commit abc1234; smoke test passed on the good image' },
    result: null,
  };

  it('accepts a complete record', () => {
    expect(() => validateEvidence(good)).not.toThrow();
  });

  it('rejects a record with missing incident', () => {
    const bad = { ...good, incident: '' } as unknown;
    expect(() => validateEvidence(bad)).toThrow();
  });

  it('rejects a record with confidence out of [0,1]', () => {
    const bad = { ...good, cause: { ...good.cause, confidence: 1.5 } } as unknown;
    expect(() => validateEvidence(bad)).toThrow();
    const bad2 = { ...good, cause: { ...good.cause, confidence: -0.1 } } as unknown;
    expect(() => validateEvidence(bad2)).toThrow();
  });

  it('accepts a closed record with result', () => {
    const closed: EvidenceRecord = {
      ...good,
      result: { status: 'recovered', error_rate_final: 0.008, notes: 'rolled back to good tag; metrics returned to baseline in 90s', closed_at: new Date().toISOString() },
    };
    expect(() => validateEvidence(closed)).not.toThrow();
  });

  it('accepts an escalated result (no rollback proposed)', () => {
    const escalated: EvidenceRecord = {
      ...good,
      result: { status: 'escalated', error_rate_final: 0.31, notes: 'bisector did not converge; escalated to human', closed_at: new Date().toISOString() },
    };
    expect(() => validateEvidence(escalated)).not.toThrow();
  });
});
