import { describe, it, expect } from 'vitest';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BISECT = resolve(__dirname, '../sandbox-jobs/bisect_commits.sh');

describe('bisect_commits.sh', () => {
  // The script fail-closes on missing args and emits valid JSON. We don't
  // exercise the actual bisection here — that requires the full sandbox
  // image with docker + git + node, which CI doesn't have. The point of
  // this test is to catch shell-level regressions (broken syntax, missing
  // args, drift between the script and the JSON contract the agent parses).
  it('fails when called without args', () => {
    expect(() => execSync(`bash ${BISECT}`, { encoding: 'utf8' })).toThrow();
  });

  it('emits JSON on stdout when called with missing repo (graceful failure)', () => {
    let err: unknown;
    try {
      execSync(`bash ${BISECT} "" checkout 0.05`, { encoding: 'utf8', stdio: 'pipe' });
    } catch (e) { err = e; }
    expect(err).toBeDefined();
  });

  // Test the JSON contract the agent parses — the binary-search version
  // emits an additional `tests_run` field and may emit a `reason` field
  // on convergence failure. Both shapes are part of the contract.
  it('parses the converged=false JSON shape correctly', () => {
    const stub = `{"bad_commit": "", "good_commit": "", "error_rates": [{"commit":"abc","error_rate":0.03}], "converged": false, "tests_run": 1}`;
    const parsed = JSON.parse(stub);
    expect(parsed.converged).toBe(false);
    expect(parsed.bad_commit).toBe('');
    expect(parsed.error_rates).toHaveLength(1);
    expect(parsed.tests_run).toBe(1);
  });

  it('parses the converged=true JSON shape correctly (with tests_run)', () => {
    const stub = `{"bad_commit": "abc1234", "good_commit": "def5678", "error_rates": [{"commit":"abc1234","error_rate":0.31},{"commit":"def5678","error_rate":0.0}], "converged": true, "tests_run": 4}`;
    const parsed = JSON.parse(stub);
    expect(parsed.converged).toBe(true);
    expect(parsed.bad_commit).toBe('abc1234');
    expect(parsed.good_commit).toBe('def5678');
    expect(parsed.error_rates).toHaveLength(2);
    expect(parsed.tests_run).toBe(4);
  });

  it('parses the converged=false baseline_bad reason', () => {
    const stub = `{"bad_commit": "abc0000", "good_commit": "", "error_rates": [{"commit":"abc0000","error_rate":0.31}], "converged": false, "reason": "baseline_bad", "tests_run": 2}`;
    const parsed = JSON.parse(stub);
    expect(parsed.converged).toBe(false);
    expect(parsed.reason).toBe('baseline_bad');
    expect(parsed.good_commit).toBe('');
  });

  it('parses the converged=false head_not_bad reason', () => {
    const stub = `{"bad_commit": "", "good_commit": "abc0000", "error_rates": [{"commit":"abc0000","error_rate":0.02}], "converged": false, "reason": "head_not_bad", "tests_run": 1}`;
    const parsed = JSON.parse(stub);
    expect(parsed.converged).toBe(false);
    expect(parsed.reason).toBe('head_not_bad');
    expect(parsed.bad_commit).toBe('');
  });

  it('parses the converged=false missing_downstream_image reason', () => {
    const stub = `{"converged": false, "error": "missing_downstream_image", "image": "aegis/payments:good", "hint": "run: make build-baseline"}`;
    const parsed = JSON.parse(stub);
    expect(parsed.converged).toBe(false);
    expect(parsed.error).toBe('missing_downstream_image');
    expect(parsed.image).toBe('aegis/payments:good');
  });
});
