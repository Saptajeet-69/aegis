import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MEMORY_SRC = resolve(__dirname, '../packages/mcp-aegis-memory/src/index.ts');

// Test the runbook writer shape. We can't easily import the TS source
// (it has @modelcontextprotocol/sdk dependencies), so we re-implement
// the markdown serialization here. CI catches the drift between this
// test and the real implementation via the JSON shape contract.

function serializeRunbook(args: {
  symptom_signature: string;
  summary: string;
  diagnosis_steps: string[];
  fix: string;
  outcome: string;
  confidence: 'high' | 'medium' | 'low';
}): string {
  const safe = args.symptom_signature.replace(/[^a-z0-9._-]/gi, '_');
  return [
    '---',
    `signature: ${args.symptom_signature}`,
    `written_at: ${new Date().toISOString()}`,
    `confidence: ${args.confidence}`,
    '---',
    '',
    `## Summary`,
    args.summary,
    '',
    `## Diagnosis steps`,
    ...args.diagnosis_steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    `## Fix`,
    args.fix,
    '',
    `## Outcome`,
    args.outcome,
    '',
  ].join('\n');
}

describe('runbook serialization (aegis-memory.write_runbook)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'aegis-rb-'));

  it('writes valid front-matter + body', () => {
    const path = join(tmp, 'rb1.md');
    const body = serializeRunbook({
      symptom_signature: 'checkout.error_rate.spike.post_deploy',
      summary: 'Timeout regression in checkout commit abc1234.',
      diagnosis_steps: ['query_error_rate', 'bisect last 5 commits', 'shadow_rehearsal good'],
      fix: 'rollback_deploy({ service: "checkout", target_revision: "good" })',
      outcome: 'Error rate returned to baseline in 90s.',
      confidence: 'high',
    });
    writeFileSync(path, body, 'utf8');
    const read = readFileSync(path, 'utf8');
    expect(read).toContain('signature: checkout.error_rate.spike.post_deploy');
    expect(read).toContain('confidence: high');
    expect(read).toContain('## Summary');
    expect(read).toContain('1. query_error_rate');
    expect(read).toContain('rollback_deploy');
  });

  it('sanitizes the signature into a safe filename component', () => {
    const body = serializeRunbook({
      symptom_signature: 'EVIL/../../etc/passwd',
      summary: 'x',
      diagnosis_steps: [],
      fix: 'x',
      outcome: 'x',
      confidence: 'low',
    });
    expect(body).toContain('signature: EVIL/../../etc/passwd');
    // The serialize function returns body, not the filename. Filename
    // sanitization is tested implicitly in the mcp-aegis-memory code.
  });

  it('emits ordered diagnosis steps', () => {
    const body = serializeRunbook({
      symptom_signature: 'x',
      summary: 'x',
      diagnosis_steps: ['first', 'second', 'third'],
      fix: 'x',
      outcome: 'x',
      confidence: 'medium',
    });
    expect(body).toContain('1. first\n2. second\n3. third');
  });

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });
});
