// Fire synthetic load at the checkout service. Used in two places:
//
//   (1) Outside the sandbox: a wrapper CLI script that drives the live demo's
//       error spike. Calls checkout /place-order N times at R RPS.
//
//   (2) Inside the TrueForge sandbox: the bisection sandbox job shells out
//       to this same script (copied into the sandbox via the agent's
//       `sandbox` tool) to replay load against a candidate commit's image.
//
// Usage:
//   pnpm --filter @aegis/demo-stack exec tsx scripts/synthetic_load.ts \
//     --url http://localhost:9101 --rps 10 --seconds 60

const args = Object.fromEntries(
  process.argv.slice(2).reduce<[string, string][]>((acc, a, i, arr) => {
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = arr[i + 1];
      if (v && !v.startsWith('--')) acc.push([k, v]);
      else acc.push([k, 'true']);
    }
    return acc;
  }, []),
);

const URL = args.url ?? 'http://localhost:9101/place-order';
const RPS = Number(args.rps ?? 10);
const SECONDS = Number(args.seconds ?? 60);
const TOTAL = RPS * SECONDS;

let ok = 0;
let err = 0;
const samples: { t: number; status: number; ms: number }[] = [];

const start = Date.now();
console.log(`[synthetic_load] firing ${TOTAL} requests at ${RPS} RPS against ${URL}`);

for (let i = 0; i < TOTAL; i++) {
  const t0 = Date.now();
  try {
    const r = await fetch(URL, { method: 'POST', body: JSON.stringify({ sku: 'demo', qty: 1 }), headers: { 'content-type': 'application/json' } });
    samples.push({ t: Date.now() - start, status: r.status, ms: Date.now() - t0 });
    if (r.ok) ok++;
    else err++;
  } catch {
    samples.push({ t: Date.now() - start, status: 0, ms: Date.now() - t0 });
    err++;
  }
  if (i < TOTAL - 1) {
    await new Promise(r => setTimeout(r, Math.max(0, 1000 / RPS - (Date.now() - t0))));
  }
}

const p95 = samples.slice().sort((a, b) => a.ms - b.ms)[Math.floor(samples.length * 0.95)]?.ms ?? 0;
console.log(JSON.stringify({ url: URL, rps: RPS, seconds: SECONDS, total: TOTAL, ok, err, error_rate: err / TOTAL, p95_ms: p95 }));
