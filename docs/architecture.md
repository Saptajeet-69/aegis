# Architecture (post-research, post-review-fixes, post the second-pass runtime fixes)

> This is the design document, updated with what we learned researching TrueForge's real API AND with the fixes from the second-pass architecture review AND the runtime fixes from the third-pass review (compose-override incident model, real binary search, HTTP 200 smoke test, stripped seed Skills). Every claim below is sourced to either the TrueForge README, the docs at `trueforge.dev`, the OpenAPI spec at `trueforge.dev/openapi.json`, or the shipped catalog YAMLs. See `docs/day0-verification.md` for the source-citation table per claim.

## 1. What changed from the original architecture plan

The architecture review (in the prior turn) flagged seven critical risks. Here's how each one was resolved by research + build:

| Risk from the review | Resolution |
|---|---|
| R1 — Three load-bearing assumptions unverified (Skills write-at-runtime, mid-session model switch, native approval-pause primitive) | Research CONFIRMED: native approval-pause IS a TrueForge primitive (use `require_approval_for_tools`); mid-session model switch IS possible via `PUT /api/v1/agents/{id}` + the named-session-resolves-live-agent behavior; Skills write-at-runtime is NOT possible — used the recommended fallback: the `aegis-memory` MCP server writes learned runbooks + Evidence Ledger entries to host filesystem. |
| R2 — Sandboxed bisection under-specified | Wrote `sandbox-jobs/bisect_commits.sh` with the concrete algorithm: N=5 commits, 60s load per commit at 10 RPS, bad-commit threshold = error rate > 5%, single-JSON output on stdout. The sandbox brings up the FULL dependency chain per candidate (payments + inventory + metrics-exporter + orders-ledger) in an isolated compose network so the replay reproduces production behavior. |
| R3 — Shadow rehearsal under-specified | Scoped down to `sandbox-jobs/shadow_rehearsal.sh` — full-dependency-chain smoke test (3 tests) on an isolated network. The smoke test requires HTTP 200 specifically — a fast 502 from a broken candidate no longer counts as PASS. |
| R4 — Hero project risk not mitigated | The Skills-as-memory loop is the demo's emotional climax, not a 20-second afterthought. Two structurally different incidents (timeout-regression + bad-env-var) force the Skills loop to generalize. The seed Skills are intentionally STRIPPED DOWN — symptom signature + safety constraints + available tools only. Diagnosis steps live in LEARNED runbooks (written by `aegis-memory.write_runbook` after an incident resolves). |
| R5 — Slack MCP approval gate needs custom relay | Scoped out. Approval UX is TrueForge's native UI + the timeline dashboard only. No Slack relay — one fewer moving part. |
| R6 — 3-minute demo has 25-second segment that can't fit | `sandbox-jobs/primer_bisect.sh` runs the bisection once before the demo and caches the result. The live demo's agent reads its own prior session's state via the sandbox tool. |
| R7 — Qodo PR overhead isn't budgeted | Acknowledged in the day-by-day plan: budget ~2 hours total for Qodo review cycles across the week. `CONTRIBUTING.md` defines the trail. |

## 2. What changed in the second-pass review (the "honest implementation state" pass)

The second-pass review caught implementation mismatches between the README's claims and the code's actual behavior. All resolved:

| Second-pass finding | Resolution |
|---|---|
| Makefile/CI referenced non-existent `register.ts` / `run-demo.ts` / `primer.ts` / `assert-policy.ts` | Single `index.ts` entrypoint with subcommands. Makefile and CI both call it via `tsx src/index.ts <cmd>`. |
| No `pnpm-lock.yaml` for `--frozen-lockfile` CI | Committed. |
| Metrics exporter emits `service_requests_total{service="checkout"}` but MCP searched for `checkout_errors_total` | MCP parser is now label-aware. Falls back to baked-in name for forward compat. |
| MCP layer didn't have historical samples | Metrics-exporter keeps a ring buffer of samples for each service. New `/window/<svc>/<min>` endpoint returns counter deltas. |
| Business-impact not connected to incident traffic | New `orders-ledger` service. Checkout POSTs an order row to the ledger on every `/place-order` (success or failure). Orders MCP proxies the ledger. |
| Second incident (bad-env-var) didn't actually exist | Payments service now checks `PAYMENTS_API_KEY` — `invalid`/`broken`/`bad`/empty → 100% 402. The synthetic `Math.random() > 0.05` 5% decline was removed (it made the demo non-deterministic). |
| Regressed image not built by any command | Replaced the entire "build two image variants per service and `docker tag` swap at runtime" model with explicit compose override files in `fixtures/`. |
| Bisection was linear scan, not bisect | `sandbox-jobs/bisect_commits.sh` is now REAL binary search. Tests HEAD (assumed BAD) and baseline (assumed GOOD), then binary-searches the range for the FIRST BAD commit. Memoizes tests so each commit is tested at most once. Output adds a `tests_run` field and may emit `reason` on convergence failure. |
| Shadow rehearsal implied "full production" but only did 3 smoke tests | Now honest: full-dependency-chain smoke validation (not just the candidate service in isolation). Each candidate is started on an isolated network WITH its downstreams wired by service name. The smoke POST test requires HTTP 200 specifically (was: `HTTP_CODE != 000`, which accepted broken-container 502s). |
| Mid-session model switch had a dead helper with no call site | New `aegis switch-model` CLI subcommand hits the documented `PUT /api/v1/agents/{id}` endpoint. Operator-driven. |
| Reconnect survival not implemented | CLI persists `sessionId`+`turnId`+`lastSequenceNumber` to `.trueforge/aegis-session.json`. `aegis resume` continues from after the last sequence number. |
| Skills tree missing from the archive | Five SKILL.md files committed in `skills/`. The seed runbooks (`SEED-timeout-regression`, `SEED-bad-env-var`) are STRIPPED DOWN — symptom signature + safety constraints + available tools only. Diagnosis steps live in LEARNED runbooks. |
| Dashboard `location.searchParams` bug | Fixed: `URLSearchParams(location.search)`. |
| `registerMcpServers()` logic inverted (404 didn't trigger POST fallback) | Fixed guard: `if (!r.ok) { if (r.status === 404) { POST } else { throw } }`. |
| `deploy-control` scale_to_zero was `docker compose stop` (wrong semantic) | Honest name: zero replicas = container stopped. scale_up takes ABSOLUTE count (was delta). rollback_deploy takes `target_revision="good"` (the only known-good fixture), validates it's in the allowed list, runs `docker compose -f docker-compose.yml -f fixtures/good.yml up -d --force-recreate <service>`. Arbitrary LLM-invented tags are rejected. |
| Auth default was `change-me-please` | Empty by default. Fail-closed off-localhost. |
| Tests shallow | Expanded from 2 to **9 test files**: risk-policy, bisect (binary-search JSON contract), metrics-parser, bad-env-var (classifier + determinism check), rollback-validation (compose-override flow), runbook-serialization, evidence-ledger, inventory-delay (deterministic 31%), fixtures (compose-override existence + shape). |
| Qodo evidence was placeholders | README's Qodo section now has real instructions: install Qodo GitHub app, open PR, run `/agentic_review`, address findings, paste merged PR URL. `CONTRIBUTING.md` defines the trail. The placeholder for the actual PR URL is honest — it's filled in AFTER the first merged PR, not before. |
| No real Evidence Ledger | NEW: `aegis-memory` MCP server exposes `record_evidence`, `append_evidence_result`, `list_evidence`, `read_evidence`. Dashboard renders WHY → PROOF → IMPACT → VALIDATION → APPROVAL → ACTION → RESULT. |

## 3. What changed in the third-pass review (the runtime-fix pass)

The third-pass review caught five critical runtime issues that prevented the demo from working as claimed:

| Third-pass finding | Resolution |
|---|---|
| P0: timeout regression was BACKWARDS — good=500ms, bad=2000ms, but the downstream was fast in both cases, so increasing the timeout never created a regression | FLIPPED: good=2000ms timeout + 0% slow path (inventory always fast); bad=500ms timeout + 31% slow path (inventory slow on 31 of every 100 requests). The 1200ms slow path now crosses the 500ms bad timeout but not the 2000ms good timeout → deterministic ~31% checkout 502s under the bad config. |
| P0: `make inject-regression` couldn't build the bad variant — `stack-good` only built checkout:good + payments:good, never `:regressed` | Resolved by the compose-override refactor: there are no `:regressed` tags. The bad state is a compose override file (`fixtures/timeout-regression.yml`), not a separate image. `make inject-regression` runs `docker compose -f docker-compose.yml -f fixtures/timeout-regression.yml up -d --force-recreate checkout inventory`. |
| P0: Compose overrode the image's baked-in ENV — building `aegis/checkout:regressed` with `REQUEST_TIMEOUT_MS=2000` then running it with `REQUEST_TIMEOUT_MS=500` from Compose silently neutralized the regression | Resolved: the Dockerfiles no longer bake in `REQUEST_TIMEOUT_MS` or `PAYMENTS_API_KEY` as build args. All env vars come from Compose (the base `docker-compose.yml` for the good baseline; the override file in `fixtures/` for incident states). One source of truth. |
| P0: Bisection script required `:good` tags for downstreams (`payments`, `inventory`, `metrics-exporter`, `orders-ledger`) that were never built — `stack-good` only built `checkout:good` and `payments:good` | Resolved: new `make build-baseline` target builds all 5 services as `:good`. The bisection script's pre-flight check verifies every required downstream image exists; if any is missing, it emits `converged: false, error: missing_downstream_image` and the agent escalates. |
| P0: Shadow rehearsal reported success on broken containers — passed only `REQUEST_TIMEOUT_MS` and `PAYMENTS_API_KEY` to the candidate, omitted `PAYMENTS_URL`/`INVENTORY_URL`/etc., so checkout fell back to `localhost` inside its container (where no service existed), the smoke POST returned a fast 502 (connection refused), and the test accepted it as PASS because `HTTP_CODE != 000` | Resolved: shadow rehearsal now creates an isolated docker network, starts every required downstream tagged `:good` on that network, wires the candidate to them by service name (not `localhost`), and requires HTTP 200 on the smoke POST (not just `HTTP != 000`). |
| P1: "Bisection" was linear scan, not binary search | Resolved: `bisect_commits.sh` is now real binary search. Tests HEAD (BAD) + baseline (GOOD), then narrows `[lo, hi]` by testing midpoints. Memoized. |
| P1: 31% claim had no deterministic mechanism | Resolved: inventory's `DOWNSTREAM_DELAY_PERCENT` env drives a counter-mod-100 slow path. First N of every 100 requests are slow (N=31 under the timeout-regression fixture). The synthetic `Math.random() > 0.05` 5% decline in payments was removed. The `tests/inventory-delay.test.ts` asserts the determinism. |
| P1: bad-env-var path not fully wired due to Compose override | Resolved by the same compose-override refactor — `fixtures/bad-env-var.yml` actually sets `PAYMENTS_API_KEY=invalid` at the container level (no image ENV to override it back). The `tests/fixtures.test.ts` asserts the override exists and contains the right value. |
| P1: Seed runbooks contained too much — diagnosis was already in the seed, reducing the visible "learning" effect | Resolved: the seed runbooks (`SEED-timeout-regression`, `SEED-bad-env-var`) now contain ONLY symptom signature + safety constraints + available tools. Diagnosis steps are learned during investigation and written as LEARNED runbooks by `aegis-memory.write_runbook` after the incident resolves. The cold-start demo path loads the seed, then checks `aegis-memory` for learned runbooks. |
| P1: Qodo section still had placeholder URL | Resolved: README's Qodo section now has real instructions (install Qodo GitHub app, open PR, run `/agentic_review`, address findings, paste merged PR URL). `CONTRIBUTING.md` defines the trail. The placeholder for the actual PR URL is honest — it's filled in AFTER the first merged PR, not before. The CI workflow already enforces everything that prevents "silent" Qodo trails: `pnpm test` + `pnpm typecheck` + `pnpm lint` + `assert-policy` + `demo-stack-build`. |
| P1: README said "6 test files" but had 7 | Fixed: README now says **9 test files** (the two new ones: `inventory-delay` for the deterministic 31% and `fixtures` for the compose-override existence + shape). |

## 4. The architecture, post-research + post-fixes

```mermaid
flowchart TD
    A[Alert] --> B(AEGIS Root Agent on gpt-5.6-sol)
    B -->|reads first| MEM[(aegis-memory.read_runbook)]
    B -->|spawns parallel| C[Metrics Analyst on gpt-5.6-luna]
    B -->|spawns parallel| D[Deploy Bisector on gpt-5.6-luna]
    B -->|spawns parallel| E[Business Impact on gpt-5.6-luna]
    B -->|spawns parallel| F[Fix Validator on gpt-5.6-luna]
    C -->|MCP| M1[(metrics MCP<br/>windowed ring-buffer)]
    D -->|MCP| M2[(github MCP)]
    D -->|sandbox| S1[[bisect_commits.sh<br/>REAL binary search + full dep chain per candidate]]
    E -->|MCP| M3[(orders MCP<br/>proxies orders-ledger)]
    F -->|sandbox| S2[[shadow_rehearsal.sh<br/>full dep chain + HTTP 200 smoke]]
    B --> EL[(aegis-memory.record_evidence<br/>WHY-PROOF-IMPACT-VALIDATION)]
    EL -->|dashboard renders| UI[Approval Card with structured proof]
    B --> G{risk-policy.yaml}
    G -->|read-only / reversible| H[auto]
    G -->|irreversible| I[🔒 native approval gate]
    I -->|approve| J[(deploy-control MCP<br/>stacks fixtures/good.yml on base compose)]
    I -->|deny| K[escalate]
    J --> L[append_evidence_result<br/>+ aegis-memory.write_runbook]
    L -.->|read next time| MEM
```

## 5. The five MCP servers

| Server | File | Approval | Purpose |
|---|---|---|---|
| metrics | `packages/mcp-metrics` | none (read-only) | Windowed error rate, P95 latency, active alerts. Pulls from the metrics-exporter's ring buffer via `/window/<svc>/<min>` for genuine counter deltas. Falls back to latest cumulative counter if exporter is offline. |
| orders | `packages/mcp-orders` | none (read-only) | Proxies the orders-ledger HTTP API. Returns REAL counts of orders affected by the incident — the ledger is written by checkout on every /place-order attempt. |
| deploy-control | `packages/mcp-deploy-control` | `["all"]` — every call pauses | rollback_deploy (target_revision MUST be `"good"`; runs `docker compose -f docker-compose.yml -f fixtures/good.yml up -d --force-recreate <service>`), restart_service, scale_to_zero (=docker compose stop), scale_up (ABSOLUTE count, not delta). Plus two read-only helpers: list_service_replicas, list_known_revisions. |
| aegis-memory | `packages/mcp-aegis-memory` | none (the safest action AEGIS takes) | write_runbook, read_runbook, list_runbooks, record_evidence, append_evidence_result, list_evidence, read_evidence. Backed by host filesystem. The Skills-as-memory fallback + the Evidence Ledger. |
| github | Official TrueForge catalog | `["@read-only"]` | Commit history, PR history, diffs. Used by the Deploy Bisector subagent. |

## 6. The incident fixture model (compose overrides, not image variants)

The third-pass review's biggest architectural ask: simplify the state model. The previous version had FOUR places where incident state could disagree:

1. The Docker image (baked-in ENV from build args).
2. The Compose `environment:` block (which silently overrode the image ENV).
3. The active image tag (`docker tag` swapping).
4. The bisection candidate tag (`:bisect-<sha>`).

Now there's ONE source of truth: the active compose override file. The base `docker-compose.yml` is the GOOD baseline; each incident is a small YAML file in `fixtures/` that overrides the env vars for the affected service(s). The state transition is:

```text
good            → docker compose -f docker-compose.yml                                  up -d --force-recreate
timeout-regression → docker compose -f docker-compose.yml -f fixtures/timeout-regression.yml up -d --force-recreate checkout inventory
bad-env-var     → docker compose -f docker-compose.yml -f fixtures/bad-env-var.yml        up -d --force-recreate payments
good (rollback) → docker compose -f docker-compose.yml -f fixtures/good.yml               up -d --force-recreate <service>
```

Every Dockerfile is variant-agnostic (no build args). The `:good` tag is the only tag per service — built by `make build-baseline`. The `deploy-control.rollback_deploy` MCP tool runs the same compose-override command (scoped to one service) after the human approves.

## 7. The sandbox strategy

The TrueForge sandbox is a "sandbox-as-a-tool" — the agent calls the built-in `sandbox` tool with a shell-command string and the harness executes it in a Daytona-provisioned environment.

AEGIS uses the sandbox for two specific jobs:

1. **Bisection** (`sandbox-jobs/bisect_commits.sh`): Real binary search. Tests HEAD (assumed BAD) + baseline (assumed GOOD), then narrows `[lo, hi]` by testing midpoints. Memoized. For each tested commit: clone the commit, build the candidate service image, create an isolated compose network, build AND start the downstreams (payments, inventory, metrics-exporter, orders-ledger) from their known-good `:good` images, start the candidate service on the network, drive 60s of synthetic load at 10 RPS, capture the error rate, tear down. Emit a single JSON object on stdout with `bad_commit`, `good_commit`, `error_rates`, `converged`, `tests_run`. The agent parses the JSON.
2. **Shadow rehearsal** (`sandbox-jobs/shadow_rehearsal.sh`): Stand up the candidate service image at the target tag PLUS every required downstream on an isolated network. Run 3 smoke tests against the candidate via the host's mapped port (19101). The smoke POST MUST return HTTP 200 specifically — a fast 502 from a broken candidate no longer counts as PASS. Emit JSON. The agent parses the JSON and only proposes the rollback if `validated: true`.

The sandbox persists across turns in the same session — so the bisection's accumulated Docker images + the primer's cached result file (`/tmp/aegis-bisect-cache.json`) survive. The live demo's agent reads the cached file rather than re-running the bisection, which is how a 5-7 minute bisection fits in a 25-second demo slot.

## 8. The approval gate

The approval gate is **native** to TrueForge — AEGIS does not implement its own. Three things make it work:

1. The agent spec sets `require_approval_for_tools: ["@all"]` on the `deploy-control` MCP server entry.
2. The harness emits a `tool.approval_required` SSE event with the pending tool call's ID. The turn ends with `state.required_actions` listing the pending event(s).
3. The client (the timeline dashboard OR the TrueForge chat UI OR the wrapper CLI) sends a `user.tool_approval` input item with `approval: { status: "allow" }` or `{ status: "deny", reason: "..." }` to resume.

**The Evidence Ledger** is the layer on top of the native gate. Before proposing any irreversible action, the agent calls `aegis-memory.record_evidence` with a structured object: cause (commit + confidence + cited evidence), impact (orders + revenue + window), validation (sandbox + error rates before/after + smoke results), proposed_action (tool + target + rationale). The dashboard reads the ledger via the `mcp-aegis-memory` server's plain HTTP `/ledger` endpoint and renders WHY → PROOF → IMPACT → VALIDATION → APPROVAL → ACTION in the approval card's body.

After the action executes (or is denied, or escalates), the agent calls `append_evidence_result` to close the loop with `status` and `error_rate_final`.

`risk-policy.yaml` is the auditable artifact that documents which selectors apply to which server. The wrapper CLI's `assert-policy` command asserts the policy is internally consistent (fail-closed) and that the policy matches the MCP configs actually registered with TrueForge. The CI workflow runs this assertion on every PR.

## 9. Multi-model routing

Two layers:

1. **Per-subagent override** — the root agent calls `create_sub_agent` with `model: "openai/gpt-5.6-luna"` for each of the four subagents. The root itself stays on `gpt-5.6-sol`.
2. **Mid-session root switch (operator-driven)** — the operator runs `aegis switch-model aegis-root <new-model>` between turns. The CLI hits `PUT /api/v1/agents/aegis-root` with `{ manifest: { model: { name: "<new-model>" } } }`. The NEXT turn in any session bound to `aegis-root` picks up the new model while keeping the full session history.

**Honest scope:** the agent itself cannot trigger the model switch — it cannot call arbitrary JavaScript. The switch is operator-driven, documented honestly in the README and the agent's system prompt.

## 10. Skills — honest limitations and the memory-MCP fallback

The architecture's original bet was that the agent would write a new TrueForge Skill after resolving an incident, and the next similar incident would load it. Research showed this is NOT possible:

- `SkillManifest.type` is `["git"]` only — no inline type, no local-path type.
- A Skill is ALWAYS a git repo at GitHub/GitLab, registered at config time via `PUT /api/v1/settings/skills`.
- The agent CAN write a `SKILL.md` to `/opt/tfy/skills/{name}/` in the sandbox, but the harness will NOT auto-discover it mid-session.

**AEGIS preserves the "got smarter" demo beat with a custom MCP server instead.** `packages/mcp-aegis-memory` exposes `write_runbook`, `read_runbook`, `list_runbooks`, plus the Evidence Ledger tools — backed by the host filesystem.

The five Skills in `skills/` are REAL TrueForge Skills — git-backed, registered at setup time. They are intentionally STRIPPED DOWN:

- `SEED-aegis-policy` — the risk policy loaded as a Skill (this one IS substantive — it's the auditable rule table).
- `SEED-timeout-regression` — symptom signature + safety constraints + available tools only. NO diagnosis steps.
- `SEED-bad-env-var` — same shape. NO diagnosis steps.
- `aegis-bisect` — the bisection algorithm packaged as a Skill, with `scripts/bisect_commits.sh` + `scripts/synthetic_load.js` + `scripts/primer_bisect.sh` inside.
- `aegis-shadow-rehearsal` — same pattern, with `scripts/shadow_rehearsal.sh` inside.

The diagnosis steps that the previous version put in the seed runbooks now live in LEARNED runbooks (written by `aegis-memory.write_runbook` after the incident resolves). The cold-start demo path loads the seed, then checks `aegis-memory` for learned runbooks. The audience sees the diagnosis ACTUALLY came from prior experience, not from the seed.

## 11. Failure modes

See `docs/failure-modes.md`:

- Bisector fails to converge → escalate with top-N candidate commits
- Business-impact number is zero → report false positive, do NOT propose any action
- Rollback doesn't recover metrics → do NOT propose another rollback, escalate
- Approval is denied → log the denial reason, escalate to the human with what was found
- Subagent fails or times out → retry once, escalate if retry fails
- Sandbox can't be provisioned → refuse to skip the safety step, escalate
- MCP server unreachable → refuse to proceed with degraded investigation, escalate

In every failure mode, the Evidence Ledger entry closes with the appropriate `status` and `notes` so the next operator has the prior decision context.
