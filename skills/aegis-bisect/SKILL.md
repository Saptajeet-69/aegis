---
name: aegis-bisect
description: The bisection algorithm packaged as a Skill. The agent calls the script via the TrueForge sandbox tool — real binary search across the last N=5 commits, full dependency chain per candidate, isolated compose network per candidate.
version: 0.2.0
type: git
---

# AEGIS Bisection Skill

## What this Skill provides

A shell script the agent invokes via the TrueForge `sandbox` tool:

```text
sandbox: bash /opt/tfy/skills/aegis-bisect/scripts/bisect_commits.sh \
  <demo-stack-repo> <service-name> <alert-threshold>
```

The script:
1. Clones the last N=5 commits of the demo-stack repo, OLDEST FIRST.
2. Tests HEAD (assumed BAD — the alert is firing).
3. Tests the baseline (assumed GOOD).
4. Binary-searches the range [baseline, HEAD] for the FIRST BAD commit.
5. Memoizes tests so each commit is tested at most once.
6. Brings up the FULL dependency chain per candidate on an isolated
   compose network — the candidate service PLUS its downstreams (e.g.
   for `checkout`: payments, inventory, metrics-exporter, orders-ledger,
   all tagged `:good` from `make build-baseline`).
7. Drives 60s of synthetic load at 10 RPS via `synthetic_load.js`.
8. Tears down the candidate + downstreams + network.
9. Emits a single JSON object on stdout.

## Output contract

```json
{
  "bad_commit": "abc1234",
  "good_commit": "def5678",
  "error_rates": [
    {"commit": "abc1234", "error_rate": 0.31},
    {"commit": "def5678", "error_rate": 0.0}
  ],
  "converged": true,
  "tests_run": 4
}
```

## Fail-closed behavior

If the script CANNOT converge, it emits `converged: false` with a
reason:
- `no_commits` — the repo had no commits at the requested depth.
- `missing_load_script` — `synthetic_load.js` is not at the expected
  path inside the sandbox.
- `missing_downstream_image` — `aegis/<svc>:good` for one of the
  downstreams was never built. Run `make build-baseline` first.
- `head_not_bad` — HEAD itself didn't cross the threshold; the alert
  can't be from a recent commit in this window. ESCALATE.
- `baseline_bad` — the oldest commit in the window is ALSO bad; the
  regression predates the bisection window. ESCALATE with a
  recommendation to widen the window.

In every fail-closed case, the agent's system prompt instructs it to
ESCALATE rather than propose a rollback. The risk policy forbids
proposing an irreversible action without a confirmed bad commit.

## What this Skill does NOT do

- It does NOT call `rollback_deploy`. The bisection isolates the bad
  commit; the agent then proposes the rollback separately, gated by
  shadow-rehearsal validation + the native approval primitive.
- It does NOT write runbooks. After resolution, the root agent calls
  `aegis-memory.write_runbook` directly.
- It does NOT run in the host shell. The agent MUST call it via the
  TrueForge `sandbox` tool so the harness can provision a Daytona
  environment for the docker + git + node dependencies.

## Primer (cache the result before the live demo)

```bash
bash /opt/tfy/skills/aegis-bisect/scripts/primer_bisect.sh <repo> checkout 0.05
```

Writes `/tmp/aegis-bisect-cache.json`. The live demo's agent reads
this file via the sandbox tool instead of re-running the 5-7 minute
bisection. This is the honest answer to "the 25-second demo slot
can't fit a real bisection" — the voiceover discloses it.
