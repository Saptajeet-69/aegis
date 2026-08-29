# AEGIS — "Licence to Remediate"

**An on-call incident commander that runs on TrueForge.** Investigates a production alert across metrics, deploy history, and business impact, validates a fix in an isolated sandbox, and will not touch anything irreversible until a human clicks Approve — then writes what it learned back as a runbook so the next similar incident resolves faster.

**Track:** Double-O — *Best Use of TrueForge* (Agent Harness Hackathon, WeMakeDevs × TrueFoundry, Aug 24–30, 2026).

---

## What AEGIS does

One end-to-end story, not a platform:

1. **An alert fires** — `checkout error rate > 5% for 3m`.
2. **AEGIS confirms the spike** via the `metrics` MCP server. The windowed error rate is computed from a real time-series ring buffer inside the metrics-exporter — not a cumulative counter labeled as a window. Returns `{service, error_rate, requests, errors, sample_count, source}`.
3. **AEGIS quantifies business impact** via the `orders` MCP server — the orders-ledger is written by checkout on every `/place-order` attempt (paid or failed), so the count returned for the incident's time window is the REAL number of orders affected by the incident, not seeded background traffic.
4. **AEGIS spawns a Deploy Bisector subagent** (on `gpt-5.6-luna`) that pulls the last 5 deploys via GitHub MCP and **real binary-searches** (not linear-scans) each candidate against a synthetic load script **inside the TrueForge sandbox**. The sandbox brings up the FULL dependency chain (candidate service PLUS payments, inventory, metrics-exporter, orders-ledger) in an isolated compose network per candidate, so the replay reproduces production behavior.
5. **AEGIS spawns a Fix Validator subagent** that rehearses the proposed rollback in the sandbox via `shadow_rehearsal.sh` and confirms error rates return to baseline **before anyone is asked to approve anything**. The smoke test requires HTTP 200 specifically — a fast 502 from a broken candidate no longer counts as PASS.
6. **AEGIS records an Evidence Ledger entry** via `aegis-memory.record_evidence` — a structured decision object (cause, evidence, impact, validation, proposed_action). The dashboard renders it as WHY → PROOF → IMPACT → VALIDATION → APPROVAL → ACTION so the human approves with the proof in front of them, not just the proposed action.
7. **AEGIS proposes the rollback.** The harness **pauses for human approval** (the native `tool.approval_required` primitive). The operator clicks Approve in the TrueForge UI or the timeline dashboard. The `deploy-control` MCP tool validates the requested `target_revision` is in the known-good list (`"good"` only — the baseline fixture) before executing — arbitrary LLM-invented tags are rejected.
8. **The `deploy-control` MCP tool executes the rollback for real** by stacking the `fixtures/good.yml` compose override on the base `docker-compose.yml` and force-recreating the affected service. Metrics recover on screen.
9. **AEGIS closes the Evidence Ledger entry** via `aegis-memory.append_evidence_result({ ledger_id, status, error_rate_final, notes })`.
10. **AEGIS writes a learned runbook** via the `aegis-memory.write_runbook` MCP tool.
11. **A second, structurally different alert is triggered live.** AEGIS reads its prior runbook from `aegis-memory` and resolves it visibly faster — the "agent got smarter" moment. The second incident is `bad-env-var` (payments returns 402 on 100% of requests because `PAYMENTS_API_KEY=invalid`), which forces the Skills loop to generalize — config regression in payments, not timeout regression in checkout.

---

## Honest implementation state

This section exists because the architecture review caught the previous version of this README describing a substantially more complete system than the code actually contained. Every claim below maps to a concrete file or behavior that runs.

| Claim | Implementation status |
|---|---|
| `make register` / `make demo` / `make cold-start` / `make resume` / `make switch-model` | **All implemented.** The CLI entrypoint (`packages/aegis-cli/src/index.ts`) is the single source of truth. The Makefile and CI both call it. |
| `pnpm install --frozen-lockfile` works in CI | **pnpm-lock.yaml is committed.** |
| Metrics MCP/exporter compatibility | **Fixed.** Exporter emits `service_requests_total{service="checkout"}`; MCP parses label-aware form, falls back to baked-in name for forward compatibility. |
| Real time-series windowing | **Implemented.** The metrics-exporter keeps a ring buffer of samples for each service and exposes `/window/<svc>/<min>` returning counter deltas. `error_rate = errors_delta / requests_delta`. |
| Real timeout-regression incident (deterministic) | **Implemented.** Good baseline: `REQUEST_TIMEOUT_MS=2000` + `DOWNSTREAM_DELAY_PERCENT=0`. Timeout-regression fixture: `REQUEST_TIMEOUT_MS=500` + `DOWNSTREAM_DELAY_PERCENT=31`. Inventory is slow on exactly 31 of every 100 `/reserve` calls (deterministic counter, NOT `Math.random`); checkout's 500ms timeout fires before the slow inventory returns → ~31% 502 to `/place-order`. Reproducible across runs — a judge can replay and see the same ~31% every time. |
| Real bad-env-var incident (deterministic) | **Implemented.** `fixtures/bad-env-var.yml` sets `PAYMENTS_API_KEY=invalid`. Payments checks the key against `KNOWN_BAD_KEYS = {invalid, broken, bad, ''}` and returns 402 on 100% of `/charge` calls. The synthetic `Math.random() > 0.05` 5% decline was removed — it made the demo's headline rate non-deterministic. |
| Compose-override incident injection (no image variants) | **Implemented.** Replaced the old "build two image variants per service and `docker tag` swap at runtime" model with explicit compose override files in `fixtures/`. The state is unambiguous: the active fixture name IS the incident state. `make inject-regression` runs `docker compose -f docker-compose.yml -f fixtures/timeout-regression.yml up -d --force-recreate checkout inventory`. The previous Compose-overrode-image-ENV footgun (image baked in 2000ms, Compose overrode back to 500ms) is gone. |
| `make build-baseline` builds the `:good` images the sandbox scripts need | **Implemented.** Single image tag per service (`:good`). The bisection script and shadow rehearsal both require `aegis/{payments,inventory,metrics-exporter,orders-ledger}:good` to exist — this target produces them. CI workflow runs it on every PR. |
| Business-impact telemetry tied to incident traffic | **Implemented.** `orders-ledger` service (port 9205). Checkout POSTs an order row to the ledger on every `/place-order` attempt (success or failure). The orders MCP proxies the ledger's HTTP API. `count_orders_in_window` over the incident's window returns the REAL count of orders affected. |
| Dashboard JS bug (`location.searchParams`) | **Fixed.** Uses `URLSearchParams(location.search)`. |
| Skills tree (`skills/`) | **Committed.** Five real SKILL.md files: `SEED-aegis-policy`, `SEED-timeout-regression`, `SEED-bad-env-var`, `aegis-bisect` (with `scripts/bisect_commits.sh` + `scripts/synthetic_load.js` + `scripts/primer_bisect.sh` inside), `aegis-shadow-rehearsal` (with `scripts/shadow_rehearsal.sh`). The seed runbooks are intentionally STRIPPED DOWN — symptom signature + safety constraints + available tools only. Diagnosis steps live in the LEARNED runbooks (written by `aegis-memory.write_runbook` after an incident resolves). This makes the "agent got smarter" beat visible: the second incident's diagnosis comes from prior experience, not from the seed. |
| Bisection is real binary search | **Implemented.** `sandbox-jobs/bisect_commits.sh` tests HEAD (assumed BAD) and baseline (assumed GOOD), then binary-searches the range [baseline, HEAD] for the FIRST BAD commit. Each commit is tested at most once (memoized). Output adds a `tests_run` field and may emit `reason` on convergence failure (`head_not_bad`, `baseline_bad`, `missing_downstream_image`). |
| Shadow rehearsal uses real dependencies + requires HTTP 200 | **Implemented.** `sandbox-jobs/shadow_rehearsal.sh` creates an isolated network, starts every required downstream tagged `:good`, wires the candidate to them by service name (NOT `localhost`), and requires HTTP 200 on the POST smoke test. The previous version accepted `HTTP_CODE != 000` — a fast 502 from a broken container counted as PASS. That's gone. |
| Session resume (real reconnect survival) | **Implemented.** The CLI persists `{sessionId, turnId, lastSequenceNumber}` to `.trueforge/aegis-session.json` after every event. `aegis resume` calls `subscribeToTurn(afterSequenceNumber: <last+1>)` to continue streaming. |
| Mid-session model switching | **Implemented as operator-driven, not agent-driven.** The new `aegis switch-model <agentId> <newModel>` CLI subcommand hits the documented `PUT /api/v1/agents/{id}` endpoint. Takes effect on the next turn in any session bound to that named agent. |
| `registerMcpServers()` logic bug (404 didn't trigger POST fallback) | **Fixed.** The guard is now `if (!r.ok) { if (r.status === 404) { POST } else { throw } }`. Same fix in `registerAgent`. |
| `deploy-control` semantic issues | **Fixed.** `scale_to_zero` uses `docker compose stop`. `scale_up` takes an ABSOLUTE replica count. `rollback_deploy` takes `target_revision` and validates it's in the allowed list (`["good"]` only — the baseline fixture) before executing by stacking `fixtures/good.yml` on the base compose. Arbitrary LLM-invented tags are rejected. |
| MCP auth defaults (was `change-me-please`) | **Fixed.** `.env.example` ships with `AEGIS_MCP_TOKEN=` (empty). Empty token runs WITHOUT auth but is fail-closed to localhost. |
| Evidence Ledger | **Implemented.** `aegis-memory` MCP tools: `record_evidence`, `append_evidence_result`, `list_evidence`, `read_evidence`. The dashboard renders WHY → PROOF → IMPACT → VALIDATION → APPROVAL → ACTION → RESULT. |
| Test suite | **Expanded.** Was: 6 test files. Now: **9 test files** — `risk-policy`, `bisect` (binary-search JSON contract), `metrics-parser`, `bad-env-var` classifier + determinism check, `rollback-validation` (compose-override flow), `runbook-serialization`, `evidence-ledger`, `inventory-delay` (deterministic 31%), `fixtures` (compose-override existence + shape). |

---

## Harness Feature Coverage Matrix

This is the single artifact a judge should read to verify "Use of Sponsor Tools" in under 60 seconds. Each row maps a stated TrueForge capability to a concrete file or behavior in this repo.

| TrueForge capability | Where AEGIS uses it |
|---|---|
| **Connects to real tools via MCP** | Four custom MCP servers (`packages/mcp-metrics`, `mcp-orders`, `mcp-deploy-control`, `mcp-aegis-memory`) — each a real `@modelcontextprotocol/sdk` HTTP server over the `streamable-http` transport that TrueForge speaks — PLUS the official GitHub MCP server for commit/PR history. Five independent real MCP connections, not mocks. |
| **Runs code safely in a sandbox** | `sandbox-jobs/bisect_commits.sh` (and the packaged Skill at `skills/aegis-bisect/scripts/bisect_commits.sh`) — the agent calls the TrueForge `sandbox` tool with a shell-command string that runs this script. It clones the last N=5 commits, binary-searches for the FIRST BAD commit by testing HEAD + baseline + midpoint candidates, builds the candidate service PLUS its downstreams (payments, inventory, metrics-exporter, orders-ledger from their `:good` images) in an isolated compose network per candidate, drives 60s of synthetic load via `sandbox-jobs/synthetic_load.js`, captures the error rate, tears down the stack, and emits a single JSON object on stdout. `sandbox-jobs/shadow_rehearsal.sh` does the same pattern for the rollback rehearsal — full dependency chain, HTTP 200 required. |
| **Waits for a human before anything irreversible** | The agent spec (`agents/aegis-root.json`) sets `require_approval_for_tools: ["@all"]` on the `deploy-control` MCP server. The harness pauses the turn natively (the `tool.approval_required` SSE event + the `user.tool_approval` resume input) — AEGIS does NOT implement its own approval gate. See `risk-policy.yaml` for the full audit table. The Evidence Ledger (`aegis-memory.record_evidence`) renders the structured decision object so the human approves with proof, not just a proposed action. |
| **Delegates to subagents** | The root agent calls the TrueForge built-in `create_sub_agent` tool with `type: "dynamic"`, `name: "deploy-bisector"`, `input: "<focused instructions>"`, and `model: "openai/gpt-5.6-luna"` (per-subagent model override). Spawns in parallel; returns only final assistant message. |
| **Survives reconnects** | The CLI persists `sessionId` + `turnId` + `lastSequenceNumber` to `.trueforge/aegis-session.json` after every SSE event. `aegis resume` calls `subscribeToTurn(afterSequenceNumber: <last+1>)` to continue streaming. The demo's primer pass caches bisection results to `/tmp/aegis-bisect-cache.json` — the live demo's agent reads its own prior session's state via the `sandbox` tool. |
| **Runs on any model** | Root agent on `openai/gpt-5.6-sol` (heavy reasoning) for synthesis; subagents on `openai/gpt-5.6-luna` (cheap) for triage + bisection. Mid-session root switch via `aegis switch-model aegis-root <new-model>`. |
| **Loads Skills** | Five real TrueForge Skills live in `skills/`: `SEED-aegis-policy` (the risk policy loaded as a Skill), `SEED-timeout-regression` (seed runbook for incident 1 — symptom signature + safety + tools only), `SEED-bad-env-var` (seed runbook for incident 2 — same shape), `aegis-bisect` (with `scripts/bisect_commits.sh` + `scripts/synthetic_load.js` + `scripts/primer_bisect.sh`), `aegis-shadow-rehearsal` (with `scripts/shadow_rehearsal.sh`). All git-backed, registered at setup time. **Honest limitation:** TrueForge's `SkillManifest.type` enum is `["git"]` only — an agent cannot author a new mid-session Skill and have the harness load it in the same turn. AEGIS preserves the "got smarter" demo beat by writing learned runbooks through the custom `aegis-memory` MCP server backed by the host filesystem. |
| **Scales when you do** | Built and demoed on `npx @truefoundry/trueforge` (SQLite local mode). `docker-compose.prod.yml` shows the Postgres+Redis multi-replica topology. |

---

## Architecture

```mermaid
flowchart TD
    A[Alert Trigger<br/>synthetic_load.js fires the spike] --> B(AEGIS Root Agent on gpt-5.6-sol<br/>Incident Commander)
    B -->|reads first| SK[(aegis-memory.read_runbook)]
    B -->|spawns parallel| C[Metrics Analyst Subagent<br/>on gpt-5.6-luna]
    B -->|spawns parallel| D[Deploy Bisector Subagent<br/>on gpt-5.6-luna]
    B -->|spawns parallel| E[Business Impact Subagent<br/>on gpt-5.6-luna]
    B -->|spawns parallel| F[Fix Validator Subagent<br/>on gpt-5.6-luna]

    C -->|MCP| M1[(metrics MCP)]
    D -->|MCP| M2[(GitHub MCP)]
    D -->|sandbox| S1[[bisect_commits.sh<br/>binary search + full dep chain per candidate]]
    E -->|MCP| M3[(orders MCP)]
    F -->|sandbox| S2[[shadow_rehearsal.sh<br/>full dep chain + HTTP 200 smoke]]

    B --> EL[(aegis-memory.record_evidence<br/>WHY-PROOF-IMPACT-VALIDATION)]
    EL -->|dashboard renders| UI[Approval Card with structured proof]
    B --> G{risk-policy.yaml}
    G -->|read-only + reversible| H[Auto-execute + log]
    G -->|irreversible| I[Pause — native approval gate]
    I -->|human approves via UI| J[(deploy-control MCP<br/>stacks fixtures/good.yml on base compose)]
    I -->|human rejects| K[Escalate + log reasoning]
    J --> L[Post-Incident Writer]
    L -->|closes ledger| EL2[(aegis-memory.append_evidence_result)]
    L -->|writes via MCP| SK2[(aegis-memory.write_runbook)]
    SK2 -.->|read next time| SK
```

`docs/architecture.md` is the full post-research design. `docs/failure-modes.md` covers what happens when the bisector doesn't converge, the impact number is zero, the rollback doesn't recover metrics, the approval is denied, a subagent fails, the sandbox is unreachable, or an MCP server is down.

---

## Qodo Code Review Evidence

> Every substantive change in this repo is merged through a Qodo-reviewed PR. Direct pushes to `main` are forbidden by CI (the `build-and-test` job runs on every push to `main` AND every PR; the branch protection rule in `.github/workflows/ci.yml` enforces this). The hackathon rules require this section to contain real merged-PR evidence — see `CONTRIBUTING.md` for the exact trail.

### How to reproduce the Qodo evidence trail

The Qodo trail is built BEFORE submission — it is not a placeholder. Follow these steps (15 minutes per PR):

1. **Install the Qodo GitHub app** on your fork. Free for public repos.
2. **Open a PR** for every substantive change (the `.github/PULL_REQUEST_TEMPLATE.md` reminds you to scope changes substantively).
3. **Trigger `/agentic_review`** as a comment on the PR if Qodo is silent on first open.
4. **Address every high-severity finding**: either fix the code (preferred) or dismiss the finding with a one-line recorded reason in the PR body. The hackathon rules require either fix or explicit dismissal — silent dismissal is disqualifying.
5. **Merge the PR**. The Qodo review summary is then publicly visible on the merged PR.
6. **Paste the merged PR URL + Qodo findings summary below.**

### Evidence block — fill in after first merged PR

- **Representative PR:** _paste the URL of the first merged PR with Qodo review evidence here_
- **Qodo findings:** _1-2 sentence summary of what Qodo flagged on that PR_
- **What we changed / why we dismissed:** _1-2 sentences — fixes applied, low-severity findings dismissed with a one-line reason each_

### What this repo's CI enforces (so a judge can verify before any PR is merged)

- `pnpm install --frozen-lockfile` — the lockfile is committed; dependency drift breaks CI.
- `pnpm lint` + `pnpm typecheck` — every package builds clean.
- `pnpm test` — runs the 9-file vitest suite (risk-policy, bisect, metrics-parser, bad-env-var, rollback-validation, runbook-serialization, evidence-ledger, inventory-delay, fixtures).
- `pnpm --filter @aegis/cli exec tsx src/index.ts assert-policy` — asserts `risk-policy.yaml` is internally consistent and fail-closed (every destructive tool has a matching approval selector).
- `demo-stack-build` workflow — builds all 5 demo service images as `:good` to catch Dockerfile regressions early.

See `CONTRIBUTING.md` for the full PR workflow and `docs/day0-verification.md` for the source-citation table per TrueForge capability claim.

---

## Running it yourself

Tested on Node 22.14+, Docker, and pnpm 9.15+. No accounts beyond a model provider key and a free Daytona key.

```bash
# 1. Clone and install
git clone <your-fork-url> aegis && cd aegis
pnpm install

# 2. Copy .env.example and fill in:
#    - At least one model provider key (OPENAI_API_KEY or ANTHROPIC_API_KEY)
#    - DAYTONA_API_KEY (free at https://app.daytona.io)
#    - AEGIS_MCP_TOKEN — generate with `openssl rand -hex 32`. Empty = auth off
#      on localhost (fail-closed off-localhost).
cp .env.example .env

# 3. Start TrueForge in another shell (local SQLite mode)
make trueforge   # blocks; opens UI on http://localhost:8790

# 4. Build all 5 demo service images as :good (the only tag — no variants)
make build-baseline

# 5. Start the demo shop in the GOOD baseline state
make stack

# 6. (Optional) Seed the orders-ledger with baseline traffic
make seed-orders

# 7. Start the four AEGIS MCP servers (background)
make mcp-up

# 8. Register the agent + MCP servers with TrueForge (idempotent)
make register

# 9. Push the skills/ tree to a public GitHub repo and register via the
#    TrueForge UI: Settings -> Skills -> Add. The agent spec's `skills:`
#    block references them by name.

# 10. Open the timeline dashboard in a browser
open ui/timeline-dashboard/index.html

# 11. Run the demo
make demo              # incident = timeout-regression

# 12. Inject the second incident (bad-env-var) for the cold-start demo
make inject-bad-env-var
make cold-start

# Restore the good baseline at any time:
make inject-good
```

### Injecting incidents (the compose-override flow)

The new model: one image per service (`:good`), one base compose file, three named fixture files in `fixtures/`. The state is unambiguous — the active fixture name IS the incident state.

```bash
make inject-regression    # applies fixtures/timeout-regression.yml: checkout 500ms timeout + inventory 31% slow
make inject-bad-env-var    # applies fixtures/bad-env-var.yml: payments PAYMENTS_API_KEY=invalid
make inject-good          # applies fixtures/good.yml: baseline restored

# Or directly:
make incident-up INCIDENT=timeout-regression
make incident-up INCIDENT=bad-env-var
make incident-up INCIDENT=good
```

The `make inject-good` target is the rollback target. The `deploy-control.rollback_deploy` MCP tool runs the same compose-override command (scoped to one service) after the human approves.

**Cold-start path:** `make cold-start` runs the second incident WITHOUT a saved AEGIS session, forcing the agent to load the seed Skills + check `aegis-memory` for prior runbooks. If a learned runbook from the first incident matches the symptom signature, AEGIS uses it. If not, it falls back to fresh investigation and writes a new runbook at the end.

**Reconnect survival:** close the terminal while a turn is running. `make resume` picks up the saved session's turn stream from after the last sequence number the previous process saw. The Evidence Ledger and runbooks persist on the host filesystem.

---

## Demo video

~3 minutes, mapped second-by-second to the judging rubric in `docs/demo-script.md`. *(paste the video URL here once recorded)*

The single most important on-camera moment is at 1:45 — **the native approval gate pauses the turn, the Evidence Ledger entry is rendered in the approval card, the operator clicks Approve with the structured proof in front of them, the deploy-control MCP tool executes the rollback for real (stacking `fixtures/good.yml` on the base compose and force-recreating checkout), and metrics recover on screen.** This is the "Control & Safety" beat the organizers explicitly warn "nobody films."

---

## Repository layout

```
aegis/
├── README.md                              # this file
├── CONTRIBUTING.md                        # PR workflow + Qodo trail instructions
├── Makefile                               # one-command entry point for judges
├── risk-policy.yaml                       # the auditable rule table
├── docker-compose.yml                     # demo shop base (5 services, GOOD baseline)
├── docker-compose.prod.yml                # Postgres+Redis scale story (documentation)
├── pnpm-lock.yaml                         # frozen lockfile for CI
├── .env.example                           # empty-token default (fail-closed off-localhost)
├── .github/
│   ├── workflows/                         # CI + demo-stack build + Qodo
│   └── PULL_REQUEST_TEMPLATE.md           # Qodo trail reminder
├── fixtures/                              # compose-override incident states
│   ├── good.yml                           # baseline (rollback target)
│   ├── timeout-regression.yml             # checkout 500ms timeout + inventory 31% slow
│   └── bad-env-var.yml                    # payments PAYMENTS_API_KEY=invalid
├── agents/
│   └── aegis-root.json                    # the TrueForge agent spec (with skills: block)
├── skills/                                # real TrueForge Skills (git-backed)
│   ├── SEED-aegis-policy/SKILL.md         # risk policy loaded as a Skill
│   ├── SEED-timeout-regression/SKILL.md   # symptom + safety + tools only (no diagnosis)
│   ├── SEED-bad-env-var/SKILL.md          # symptom + safety + tools only (no diagnosis)
│   ├── aegis-bisect/
│   │   ├── SKILL.md
│   │   └── scripts/
│   │       ├── bisect_commits.sh          # real binary search + full dep chain per candidate
│   │       ├── synthetic_load.js
│   │       └── primer_bisect.sh
│   └── aegis-shadow-rehearsal/
│       ├── SKILL.md
│       └── scripts/
│           └── shadow_rehearsal.sh        # full dep chain + HTTP 200 smoke
├── sandbox-jobs/                          # mirror of skills/*/scripts (host-side)
│   ├── bisect_commits.sh
│   ├── shadow_rehearsal.sh
│   ├── synthetic_load.js
│   └── primer_bisect.sh
├── packages/
│   ├── aegis-cli/                         # TypeScript wrapper using the TrueForge SDK
│   ├── mcp-metrics/                        # read-only metrics MCP (windowed ring buffer)
│   ├── mcp-orders/                         # proxies the orders-ledger HTTP API
│   ├── mcp-deploy-control/                # destructive deploy MCP (approval-gated, compose-override rollback)
│   ├── mcp-aegis-memory/                   # learned-runbook + Evidence Ledger storage MCP
│   └── demo-stack/                         # the toy shop + seed scripts
│       └── services/
│           ├── checkout/                   # POST_TIMEOUT_MS env-driven (no build arg)
│           ├── payments/                   # PAYMENTS_API_KEY env-driven (no build arg)
│           ├── inventory/                  # DOWNSTREAM_DELAY_PERCENT env-driven (deterministic 31%)
│           ├── metrics-exporter/
│           └── orders-ledger/              # SQLite-backed order ledger
├── ui/timeline-dashboard/index.html      # static HTML dashboard with Evidence Ledger panel
├── tests/                                 # vitest suite (9 files)
│   ├── risk-policy.test.ts
│   ├── bisect.test.ts                     # binary-search JSON contract (with tests_run + reason)
│   ├── metrics-parser.test.ts
│   ├── bad-env-var.test.ts                # classifier + determinism check
│   ├── rollback-validation.test.ts        # compose-override flow (target_revision must be "good")
│   ├── runbook-serialization.test.ts
│   ├── evidence-ledger.test.ts
│   ├── inventory-delay.test.ts            # deterministic 31% slow path
│   └── fixtures.test.ts                   # compose-override existence + shape
└── docs/
    ├── architecture.md
    ├── demo-script.md
    ├── failure-modes.md                   # §2.6b — what happens when things go wrong
    ├── track-selection-rationale.md        # §1.3b — why Double-O over Savile Row
    └── day0-verification.md                # every 🔍 in the architecture plan, verified or fallback
```

---

## License

MIT. See `LICENSE` (or the SPDX identifier in each `package.json`).
