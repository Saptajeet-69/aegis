// Incident fixture controller — applies a named compose override on
// top of the base docker-compose.yml to create the requested incident
// state, then force-recreates the affected service(s).
//
// This is the TypeScript entrypoint the Makefile's `inject-*` targets
// could call. (They currently shell out to `docker compose` directly —
// kept this script for parity with the original archive's
// `inject_regression.ts` and for operators who prefer a TS CLI.)
//
// Usage:
//   pnpm --filter @aegis/demo-stack exec tsx scripts/inject_regression.ts [incident]
//     incident = timeout-regression | bad-env-var | good   (default: timeout-regression)
//
// The fixture YAML files live in `fixtures/` at the repo root. Each
// fixture overrides the env vars for the affected service(s). The
// service code is identical in every variant — the behavior is purely
// runtime-env driven.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const INCIDENT = (process.argv[2] ?? 'timeout-regression') as 'timeout-regression' | 'bad-env-var' | 'good';

const FIXTURES: Record<string, string[]> = {
  // fixture name -> services to force-recreate
  'timeout-regression': ['checkout', 'inventory'],
  'bad-env-var': ['payments'],
  'good': ['checkout', 'inventory', 'payments'],
};

const SERVICES = FIXTURES[INCIDENT];
if (!SERVICES) {
  console.error(`unknown incident: ${INCIDENT}. Valid: ${Object.keys(FIXTURES).join(', ')}`);
  process.exit(1);
}

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const BASE = resolve(REPO_ROOT, 'docker-compose.yml');
const OVERRIDE = resolve(REPO_ROOT, 'fixtures', `${INCIDENT}.yml`);

if (!existsSync(BASE)) {
  console.error(`base compose not found: ${BASE}`);
  process.exit(1);
}
if (!existsSync(OVERRIDE)) {
  console.error(`fixture not found: ${OVERRIDE}`);
  process.exit(1);
}

function run(cmd: string, args: string[]) {
  console.log(`+ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: REPO_ROOT });
  if (r.status !== 0) {
    console.error(`command failed with status ${r.status}`);
    process.exit(r.status ?? 1);
  }
}

console.log(`[inject_regression] incident=${INCIDENT} services=[${SERVICES.join(', ')}]`);
run('docker', ['compose', '-f', BASE, '-f', OVERRIDE, 'up', '-d', '--force-recreate', ...SERVICES]);
console.log(`[inject_regression] ${INCIDENT} fixture active.`);
if (INCIDENT === 'timeout-regression') {
  console.log('  checkout: REQUEST_TIMEOUT_MS=500 (was 2000)');
  console.log('  inventory: DOWNSTREAM_DELAY_PERCENT=31 (was 0)');
  console.log('  Expected: ~31% of /place-order calls return 502 under synthetic load.');
} else if (INCIDENT === 'bad-env-var') {
  console.log('  payments: PAYMENTS_API_KEY=invalid (was demo-key)');
  console.log('  Expected: 100% of /charge calls return 402.');
} else {
  console.log('  All services restored to good baseline.');
}
