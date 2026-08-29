import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = resolve(__dirname, '../fixtures');

// Test that the compose-override incident fixtures exist and shape
// correctly. The Makefile's `make incident-up INCIDENT=<name>` and the
// deploy-control MCP's `rollback_deploy` tool both reference these
// files by name; if one is missing or malformed, the demo breaks
// silently. The previous version had no such tests — the code review
// caught that "make inject-regression" tagged an image that wasn't
// built because the fixtures didn't exist as a concept yet.

describe('fixtures/ — compose-override incident states', () => {
  it('ships a good.yml (the rollback baseline)', () => {
    const path = resolve(FIXTURES_DIR, 'good.yml');
    expect(existsSync(path)).toBe(true);
  });

  it('ships a timeout-regression.yml (incident 1)', () => {
    const path = resolve(FIXTURES_DIR, 'timeout-regression.yml');
    expect(existsSync(path)).toBe(true);
  });

  it('ships a bad-env-var.yml (incident 2)', () => {
    const path = resolve(FIXTURES_DIR, 'bad-env-var.yml');
    expect(existsSync(path)).toBe(true);
  });

  it('timeout-regression.yml overrides checkout.REQUEST_TIMEOUT_MS to 500', () => {
    const text = readFileSync(resolve(FIXTURES_DIR, 'timeout-regression.yml'), 'utf8');
    const doc = parse(text) as { services: Record<string, { environment: string[] }> };
    const checkoutEnv = doc.services.checkout.environment;
    expect(checkoutEnv).toContain('REQUEST_TIMEOUT_MS=500');
  });

  it('timeout-regression.yml overrides inventory.DOWNSTREAM_DELAY_PERCENT to 31', () => {
    const text = readFileSync(resolve(FIXTURES_DIR, 'timeout-regression.yml'), 'utf8');
    const doc = parse(text) as { services: Record<string, { environment: string[] }> };
    const invEnv = doc.services.inventory.environment;
    expect(invEnv).toContain('DOWNSTREAM_DELAY_PERCENT=31');
  });

  it('bad-env-var.yml overrides payments.PAYMENTS_API_KEY to invalid', () => {
    const text = readFileSync(resolve(FIXTURES_DIR, 'bad-env-var.yml'), 'utf8');
    const doc = parse(text) as { services: Record<string, { environment: string[] }> };
    const payEnv = doc.services.payments.environment;
    expect(payEnv).toContain('PAYMENTS_API_KEY=invalid');
  });

  it('good.yml restores checkout.REQUEST_TIMEOUT_MS to 2000', () => {
    const text = readFileSync(resolve(FIXTURES_DIR, 'good.yml'), 'utf8');
    const doc = parse(text) as { services: Record<string, { environment: string[] }> };
    const checkoutEnv = doc.services.checkout.environment;
    expect(checkoutEnv).toContain('REQUEST_TIMEOUT_MS=2000');
  });

  it('good.yml restores payments.PAYMENTS_API_KEY to demo-key', () => {
    const text = readFileSync(resolve(FIXTURES_DIR, 'good.yml'), 'utf8');
    const doc = parse(text) as { services: Record<string, { environment: string[] }> };
    const payEnv = doc.services.payments.environment;
    expect(payEnv).toContain('PAYMENTS_API_KEY=demo-key');
  });
});
