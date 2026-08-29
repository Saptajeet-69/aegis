import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const PORT = Number(process.env.MCP_AEGIS_MEMORY_PORT ?? 9204);
const AEGIS_MCP_TOKEN = process.env.AEGIS_MCP_TOKEN ?? '';
const BIND_HOST = process.env.MCP_BIND_HOST ?? 'localhost';
const RUNBOOK_DIR = process.env.AEGIS_RUNBOOK_DIR ?? './runbooks';
const LEDGER_DIR = process.env.AEGIS_LEDGER_DIR ?? './evidence-ledger';

if (!AEGIS_MCP_TOKEN && BIND_HOST !== 'localhost' && BIND_HOST !== '127.0.0.1') {
  console.error('[mcp-aegis-memory] AEGIS_MCP_TOKEN is required when MCP_BIND_HOST is non-localhost.');
  process.exit(1);
}
if (!AEGIS_MCP_TOKEN) {
  console.warn('[mcp-aegis-memory] AEGIS_MCP_TOKEN is unset — running without auth.');
}

// Skills-as-memory fallback + Evidence Ledger.
//
// TrueForge's native Skills system requires a git repo (SkillManifest.type
// is "git" only — no inline type). An agent cannot author a new mid-session
// Skill and have the harness load it in the same turn.
//
// To preserve the architecture's "agent gets smarter on the second
// incident" beat, this MCP server stores learned runbooks on the host
// filesystem. The agent writes a runbook here after resolving an incident;
// the next session's agent reads it before investigating. The seed Skills
// in ./skills/ are real TrueForge Skills (git-backed) registered at setup
// time; the learned runbooks written here are agent-readable markdown that
// survive across sessions without needing a git push + re-registration.
//
// The Evidence Ledger is the structured decision object the timeline
// dashboard renders as WHY → PROOF → IMPACT → VALIDATION → APPROVAL →
// ACTION → RESULT. Every irreversible-action proposal MUST be backed by an
// evidence record before the operator is asked to approve.

await mkdir(RUNBOOK_DIR, { recursive: true });
await mkdir(LEDGER_DIR, { recursive: true });

const server = new McpServer({
  name: 'aegis-memory',
  version: '0.2.0',
});

server.registerTool(
  'write_runbook',
  {
    description: 'Write a learned runbook for an incident just resolved. Pass a symptom signature as the key — the next similar incident will look it up by that signature.',
    inputSchema: {
      symptom_signature: z.string(),
      summary: z.string(),
      diagnosis_steps: z.array(z.string()),
      fix: z.string(),
      outcome: z.string(),
      confidence: z.enum(['high', 'medium', 'low']),
    },
  },
  async (args) => {
    const safe = args.symptom_signature.replace(/[^a-z0-9._-]/gi, '_');
    const path = join(RUNBOOK_DIR, `${safe}.md`);
    const body = [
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
    await writeFile(path, body, 'utf8');
    return { content: [{ type: 'text', text: JSON.stringify({ wrote: safe, path, bytes: body.length }) }] };
  },
);

server.registerTool(
  'read_runbook',
  {
    description: 'Read a prior learned runbook by symptom signature. Returns the full markdown body or "not found".',
    inputSchema: { symptom_signature: z.string() },
  },
  async (args) => {
    const safe = args.symptom_signature.replace(/[^a-z0-9._-]/gi, '_');
    const path = join(RUNBOOK_DIR, `${safe}.md`);
    if (!existsSync(path)) {
      return { content: [{ type: 'text', text: JSON.stringify({ found: false, signature: args.symptom_signature }) }] };
    }
    const body = await readFile(path, 'utf8');
    return { content: [{ type: 'text', text: JSON.stringify({ found: true, signature: args.symptom_signature, body }) }] };
  },
);

server.registerTool(
  'list_runbooks',
  {
    description: 'List all stored learned runbooks. Returns array of {signature, written_at, confidence}.',
    inputSchema: {},
  },
  async () => {
    const files = await readdir(RUNBOOK_DIR).catch(() => [] as string[]);
    const out: { signature: string; written_at?: string; confidence?: string }[] = [];
    for (const f of files) {
      if (!f.endsWith('.md')) continue;
      const body = await readFile(join(RUNBOOK_DIR, f), 'utf8');
      const sig = f.replace(/\.md$/, '');
      const writtenAt = body.match(/^written_at:\s*(.+)$/m)?.[1];
      const conf = body.match(/^confidence:\s*(.+)$/m)?.[1];
      out.push({ signature: sig, written_at: writtenAt, confidence: conf });
    }
    return { content: [{ type: 'text', text: JSON.stringify(out) }] };
  },
);

// Evidence Ledger — structured decision object the dashboard renders as
// WHY → PROOF → IMPACT → VALIDATION → APPROVAL → ACTION → RESULT.
const EvidenceSchema = {
  incident: z.string().describe('Symptom signature, e.g. "checkout.error_rate.spike.post_deploy"'),
  cause: z.object({
    commit: z.string(),
    confidence: z.number().min(0).max(1),
    evidence: z.array(z.string()).describe('Cited tool calls / observations.'),
  }),
  impact: z.object({
    orders_affected: z.number().int(),
    revenue_at_risk: z.number(),
    window_iso: z.string(),
  }),
  validation: z.object({
    sandbox: z.enum(['passed', 'failed', 'skipped']),
    error_rate_before: z.number(),
    error_rate_after: z.number(),
    smoke_results: z.array(z.object({ name: z.string(), pass: z.boolean() })).optional(),
  }),
  proposed_action: z.object({
    tool: z.string(),
    target: z.string(),
    rationale: z.string(),
  }),
};

server.registerTool(
  'record_evidence',
  {
    description: 'Write an Evidence Ledger entry BEFORE proposing the irreversible action. The dashboard renders this as WHY → PROOF → IMPACT → VALIDATION → APPROVAL → ACTION. After the action executes, call append_evidence_result to close the loop.',
    inputSchema: { evidence: z.object(EvidenceSchema) },
  },
  async (args) => {
    const id = `${Date.now()}-${args.evidence.incident.replace(/[^a-z0-9._-]/gi, '_')}`;
    const path = join(LEDGER_DIR, `${id}.json`);
    const record = { id, recorded_at: new Date().toISOString(), ...args.evidence, result: null as null | { status: string; error_rate_final: number; notes: string } };
    await writeFile(path, JSON.stringify(record, null, 2), 'utf8');
    return { content: [{ type: 'text', text: JSON.stringify({ ledger_id: id, path }) }] };
  },
);

server.registerTool(
  'append_evidence_result',
  {
    description: 'Append the result of the approved action to an existing Evidence Ledger entry. Closes the loop — the dashboard can now show the full WHY → PROOF → IMPACT → VALIDATION → APPROVAL → ACTION → RESULT sequence.',
    inputSchema: {
      ledger_id: z.string(),
      status: z.enum(['recovered', 'partial', 'failed', 'denied', 'escalated']),
      error_rate_final: z.number(),
      notes: z.string(),
    },
  },
  async (args) => {
    const path = join(LEDGER_DIR, `${args.ledger_id}.json`);
    if (!existsSync(path)) {
      return { content: [{ type: 'text', text: JSON.stringify({ error: 'ledger entry not found', ledger_id: args.ledger_id }) }] };
    }
    const rec = JSON.parse(await readFile(path, 'utf8'));
    rec.result = { status: args.status, error_rate_final: args.error_rate_final, notes: args.notes, closed_at: new Date().toISOString() };
    await writeFile(path, JSON.stringify(rec, null, 2), 'utf8');
    return { content: [{ type: 'text', text: JSON.stringify({ closed: args.ledger_id, status: args.status }) }] };
  },
);

server.registerTool(
  'list_evidence',
  {
    description: 'List Evidence Ledger entries (open + closed). Used by the dashboard to render the timeline of structured decisions.',
    inputSchema: {},
  },
  async () => {
    const files = await readdir(LEDGER_DIR).catch(() => [] as string[]);
    const out: { id: string; incident: string; status: string; recorded_at: string; closed_at?: string }[] = [];
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      try {
        const rec = JSON.parse(await readFile(join(LEDGER_DIR, f), 'utf8'));
        out.push({
          id: rec.id,
          incident: rec.incident,
          status: rec.result?.status ?? 'open',
          recorded_at: rec.recorded_at,
          closed_at: rec.result?.closed_at,
        });
      } catch { /* skip corrupt */ }
    }
    return { content: [{ type: 'text', text: JSON.stringify(out) }] };
  },
);

server.registerTool(
  'read_evidence',
  {
    description: 'Read a full Evidence Ledger entry by ID. Returns the structured object — use this before rendering the approval card so the human sees the proof, not just the proposed action.',
    inputSchema: { ledger_id: z.string() },
  },
  async (args) => {
    const path = join(LEDGER_DIR, `${args.ledger_id}.json`);
    if (!existsSync(path)) {
      return { content: [{ type: 'text', text: JSON.stringify({ found: false, ledger_id: args.ledger_id }) }] };
    }
    const body = await readFile(path, 'utf8');
    return { content: [{ type: 'text', text: body }] };
  },
);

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
// Plain-HTTP read endpoint the dashboard polls to render the Evidence
// Ledger timeline without going through MCP.
app.get('/ledger', async (c) => {
  const files = await readdir(LEDGER_DIR).catch(() => [] as string[]);
  const out: unknown[] = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try { out.push(JSON.parse(await readFile(join(LEDGER_DIR, f), 'utf8'))); } catch { /* skip */ }
  }
  return c.json(out);
});
app.get('/health', (c) => c.text('ok'));

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`[mcp-aegis-memory] listening on http://localhost:${info.port} (POST /mcp, GET /ledger). Runbook dir: ${RUNBOOK_DIR}. Ledger dir: ${LEDGER_DIR}`);
});
