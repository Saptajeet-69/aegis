import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { z } from 'zod';

const ORDERS_LEDGER_URL = process.env.ORDERS_LEDGER_URL ?? 'http://localhost:9205';
const PORT = Number(process.env.MCP_ORDERS_PORT ?? 9202);
const AEGIS_MCP_TOKEN = process.env.AEGIS_MCP_TOKEN ?? '';
const BIND_HOST = process.env.MCP_BIND_HOST ?? 'localhost';

if (!AEGIS_MCP_TOKEN && BIND_HOST !== 'localhost' && BIND_HOST !== '127.0.0.1') {
  console.error('[mcp-orders] AEGIS_MCP_TOKEN is required when MCP_BIND_HOST is non-localhost.');
  process.exit(1);
}
if (!AEGIS_MCP_TOKEN) {
  console.warn('[mcp-orders] AEGIS_MCP_TOKEN is unset — running without auth.');
}

// The orders MCP now proxies the orders-ledger service instead of reading
// a seed-only SQLite file. Every checkout /place-order POSTs an order row
// to the ledger (success or failure) — so count_orders_in_window over the
// incident's time window returns the REAL count of orders affected by
// the incident, not the count of seeded background orders that happened
// to land in the window (the P0-6 fix from the architecture review).

async function getJSON(pathname: string, search: Record<string, string>) {
  const url = new URL(pathname, ORDERS_LEDGER_URL);
  for (const [k, v] of Object.entries(search)) url.searchParams.set(k, v);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`orders-ledger ${pathname} returned ${r.status}: ${await r.text()}`);
  return r.json();
}

const server = new McpServer({
  name: 'orders',
  version: '0.2.0',
});

server.tool(
  'count_orders_in_window',
  'Count orders attempted in a UTC time window (paid, failed, or all). The ledger is written by checkout on every /place-order attempt — this is the real incident-impact count, not seeded background traffic.',
  {
    from_iso: z.string().describe('ISO 8601 UTC lower bound, inclusive'),
    to_iso: z.string().describe('ISO 8601 UTC upper bound, inclusive'),
    status: z.enum(['all', 'pending', 'paid', 'failed']).optional().default('all'),
  },
  async (args) => {
    const r = await getJSON('/count', { from_iso: args.from_iso, to_iso: args.to_iso, status: args.status }) as { count: number };
    return { content: [{ type: 'text', text: JSON.stringify({ count: r.count, from: args.from_iso, to: args.to_iso, status: args.status }) }] };
  },
);

server.tool(
  'revenue_in_window',
  'Sum total order amounts (in major currency units) for orders in a UTC time window. Default status=paid gives the revenue that came through; status=failed gives the revenue at risk from the incident.',
  {
    from_iso: z.string(),
    to_iso: z.string(),
    status: z.enum(['all', 'pending', 'paid', 'failed']).optional().default('paid'),
  },
  async (args) => {
    const r = await getJSON('/revenue', { from_iso: args.from_iso, to_iso: args.to_iso, status: args.status }) as { revenue: number; currency: string };
    return { content: [{ type: 'text', text: JSON.stringify({ revenue: r.revenue, currency: r.currency, from: args.from_iso, to: args.to_iso, status: args.status }) }] };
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
  console.log(`[mcp-orders] listening on http://localhost:${info.port} (POST /mcp, proxying ${ORDERS_LEDGER_URL})`);
});
