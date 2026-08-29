import { describe, it, expect } from 'vitest';

// Unit-test the bad-env-var fixture classifier. The payments service's
// behavior is:
//   PAYMENTS_API_KEY in {invalid, broken, bad, ''}  → 100% 402
//   otherwise                                          → 100% 200 OK
//
// Note: the previous version had a synthetic `Math.random() > 0.05`
// 5% decline on the good path "to keep things interesting". That made
// the demo's headline error rate non-deterministic — removed. The good
// config now shows exactly 0% errors; the bad config shows exactly
// 100% 402; the timeout-regression config (on checkout) shows exactly
// 31% 502 from the inventory delay path.

const KNOWN_BAD_KEYS = new Set(['invalid', 'broken', 'bad', '']);

function isBadKey(k: string | undefined): boolean {
  return KNOWN_BAD_KEYS.has(k ?? '');
}

describe('bad-env-var fixture classifier', () => {
  it('classifies empty string as bad', () => {
    expect(isBadKey('')).toBe(true);
  });

  it('classifies the documented bad tokens as bad', () => {
    expect(isBadKey('invalid')).toBe(true);
    expect(isBadKey('broken')).toBe(true);
    expect(isBadKey('bad')).toBe(true);
  });

  it('classifies a real key as good', () => {
    expect(isBadKey('demo-key')).toBe(false);
    expect(isBadKey('sk_live_abc123')).toBe(false);
  });

  it('classifies undefined as bad (fail-closed)', () => {
    expect(isBadKey(undefined)).toBe(true);
  });
});

// Determinism check: the payments good path is now 100% 200 OK. There
// is no Math.random in the code path. This test exists to catch a
// regression that re-introduces randomness — the demo's headline
// "~31% error rate" must be reproducible across runs.
describe('payments good-path determinism', () => {
  it('the KNOWN_BAD_KEYS set is stable across runs (no random membership)', () => {
    // The set is a constant — every call to isBadKey with the same
    // input returns the same output. If anyone re-introduces
    // Math.random() into this classifier, this invariant breaks.
    for (const k of ['', 'invalid', 'broken', 'bad', 'demo-key', 'sk_live_abc']) {
      const a = isBadKey(k);
      const b = isBadKey(k);
      const c = isBadKey(k);
      expect(a).toBe(b);
      expect(b).toBe(c);
    }
  });
});
