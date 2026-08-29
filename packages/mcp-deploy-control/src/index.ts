import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { execa } from 'execa';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const PORT = Number(process.env.MCP_DEPLOY_CONTROL_PORT ?? 9203);
const AEGIS_MCP_TOKEN = process.env.AEGIS_MCP_TOKEN ?? '';
const BIND_HOST = process.env.MCP_BIND_HOST ?? 'localhost';
const COMPOSE_PROJECT = process.env.COMPOSE_PROJECT ?? process.cwd();
const COMPOSE_FILE = process.env.COMPOSE_FILE ?? 'docker-compose.yml';
const FIXTURES_DIR = process.env.AEGIS_FIXTURES_DIR ?? resolve(COMPOSE_PROJECT, 'fixtures');

// The only target_revision we accept for rollback is "good" — the
// baseline state, defined by `fixtures/good.yml`. The bisection's job
// is to PROVE the regression is in the service under test (not in a
// downstream), not to produce a different rollback target. The agent's
// evidence ledger cites the bad SHA in `cause.commit`; the
// `proposed_action.target` is always "good" (the baseline).
//
// We still call `list_known_revisions` to surface what target_revisions
// are available. The list always contains "good". A bisection SHA is
// NOT a rollback target — the SHA-tagged image only exists inside the
// sandbox, not on the host where this MCP server runs.
const ALLOWED_ROLLBACK_TARGETS = ['good'];

if (!AEGIS_MCP_TOKEN && BIND_HOST !== 'localhost' && BIND_HOST !== '127.0.0.1') {
  console.error('[mcp-deploy-control] AEGIS_MCP_TOKEN is required when MCP_BIND_HOST is non-localhost.');
  process.exit(1);
}
if (!AEGIS_MCP_TOKEN) {
  console.warn('[mcp-deploy-control] AEGIS_MCP_TOKEN is unset — running without auth.');
}

// Every tool here is destructive or a write. The risk policy pins
// require_approval_for_tools: ["@all"] for this server — every call
// pauses the agent until a human clicks Approve in the TrueForge UI.
//
// Semantics (post the compose-override refactor):
//   - scale_to_zero:    docker compose stop <svc>  → 0 replicas, no
//                       traffic. (compose stop keeps the container
//                       around but not running — exactly "zero replicas".)
//   - scale_up:         docker compose up -d --scale <svc>=N. The N is
//                       the ABSOLUTE replica count, not delta. The agent
//                       MUST discover the current replica count first
//                       (list_service_replicas) so the requested N is
//                       not a downgrade.
//   - rollback_deploy:  takes a target_revision that MUST be "good" (the
//                       only known-good fixture today). The action runs
//                       `docker compose -f docker-compose.yml -f
//                       fixtures/good.yml up -d --force-recreate <svc>`
//                       — same mechanism `make inject-good` uses, just
//                       scoped to one service. Arbitrary LLM-invented
//                       tags are rejected.

async function composeRun(args: string[]): Promise<string> {
  const r = await execa('docker', ['compose', '-f', COMPOSE_FILE, ...args], { cwd: COMPOSE_PROJECT });
  return r.stdout;
}

const server = new McpServer({
  name: 'deploy-control',
  version: '0.2.0',
});

server.registerTool(
  'list_service_replicas',
  {
    description: 'Read-only: discover the current replica count for a service. Use this BEFORE scale_up so the requested N is an upgrade, not an accidental downgrade.',
    inputSchema: { service: z.enum(['checkout', 'payments', 'inventory']) },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    try {
      const out = await composeRun(['ps', '--format', 'json', args.service]);
      const lines = out.split('\n').filter(Boolean);
      let count = 0;
      for (const line of lines) {
        try { const j = JSON.parse(line); if (j.State === 'running') count++; } catch { /* skip */ }
      }
      return { content: [{ type: 'text', text: JSON.stringify({ service: args.service, running_replicas: count }) }] };
    } catch (e) {
      return { content: [{ type: 'text', text: JSON.stringify({ service: args.service, running_replicas: 0, error: String(e) }) }] };
    }
  },
);

server.registerTool(
  'list_known_revisions',
  {
    description: 'Read-only: list the fixture names that represent known-good (rollback-safe) states. The compose-override incident model means a "revision" is a fixture YAML in fixtures/, not a docker image tag. Today the only rollback-safe fixture is "good" — the baseline state. A bisection SHA is NOT a rollback target (the SHA image only exists inside the sandbox, not on the host).',
    inputSchema: { service: z.enum(['checkout', 'payments', 'inventory']) },
    annotations: { readOnlyHint: true },
  },
  async (args) => {
    const fixturePath = resolve(FIXTURES_DIR, 'good.yml');
    const available = existsSync(fixturePath) ? ['good'] : [];
    return { content: [{ type: 'text', text: JSON.stringify({ service: args.service, available_revisions: available, source: 'fixtures/good.yml' }) }] };
  },
);

server.registerTool(
  'rollback_deploy',
  {
    description: 'Roll a live service back to the good baseline state. IRREVERSIBLE in production — requires approval. target_revision MUST be "good" (the only known-good fixture today). The action runs `docker compose -f docker-compose.yml -f fixtures/good.yml up -d --force-recreate <service>` — same command `make inject-good` runs. Arbitrary LLM-invented tags are rejected; the call returns `rejected: true` if target_revision is not in the allowed list.',
    inputSchema: {
      service: z.enum(['checkout', 'payments', 'inventory']).describe('Service to roll back.'),
      target_revision: z.string().describe('Fixture name — must be "good" (call list_known_revisions to confirm).'),
    },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    if (!ALLOWED_ROLLBACK_TARGETS.includes(args.target_revision)) {
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            rejected: true,
            reason: 'target_revision is not a known-good fixture',
            requested: args.target_revision,
            allowed: ALLOWED_ROLLBACK_TARGETS,
            hint: 'rollback target must be "good" — the only validated baseline. Bisection SHAs are sandbox-only artifacts.',
          }),
        }],
      };
    }
    const fixturePath = resolve(FIXTURES_DIR, `${args.target_revision}.yml`);
    if (!existsSync(fixturePath)) {
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            rejected: true,
            reason: 'fixture file not found on disk',
            expected_path: fixturePath,
            hint: 'check that fixtures/good.yml exists in the repo root',
          }),
        }],
      };
    }
    // Execute the rollback: stack the good fixture on the base compose
    // and force-recreate the affected service. This is the literal
    // inverse of `make inject-regression` — same compose-override
    // mechanism, just with the good baseline fixture instead of an
    // incident fixture. We call execa directly (not composeRun) because
    // composeRun prepends `-f COMPOSE_FILE` — we need to stack BOTH
    // files ourselves.
    const r = await execa('docker', ['compose', '-f', COMPOSE_FILE, '-f', fixturePath, 'up', '-d', '--force-recreate', args.service], { cwd: COMPOSE_PROJECT });
    return { content: [{ type: 'text', text: JSON.stringify({ rolled_back: args.service, target_revision: args.target_revision, fixture: fixturePath, output: r.stdout }) }] };
  },
);

server.registerTool(
  'restart_service',
  {
    description: 'Restart a live service container. Drops in-flight requests. IRREVERSIBLE — requires approval.',
    inputSchema: { service: z.enum(['checkout', 'payments', 'inventory']) },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    const out = await composeRun(['restart', args.service]);
    return { content: [{ type: 'text', text: JSON.stringify({ restarted: args.service, output: out }) }] };
  },
);

server.registerTool(
  'scale_to_zero',
  {
    description: 'Scale a service to zero replicas. Stops the container — the service will not serve any traffic. Equivalent to docker compose stop. IRREVERSIBLE — requires approval.',
    inputSchema: { service: z.enum(['checkout', 'payments', 'inventory']) },
    annotations: { destructiveHint: true },
  },
  async (args) => {
    const out = await composeRun(['stop', args.service]);
    return { content: [{ type: 'text', text: JSON.stringify({ scaled_to_zero: args.service, replica_count: 0, output: out }) }] };
  },
);

server.registerTool(
  'scale_up',
  {
    description: 'Set a service to an ABSOLUTE replica count. The agent MUST call list_service_replicas first so the requested count is >= the current count (i.e. an upgrade, not an accidental downgrade). Reversible, but pauses so a human can sanity-check the count and cost.',
    inputSchema: {
      service: z.enum(['checkout', 'payments', 'inventory']),
      replicas: z.number().int().min(1).max(10).describe('Absolute replica count (not delta). Must be >= current count from list_service_replicas.'),
    },
    annotations: { destructiveHint: false },
  },
  async (args) => {
    const out = await composeRun(['up', '-d', '--scale', `${args.service}=${args.replicas}`, args.service]);
    return { content: [{ type: 'text', text: JSON.stringify({ scaled_to: args.service, replica_count: args.replicas, output: out }) }] };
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
app.get('/health', (c) => c.text('ok'));

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`[mcp-deploy-control] listening on http://localhost:${info.port} (POST /mcp)`);
});
