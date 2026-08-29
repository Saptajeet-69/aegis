import { describe, it, expect } from 'vitest';
import { loadPolicy, assertNoMissingGates, approvalSelectorsFor } from '../packages/aegis-cli/src/risk-policy.js';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const POLICY_PATH = resolve(__dirname, '../risk-policy.yaml');

describe('risk-policy.yaml', () => {
  it('parses and matches the expected schema', () => {
    const p = loadPolicy(POLICY_PATH);
    expect(p.version).toBe(1);
    expect(p.defaults.require_approval_for_tools).toContain('@write');
    expect(p.defaults.require_approval_for_tools).toContain('@destructive');
  });

  it('fails closed — every destructive or write tool has an approval selector that covers it', () => {
    const p = loadPolicy(POLICY_PATH);
    expect(() => assertNoMissingGates(p)).not.toThrow();
  });

  it('correctly returns approval selectors per server', () => {
    const p = loadPolicy(POLICY_PATH);
    expect(approvalSelectorsFor('metrics', p)).toEqual([]);
    expect(approvalSelectorsFor('orders', p)).toEqual([]);
    expect(approvalSelectorsFor('deploy-control', p)).toEqual(['@all']);
    expect(approvalSelectorsFor('aegis-memory', p)).toEqual([]);
  });

  it('fails closed when a destructive tool is missing a gate', () => {
    const bad = loadPolicy(POLICY_PATH);
    bad.servers['deploy-control']!.require_approval_for_tools = [];
    expect(() => assertNoMissingGates(bad)).toThrow();
  });
});
