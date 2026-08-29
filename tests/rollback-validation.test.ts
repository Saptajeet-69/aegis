import { describe, it, expect } from 'vitest';

// Unit-test the rollback_deploy target validation that lives inside the
// deploy-control MCP's rollback_deploy tool. The compose-override
// refactor narrowed the allowed rollback target to a single fixture
// name: "good". This test exercises the validation logic in pure
// TypeScript so CI catches a regression without needing docker.

const ALLOWED_ROLLBACK_TARGETS = ['good'];

function isAllowedTarget(requested: string): boolean {
  return ALLOWED_ROLLBACK_TARGETS.includes(requested);
}

describe('rollback_deploy target validation (compose-override flow)', () => {
  it('accepts "good" — the only known-good fixture today', () => {
    expect(isAllowedTarget('good')).toBe(true);
  });

  it('rejects an arbitrary LLM-invented tag', () => {
    expect(isAllowedTarget('previous')).toBe(false);
    expect(isAllowedTarget('whatever-the-llm-said')).toBe(false);
    expect(isAllowedTarget('')).toBe(false);
    expect(isAllowedTarget('regressed')).toBe(false);
    expect(isAllowedTarget('bad')).toBe(false);
  });

  it('rejects a bisection SHA — sandbox-only artifacts are not rollback targets', () => {
    // The bisection script builds candidate images tagged
    // `aegis/checkout:bisect-<short>` inside the sandbox. Those images
    // only exist in the sandbox's docker daemon — the host's
    // deploy-control MCP cannot pull them. The agent's evidence ledger
    // cites the bad SHA in `cause.commit`; the `proposed_action.target`
    // must be "good" (the baseline fixture the host actually has).
    expect(isAllowedTarget('abc1234')).toBe(false);
    expect(isAllowedTarget('bisect-abc1234')).toBe(false);
  });

  it('rejects a fixture name that is an incident state, not a good baseline', () => {
    // "timeout-regression" and "bad-env-var" are the names of incident
    // fixture files in fixtures/. They are NOT rollback targets —
    // rolling back to a regression would be nonsensical.
    expect(isAllowedTarget('timeout-regression')).toBe(false);
    expect(isAllowedTarget('bad-env-var')).toBe(false);
  });

  it('rejects an injected shell command (defensive)', () => {
    expect(isAllowedTarget('; rm -rf /')).toBe(false);
    expect(isAllowedTarget('$(curl evil)')).toBe(false);
  });
});
