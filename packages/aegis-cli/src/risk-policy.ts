import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

const __dirname = dirname(fileURLToPath(import.meta.url));

const ToolSpec = z.object({
  name: z.string(),
  destructive: z.boolean().optional(),
  write: z.boolean().optional(),
  reason: z.string(),
});

const ServerSpec = z.object({
  require_approval_for_tools: z.array(z.string()),
  tools: z.array(ToolSpec).optional(),
});

const Policy = z.object({
  version: z.number(),
  defaults: z.object({
    require_approval_for_tools: z.array(z.string()),
    enable_tools: z.array(z.string()),
    disable_tools: z.array(z.string()),
    preload: z.boolean(),
  }),
  servers: z.record(z.string(), ServerSpec),
  chained_action_policy: z.object({
    fail_closed: z.boolean(),
    rule: z.string(),
    enforcement: z.string(),
  }),
});

export type Policy = z.infer<typeof Policy>;
export type ServerSpecT = z.infer<typeof ServerSpec>;

// Synchronous YAML loader. The `yaml` package exposes a CommonJS entry that
// also works under ESM via the default export. We use a static import rather
// than a dynamic `import()` so loadPolicy stays synchronous (the wrapper CLI
// and the CI assertion both call it from top-level await-free code).
import YAML from 'yaml';

export function loadPolicy(path: string = resolve(__dirname, '../../../risk-policy.yaml')): Policy {
  const text = readFileSync(path, 'utf8');
  return Policy.parse(YAML.parse(text));
}

// Translate the human-readable risk-policy.yaml selectors into the wire shape
// TrueForge's PUT /api/v1/settings/mcp-servers expects for the
// `require_approval_for_tools` field on each server entry.
export function approvalSelectorsFor(serverName: string, policy: Policy): string[] {
  const s = policy.servers[serverName];
  if (!s) return policy.defaults.require_approval_for_tools;
  return s.require_approval_for_tools;
}

// Fail-closed: any action whose destructive/write hint is set but whose
// server entry omits it from require_approval_for_tools is a policy violation.
// The CI test asserts this never happens.
export function assertNoMissingGates(policy: Policy): void {
  const failures: string[] = [];
  const servers = policy.servers as Record<string, ServerSpecT>;
  for (const name of Object.keys(servers)) {
    const s = servers[name]!;
    const gates = new Set(s.require_approval_for_tools);
    const gatesAll = gates.has('@all');
    for (const t of s.tools ?? []) {
      const isDestructive = t.destructive === true;
      const isWrite = t.write === true;
      const hasLiteralGate = gates.has(t.name);
      const hasWriteGate = gates.has('@write');
      const hasDestructiveGate = gates.has('@destructive');
      const gated = gatesAll || hasLiteralGate || (isWrite && hasWriteGate) || (isDestructive && (hasDestructiveGate || gatesAll));
      if (!gated && (isDestructive || isWrite)) {
        failures.push(`${name}.${t.name} is destructive=${isDestructive} write=${isWrite} but no approval selector covers it.`);
      }
    }
  }
  if (failures.length > 0) {
    throw new Error(`risk-policy.yaml fail-closed violations:\n  ${failures.join('\n  ')}`);
  }
}
