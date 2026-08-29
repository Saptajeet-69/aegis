import { TrueForge } from '@truefoundry/trueforge-sdk';
import { loadPolicy, assertNoMissingGates, approvalSelectorsFor } from './risk-policy.js';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const BASE_URL = process.env.TRUEFORGE_BASE_URL ?? 'http://localhost:8790';
const TOKEN = process.env.TRUEFORGE_API_TOKEN ?? '';
const MCP_TOKEN = process.env.AEGIS_MCP_TOKEN ?? '';
const ROOT_MODEL = process.env.AEGIS_ROOT_MODEL ?? 'openai/gpt-5.6-sol';
const SUBAGENT_MODEL = process.env.AEGIS_SUBAGENT_MODEL ?? 'openai/gpt-5.6-luna';
const SESSION_STATE_DIR = process.env.AEGIS_SESSION_DIR ?? '.trueforge';
const SESSION_STATE_PATH = `${SESSION_STATE_DIR}/aegis-session.json`;

const MCP_PORTS = {
  metrics: Number(process.env.MCP_METRICS_PORT ?? 9201),
  orders: Number(process.env.MCP_ORDERS_PORT ?? 9202),
  'deploy-control': Number(process.env.MCP_DEPLOY_CONTROL_PORT ?? 9203),
  'aegis-memory': Number(process.env.MCP_AEGIS_MEMORY_PORT ?? 9204),
};

export function getClient(): TrueForge {
  return new TrueForge({
    baseUrl: BASE_URL,
    ...(TOKEN ? { token: TOKEN } : {}),
    timeoutInSeconds: 600,
  });
}

export function assertPolicy(): ReturnType<typeof loadPolicy> {
  const policy = loadPolicy();
  assertNoMissingGates(policy);
  return policy;
}

// Register the four AEGIS MCP servers with TrueForge. Idempotent: re-runs
// upsert by name. Header auth carries the bearer token the servers check.
//
// P1 #16 fix: the original logic was inverted — when PUT returned 404,
// the POST fallback never fired because the guard was
// `if (!r.ok && r.status !== 404)`. The correct guard: if PUT !ok, then
// on 404 fall through to POST, else fail. Same fix in registerAgent.
export async function registerMcpServers(client: TrueForge, policy: ReturnType<typeof loadPolicy>): Promise<void> {
  const header = `Bearer ${MCP_TOKEN}`;
  const entries = Object.keys(MCP_PORTS).map((name) => ({
    type: 'remote' as const,
    name,
    url: `http://localhost:${MCP_PORTS[name as keyof typeof MCP_PORTS]}/mcp`,
    description: `AEGIS ${name} MCP server (custom, hosted by the team).`,
    auth: { type: 'header' as const, headers: { Authorization: header } },
  }));
  for (const entry of entries) {
    const url = `${BASE_URL}/api/v1/settings/mcp-servers/${entry.name}`;
    const r = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
      body: JSON.stringify(entry),
    });
    if (!r.ok) {
      if (r.status === 404) {
        // 404 means "create instead of update" — POST to the collection.
        const r2 = await fetch(`${BASE_URL}/api/v1/settings/mcp-servers`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
          body: JSON.stringify(entry),
        });
        if (!r2.ok) {
          throw new Error(`registering MCP server ${entry.name} failed: PUT ${r.status} then POST ${r2.status}`);
        }
      } else {
        const body = await r.text().catch(() => '');
        throw new Error(`registering MCP server ${entry.name} failed: PUT ${r.status} ${body.slice(0, 200)}`);
      }
    }
    console.log(`[aegis] registered MCP server: ${entry.name} -> ${entry.url}`);
  }
}

// Register the AEGIS root agent. Same PUT-then-POST-on-404 pattern.
export async function registerAgent(client: TrueForge, policy: ReturnType<typeof loadPolicy>): Promise<string> {
  const spec = await loadAgentSpec();
  spec.model = { name: ROOT_MODEL };
  for (const entry of spec.mcp_servers ?? []) {
    const gates = approvalSelectorsFor(entry.name, policy);
    entry.require_approval_for_tools = gates;
  }
  const url = `${BASE_URL}/api/v1/agents/aegis-root`;
  const r = await fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
    body: JSON.stringify({ name: 'aegis-root', manifest: spec }),
  });
  if (!r.ok) {
    if (r.status === 404) {
      const r2 = await fetch(`${BASE_URL}/api/v1/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
        body: JSON.stringify({ name: 'aegis-root', manifest: spec }),
      });
      if (!r2.ok) throw new Error(`registering agent failed: PUT ${r.status} then POST ${r2.status}`);
    } else {
      const body = await r.text().catch(() => '');
      throw new Error(`registering agent failed: PUT ${r.status} ${body.slice(0, 200)}`);
    }
  }
  console.log(`[aegis] registered agent aegis-root on model ${ROOT_MODEL} (${SUBAGENT_MODEL} for subagents)`);
  return 'aegis-root';
}

async function loadAgentSpec(): Promise<any> {
  const { readFile } = await import('node:fs/promises');
  const path = fileURLToPath(new URL('../../../agents/aegis-root.json', import.meta.url));
  return JSON.parse(await readFile(path, 'utf8'));
}

// P0-9: Session resume. The wrapper CLI persists sessionId, turnId, and
// lastSequenceNumber after every turn-event batch. On reconnect (the
// CLI is re-invoked with `resume`), the CLI calls getTurn then
// subscribeToTurn(afterSequenceNumber: <last+1>) to continue streaming
// from where the previous process left off — not from the start of the
// turn. This is real reconnect survival: the agent's state survives a
// terminal close, a laptop sleep, or a `pnpm install` that restarted
// the CLI process.
function loadSessionState(): { sessionId: string; turnId: string; lastSequenceNumber: number } | null {
  try {
    if (!existsSync(SESSION_STATE_PATH)) return null;
    const data = JSON.parse(readFileSync(SESSION_STATE_PATH, 'utf8'));
    if (!data.sessionId || !data.turnId) return null;
    return data;
  } catch { return null; }
}

function saveSessionState(state: { sessionId: string; turnId: string; lastSequenceNumber: number }): void {
  try {
    mkdirSync(SESSION_STATE_DIR, { recursive: true });
    writeFileSync(SESSION_STATE_PATH, JSON.stringify(state, null, 2));
  } catch (e) {
    console.warn(`[aegis] could not persist session state: ${String(e)}`);
  }
}

export async function resumeSession(client: TrueForge): Promise<void> {
  const state = loadSessionState();
  if (!state) {
    console.error('[aegis] no saved session to resume. Run `aegis run-demo` first.');
    process.exit(1);
  }
  console.log(`[aegis] resuming session ${state.sessionId} turn ${state.turnId} from sequence ${state.lastSequenceNumber + 1}...`);
  // TrueForge API: GET /api/v1/sessions/{id}/turns/{turnId} returns the
  // turn metadata + sequence count. POST /api/v1/sessions/{id}/turns/{turnId}/subscribe
  // with { afterSequenceNumber: N } streams events from N onwards.
  const afterSeq = state.lastSequenceNumber + 1;
  const r = await fetch(
    `${BASE_URL}/api/v1/sessions/${state.sessionId}/turns/${state.turnId}/subscribe?afterSequenceNumber=${afterSeq}`,
    {
      method: 'GET',
      headers: { accept: 'text/event-stream', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
    },
  );
  if (!r.ok || !r.body) {
    console.error(`[aegis] resume failed: ${r.status}`);
    process.exit(1);
  }
  await streamEvents(state, r.body as any as AsyncIterable<string>);
}

// Demo entrypoint: starts a TrueForge session bound to the aegis-root
// agent, fires the synthetic alert as the first user message, and
// streams events back to stdout. Persists session state for reconnects.
export async function runIncident(
  client: TrueForge,
  incident: 'timeout-regression' | 'bad-env-var',
  coldStart: boolean,
): Promise<void> {
  const prompts = {
    'timeout-regression': 'ALERT: checkout error rate has exceeded 5% for the last 3 minutes. Investigate, validate a fix in the sandbox, and propose the safest remediation. Pause for human approval before any irreversible action. After resolution, write a runbook for this symptom to aegis-memory.',
    'bad-env-var': 'ALERT: payments service is returning 402 on 100% of requests since the last deploy. Investigate, validate a fix in the sandbox, and propose the safest remediation. Pause for human approval before any irreversible action. After resolution, write a runbook for this symptom to aegis-memory.',
  };
  const prompt = prompts[incident];
  const sessionInput = coldStart ? { agent: { spec: await loadAgentSpec() } } : { agent: { name: 'aegis-root' } };
  const sess = await fetch(`${BASE_URL}/api/v1/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
    body: JSON.stringify(sessionInput),
  });
  if (!sess.ok) throw new Error(`create session failed: ${sess.status} ${await sess.text()}`);
  const { id: sessionId } = await sess.json() as { id: string };
  console.log(`[aegis] session ${sessionId} created (cold_start=${coldStart}, incident=${incident})`);

  const turn = await fetch(`${BASE_URL}/api/v1/sessions/${sessionId}/turns`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
    body: JSON.stringify({ input: [{ type: 'user.message', content: prompt }] }),
  });
  if (!turn.ok || !turn.body) throw new Error(`create turn failed: ${turn.status}`);

  const turnIdMatch = /turns\/([^/]+)/.exec(turn.headers.get('location') ?? '') ?? [];
  const turnId = turnIdMatch[1] ?? sessionId;
  const state = { sessionId, turnId, lastSequenceNumber: 0 };
  saveSessionState(state);
  await streamEvents(state, turn.body as any as AsyncIterable<string>);
}

async function streamEvents(state: { sessionId: string; turnId: string; lastSequenceNumber: number }, body: AsyncIterable<string>): Promise<void> {
  for await (const line of body) {
    if (typeof line !== 'string' || !line.startsWith('data: ')) continue;
    const payload = line.slice(6).trim();
    if (!payload) continue;
    try {
      const evt = JSON.parse(payload);
      if (typeof evt.sequence_number === 'number' && evt.sequence_number > state.lastSequenceNumber) {
        state.lastSequenceNumber = evt.sequence_number;
      }
      console.log(`[event] ${evt.type} thread=${evt.thread_id ?? 'main'} seq=${evt.sequence_number ?? '-'}`);
    } catch {
      console.log('[event][raw]', payload.slice(0, 200));
    }
    saveSessionState(state);
  }
  console.log('[aegis] turn stream closed.');
}

// P0-10 fix: model switching is now a real CLI subcommand (`switch-model`)
// that hits the documented `PUT /api/v1/agents/{id}` endpoint. The
// previous version had `switchRootModel` as a dead helper that no caller
// invoked. The agent spec's system prompt no longer instructs the agent
// to call this helper — it can't, because LLM functions aren't directly
// callable from the agent loop. Model switching is operator-driven: the
// operator runs `aegis switch-model openai/gpt-5.6-sol` between turns
// when they want to flip the root from cheap (used during investigation)
// to heavy (used during synthesis). Documented honestly in the README.
export async function switchRootModel(client: TrueForge, agentId: string, newModel: string): Promise<void> {
  const url = `${BASE_URL}/api/v1/agents/${agentId}`;
  const r = await fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
    body: JSON.stringify({ name: agentId, manifest: { model: { name: newModel } } }),
  });
  if (!r.ok) throw new Error(`switch model failed: ${r.status} ${await r.text().catch(() => '')}`);
  console.log(`[aegis] root agent ${agentId} switched to ${newModel}`);
  console.log(`[aegis] takes effect on the NEXT turn in any session bound to ${agentId}`);
}
