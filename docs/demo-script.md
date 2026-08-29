# 3-Minute Demo Script (mapped second-by-second to the judging rubric)

> The hackathon's judging rubric weighs six criteria **equally**: potential impact, creativity & originality, technical excellence, use of sponsor tools, control & safety, presentation. The demo video matters as much as the code. Every second of the demo should be earning a rubric point.

## Setup (before recording starts, ~10 minutes)

1. `cp .env.example .env` — fill in OPENAI_API_KEY + DAYTONA_API_KEY + generate AEGIS_MCP_TOKEN.
2. `pnpm install`
3. `make trueforge` — TrueForge UI on http://localhost:8790 (blocks; own shell).
4. `make build-baseline` — builds all 5 services as `:good` (the only tag).
5. `make stack` — demo shop up and healthy in the GOOD baseline state: checkout, payments, inventory, metrics-exporter, orders-ledger.
6. `make seed-orders` — baseline 5000 orders seeded into the ledger.
7. `make mcp-up` — four AEGIS MCP servers running.
8. `make register` — agent + MCP servers + Skills registered with TrueForge.
9. `make primer` — bisection cache written to `/tmp/aegis-bisect-cache.json` (run an hour before; takes 5-7 min).
10. `make inject-regression` — applies `fixtures/timeout-regression.yml`: checkout `REQUEST_TIMEOUT_MS=500` (was 2000), inventory `DOWNSTREAM_DELAY_PERCENT=31` (was 0). The 1200ms slow path now crosses the 500ms timeout on exactly 31 of every 100 `/place-order` calls → deterministic ~31% error rate.
11. `node sandbox-jobs/synthetic_load.js --url http://localhost:9101/place-order --rps 10 --seconds 60` — fire load so the error rate spikes. The agent's `list_active_alerts` will pick this up. The orders-ledger is being written by checkout, so the impact numbers will reflect REAL traffic.
12. Open `ui/timeline-dashboard/index.html` in a browser, sized to ~70% of screen width alongside the TrueForge chat UI.

## The demo (3:00 total)

### 0:00 — 0:20 — Incident appears (Potential Impact)

- 1 sentence: "This is AEGIS — an on-call incident commander running on TrueForge. Checkout error rate is ~31%. AEGIS will investigate, validate a fix in the sandbox, and pause for human approval before anything irreversible."
- On screen: the timeline dashboard, the alert firing, the Evidence Ledger panel on the right.

**Rubric hit:** Potential Impact — names the job (on-call incident commander) and the audience (any team that runs production).

### 0:20 — 0:45 — Metrics + business impact (Use of Sponsor Tools + Impact)

- The timeline shows `tool.call metrics.query_error_rate` returning `{service:"checkout", error_rate:0.31, sample_count:60}` (genuine windowed delta from the ring buffer, not a labeled cumulative counter).
- Then `tool.call orders.count_orders_in_window` returns `{count:340}` and `orders.revenue_in_window` returns `{revenue:2140}`.
- Voiceover: "AEGIS reaches four real MCP servers — three custom, plus the official GitHub MCP. The orders count is the REAL number of orders affected by the incident — the ledger is written by checkout on every /place-order attempt, paid or failed."

**Rubric hit:** Use of Sponsor Tools (real MCP calls happening live) + Potential Impact (the number that matters to a human).

### 0:45 — 1:20 — Subagent + sandbox bisection (Technical Excellence)

- The timeline shows `thread.created` for `deploy-bisector-...` on `gpt-5.6-luna` (per-subagent model override — first appearance of multi-model routing).
- Then `sandbox.created` and the bisection script running. Show the agent's tool call: `sandbox: bash /opt/tfy/skills/aegis-bisect/scripts/bisect_commits.sh <demo-stack-repo> checkout 0.05`.
- Voiceover: "AEGIS spawned a subagent on the cheap Luna model to bisect. The subagent pulled the last 5 deploys via GitHub MCP and **binary-searched** (not linear-scanned) each candidate against synthetic load **inside the TrueForge sandbox** — with the FULL dependency chain (payments, inventory, metrics-exporter, orders-ledger) stood up in an isolated compose network per candidate. We ran the full bisection an hour ago and cached the result — the agent is now reading its own prior session's state to plan the rollback. This is real reconnect survival, not theater."
- The timeline shows the agent reading `/tmp/aegis-bisect-cache.json` via the sandbox tool. The bisection result appears: `bad_commit: abc1234, good_commit: def5678, converged: true, tests_run: 4`.

**Rubric hit:** Technical Excellence (sandbox + real binary search + full-dependency-chain replay + per-subagent model routing + cached-result-as-reconnect-survival — multiple rubric points in one segment).

### 1:20 — 1:45 — Validation (Control & Safety + Technical Excellence)

- The timeline shows `tool.call sandbox: bash /opt/tfy/skills/aegis-shadow-rehearsal/scripts/shadow_rehearsal.sh checkout good`.
- The shadow rehearsal returns `{validated:true, smoke_results:[{name:"health",pass:true,http:200},{name:"metrics",pass:true,http:200},{name:"place_order",pass:true,http:200,seconds:0.42}]}`.
- Voiceover: "AEGIS validated the rollback in the sandbox BEFORE proposing it. The smoke test requires HTTP 200 specifically — a fast 502 from a broken candidate no longer counts as PASS. No one is asked to approve anything until the evidence is in."

**Rubric hit:** Control & Safety — the agent runs validation in the sandbox before any irreversible action.

### 1:45 — 2:15 — 🔒 Native TrueForge approval gate (Control & Safety — the hero shot)

- The timeline shows `tool.approval_required` — the harness's native primitive. The turn has paused.
- The right-side Evidence Ledger panel shows the structured decision object: WHY (the incident signature), PROOF (bad commit + confidence), IMPACT (340 orders + $2,140), VALIDATION (sandbox=passed, err 0.31→0.008), ACTION (rollback_deploy to "good"), APPROVAL (required — human decides).
- A purple "Licence Required" card appears in the dashboard with the Evidence Ledger entry rendered inline.
- On camera, the operator clicks the green **Approve** button.
- The turn resumes. The deploy-control MCP tool's `rollback_deploy` validates `target_revision == "good"` (the only allowed rollback target today), then runs `docker compose -f docker-compose.yml -f fixtures/good.yml up -d --force-recreate checkout` — stacking the good baseline fixture on the base compose to override the timeout-regression state.

**Rubric hit:** Control & Safety — the native approval primitive pausing the turn, the human clicking Approve with the structured evidence in front of them, the destructive action executing for real via the compose-override rollback. This is the beat the organizers explicitly warn "nobody films." AEGIS films it.

### 2:15 — 2:35 — Recovery (Technical Excellence)

- The timeline shows `tool.call metrics.query_error_rate` returning `0.0` (under 1%).
- The agent calls `aegis-memory.append_evidence_result({ ledger_id, status: "recovered", error_rate_final: 0.0 })` — the Evidence Ledger entry flips to "closed" in the dashboard.
- Voiceover: "Error rate returned to baseline within 90 seconds of the rollback. AEGIS confirmed recovery and closed the Evidence Ledger entry."

**Rubric hit:** Technical Excellence — the closed loop completes, and the agent records the result for the next operator.

### 2:35 — 2:55 — Second incident (Creativity & Originality — the climax)

- The operator runs `make inject-bad-env-var` (the second structurally-different incident — applies `fixtures/bad-env-var.yml`: payments `PAYMENTS_API_KEY=invalid` → 100% 402 on /charge) and types into the TrueForge chat: "Now payments is returning 402 on 100% of requests."
- The timeline shows the agent's FIRST tool call is `aegis-memory.read_runbook` with signature `"payments.402.rate.100_percent.post_deploy"`. The runbook returns `found: true`.
- Voiceover: "AEGIS loaded the runbook it wrote after the last incident. The seed Skills contain only the symptom signature + safety constraints + available tools — the diagnosis steps are LEARNED, not pre-baked. The second incident is structurally different — config regression in payments, not timeout regression in checkout — but the Skills loop generalizes the procedure: confirm both checkout AND payments are spiking, bisect payments (not checkout), validate, propose."
- The second incident resolves visibly faster — fewer tool calls, faster synthesis.

**Rubric hit:** Creativity & Originality — the Skills-as-memory loop demonstrated across two structurally different incidents. Almost no other team will use Skills as a learned-memory mechanism.

### 2:55 — 3:00 — Closing (Presentation)

- 1 sentence: "TrueForge ran the model calls, the MCP tools, the sandbox, the approval pause, the session persistence, and the Skills loading. We wrote the four custom MCP servers, the real binary-search bisection, the Evidence Ledger, the timeline dashboard, and the runbook memory. The harness did the work — AEGIS is the job."

**Rubric hit:** Presentation — clean close, names the harness-vs-team split explicitly.

## Production notes

- **Total runtime: 3:00.** Tight but achievable. If the live demo runs long on a segment, trim the closing to 1 sentence.
- **Pre-recorded bisection:** the primer pass (run an hour before) caches the bisection result so the live demo reads the cache rather than re-running. Honest voiceover discloses this. If you want to show a real bisection instead, allocate 0:45–2:00 (75 seconds) for it and cut the validation beat to 10 seconds.
- **Determinism:** the timeout-regression fixture produces EXACTLY 31% checkout error rate every run (inventory's slow path is `counter % 100 < 31`, deterministic). A judge can replay the demo and see the same number. The previous version's `Math.random() > 0.05` 5% decline was removed for this reason.
- **If the approval card doesn't appear on the first try:** stop the demo, do NOT fabricate it. A failed demo is recoverable; a faked demo is disqualifying. The honest move: "We hit a session-state issue — let me restart and try again." Judges respect this more than theater.
- **If the rollback doesn't recover metrics:** follow FM-3 in `docs/failure-modes.md` — escalate, do NOT propose another rollback. The Evidence Ledger entry closes with `status: "failed"`. This is actually a stronger Control & Safety story than the happy path.
- **Mid-session model switch (optional):** between the bisection and the synthesis phases, the operator can run `make switch-model M=openai/gpt-5.6-sol` to flip the root from the cheap model used during investigation to the heavy reasoning model used during synthesis. The next turn picks up the new model while preserving session history. This is operator-driven and documented honestly — the agent cannot call arbitrary JavaScript.
