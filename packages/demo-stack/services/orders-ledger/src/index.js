const http = require('node:http');
const Database = require('better-sqlite3');

const PORT = Number(process.env.PORT ?? 9205);
const DB_PATH = process.env.ORDERS_DB_PATH ?? '/data/orders.sqlite3';

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_ref TEXT UNIQUE NOT NULL,
    amount_cents INTEGER NOT NULL,
    status TEXT NOT NULL,
    error TEXT,
    service_path TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at);
  CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
`);

const insert = db.prepare(
  'INSERT OR REPLACE INTO orders (order_ref, amount_cents, status, error, service_path, created_at) VALUES (?, ?, ?, ?, ?, ?)'
);
const countInWindow = db.prepare(`
  SELECT COUNT(*) AS n FROM orders
  WHERE created_at >= ? AND created_at <= ?
    ${process.argv.includes('--status-only') ? '' : 'AND 1=1'}
`);
const countByStatus = db.prepare(`
  SELECT COUNT(*) AS n FROM orders
  WHERE created_at >= ? AND created_at <= ?
    AND status = ?
`);
const sumInWindow = db.prepare(`
  SELECT COALESCE(SUM(amount_cents), 0) AS s FROM orders
  WHERE created_at >= ? AND created_at <= ?
    AND status = ?
`);
const sumAllInWindow = db.prepare(`
  SELECT COALESCE(SUM(amount_cents), 0) AS s FROM orders
  WHERE created_at >= ? AND created_at <= ?
`);

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/count')) {
    const u = new URL(req.url, `http://localhost:${PORT}`);
    const from = u.searchParams.get('from_iso');
    const to = u.searchParams.get('to_iso');
    const status = u.searchParams.get('status') ?? 'all';
    if (!from || !to) { res.writeHead(400); res.end('missing from_iso/to_iso'); return; }
    const row = status === 'all'
      ? countInWindow.get(from, to)
      : countByStatus.get(from, to, status);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ count: row.n, from, to, status }));
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/revenue')) {
    const u = new URL(req.url, `http://localhost:${PORT}`);
    const from = u.searchParams.get('from_iso');
    const to = u.searchParams.get('to_iso');
    const status = u.searchParams.get('status') ?? 'paid';
    if (!from || !to) { res.writeHead(400); res.end('missing from_iso/to_iso'); return; }
    const row = status === 'all'
      ? sumAllInWindow.get(from, to)
      : sumInWindow.get(from, to, status);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ revenue: row.s / 100, currency: 'USD', from, to, status }));
    return;
  }
  if (req.method === 'POST' && req.url === '/order') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    try {
      const body = JSON.parse(raw);
      const ts = body.created_at ?? new Date().toISOString();
      insert.run(
        body.order_ref ?? `ord_${Date.now()}`,
        body.amount_cents ?? 0,
        body.status ?? 'pending',
        body.error ?? null,
        body.service_path ?? null,
        ts,
      );
      res.writeHead(204);
      res.end();
    } catch (e) {
      res.writeHead(400);
      res.end(String(e.message ?? e));
    }
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, () => {
  console.log(`[orders-ledger] listening on http://localhost:${PORT} db=${DB_PATH}`);
});
