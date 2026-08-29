// Synthetic load generator — fires RPS at a /place-order endpoint and
// reports an error-rate summary. Used both outside the sandbox (to drive
// the live demo's spike) and inside the sandbox (by bisect_commits.sh
// to replay load against a candidate commit's image).
//
// Plain CommonJS so it runs under plain `node` inside the sandbox without
// any install step and regardless of whether a package.json marks the
// directory as ESM. The TrueForge sandbox ships node 22.

async function main() {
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

  const URL = args.url ?? 'http://localhost:9101/place-order';
  const RPS = Number(args.rps ?? 10);
  const SECONDS = Number(args.seconds ?? 60);
  const AMOUNT = Number(args.amount ?? 499);
  const TOTAL = RPS * SECONDS;

  let ok = 0;
  let err = 0;
  const samples = [];
  const start = Date.now();

  for (let i = 0; i < TOTAL; i++) {
    const t0 = Date.now();
    try {
      const r = await fetch(URL, {
        method: 'POST',
        body: JSON.stringify({ sku: 'demo', qty: 1, amount: AMOUNT }),
        headers: { 'content-type': 'application/json' },
      });
      samples.push({ t: Date.now() - start, status: r.status, ms: Date.now() - t0 });
      if (r.ok) ok++;
      else err++;
    } catch {
      samples.push({ t: Date.now() - start, status: 0, ms: Date.now() - t0 });
      err++;
    }
    if (i < TOTAL - 1) {
      const elapsed = Date.now() - t0;
      const wait = Math.max(0, 1000 / RPS - elapsed);
      await new Promise(r => setTimeout(r, wait));
    }
  }

  const sorted = samples.slice().sort((a, b) => a.ms - b.ms);
  const p95 = sorted[Math.floor(samples.length * 0.95)]?.ms ?? 0;
  console.log(JSON.stringify({
    url: URL,
    rps: RPS,
    seconds: SECONDS,
    total: TOTAL,
    ok,
    err,
    error_rate: err / TOTAL,
    p95_ms: p95,
  }));
}

main().catch((e) => { console.error(e); process.exit(1); });
