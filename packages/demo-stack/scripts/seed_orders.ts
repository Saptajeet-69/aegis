// Seed the orders-ledger with baseline traffic so the orders MCP returns
// non-zero counts even before the synthetic load runs. Useful for the
// "before the incident" baseline the agent compares against.
//
// Usage:
//   node ../../sandbox-jobs/seed_orders.js --url http://localhost:9205 --count 5000 --hours 24
//
// The seed orders are tagged with status='paid' or status='failed' so the
// count_orders_in_window tool returns realistic numbers for both. The
// synthetic load script also writes to the ledger, so the incident's
// actual orders add to the seeded baseline — the agent sees real impact.

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    const v = process.argv[i + 1];
    if (v && !v.startsWith('--')) { args[k] = v; i++; }
    else args[k] = 'true';
  }
}

const URL = args.url ?? 'http://localhost:9205';
const COUNT = Number(args.count ?? 5000);
const HOURS = Number(args.hours ?? 24);
const AMOUNTS = [199, 499, 1299, 2500, 4999, 9999];
const STATUSES = ['pending', 'paid', 'paid', 'paid', 'paid', 'failed'];

const now = Date.now();

async function fire() {
  let ok = 0, err = 0;
  for (let i = 0; i < COUNT; i++) {
    const orderRef = `seed_${i.toString(36).padStart(8, '0')}`;
    const amount = AMOUNTS[Math.floor(Math.random() * AMOUNTS.length)];
    const status = STATUSES[Math.floor(Math.random() * STATUSES.length)];
    const ageMs = Math.floor(Math.random() * HOURS * 60 * 60 * 1000);
    const createdAt = new Date(now - ageMs).toISOString();
    const body = JSON.stringify({ order_ref: orderRef, amount_cents: amount, status, created_at: createdAt });
    try {
      const r = await fetch(`${URL}/order`, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/json' },
      });
      if (r.ok) ok++;
      else err++;
    } catch {
      err++;
    }
  }
  console.log(JSON.stringify({ url: URL, count: COUNT, ok, err }));
}

fire().catch((e) => { console.error(e); process.exit(1); });
