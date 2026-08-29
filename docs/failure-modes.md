# Failure Modes (§2.6b — promised in the architecture review)

The original architecture plan walked only through the happy path: alert → spike confirmed → bad commit isolated → rollback rehearsed → approved → executed → recovered → Skill written. Real systems fail in interesting ways. Each failure mode below is a stronger Control & Safety story than the happy path, because each shows AEGIS *escalating* rather than acting — or, in FM-1's case, *correctly classifying* the regression type before acting.

## FM-1 — Bisector fails to converge → classify as code or config regression

The bisection script tests each of the last N=5 commits UNDER THE GOOD env config (REQUEST_TIMEOUT_MS=2000, DOWNSTREAM_DELAY_PERCENT=0 for the checkout service). Three outcomes:

### FM-1a — `converged=false, reason="head_not_bad"` → CONFIG regression

**Trigger:** All N=5 commits are GOOD under the good env config. HEAD itself doesn't cross the 5% threshold when run with the good env.

**Interpretation:** The bug is NOT in the code — it's in the currently-applied env config. In the demo, this is the expected outcome when the timeout-regression fixture (`fixtures/timeout-regression.yml`) is applied: the bad state is `REQUEST_TIMEOUT_MS=500 + DOWNSTREAM_DELAY_PERCENT=31`, set at runtime via compose override, not via a code change in git history.

**Agent behavior:**

1. AEGIS concludes: "config regression, not code regression."
2. AEGIS calls `deploy-control.list_known_revisions` to discover the available rollback targets (today: just `["good"]` — the baseline fixture).
3. AEGIS proposes `rollback_deploy({ service, target_revision: "good" })` — the deploy-control MCP stacks `fixtures/good.yml` on the base compose to revert the env.
4. Shadow rehearsal validates the rollback target in the sandbox. Then the native approval gate pauses for the human.

This is the HAPPY PATH for our demo — the bisection's job is to RULE OUT code regression so the agent can confidently propose a config rollback.

### FM-1b — `converged=false, reason="baseline_bad"` → widespread regression, ESCALATE

**Trigger:** Even the oldest commit in the window is BAD under the good env config. Either the regression predates the bisection window, or there's a downstream service regression that affects all candidate commits equally.

**Agent behavior:**

1. AEGIS does NOT propose a rollback. The risk-policy rule is: never propose an irreversible action without a confirmed bad commit.
2. AEGIS escalates to the human with a structured report:
   - The top-N candidate commits with their error rates
   - The conclusion: "the bug affects ALL recent commits — investigate deeper (likely a downstream service regression or a config drift older than the bisection window)"
   - A short list of next-step hypotheses the human can investigate manually (downstream service health, dependency version bump, infrastructure change)

**Why this scores Control & Safety:** the agent refuses to act on insufficient evidence. The native approval gate is the floor; this is the ceiling — the agent choosing not to ask.

### FM-1c — `converged=true` → CODE regression

**Trigger:** The bisection isolated a transition point — some commits are GOOD, some are BAD, under the same good env config. This means a code change introduced the regression.

**Agent behavior:**

1. AEGIS uses the bisection's `bad_commit` and `good_commit` SHAs in the Evidence Ledger's `cause.commit` and `validation` fields.
2. AEGIS proposes `rollback_deploy({ service, target_revision: "good" })` — even for a code regression, the rollback target is still `"good"` (the baseline image), because the bisection SHAs are sandbox-only artifacts that don't exist as image tags on the host.
3. Shadow rehearsal + native approval gate + execute + verify recovery.

This is the classical bisection outcome — but in our demo, this case doesn't fire because the bad state is a config regression, not a code regression. The agent's prompt still handles it correctly.

### FM-1d — Other convergence failures (missing_downstream_image, etc.)

**Trigger:** The bisection script emits `converged=false` with an `error` field (e.g., `missing_downstream_image`, `missing_load_script`, `no_commits`).

**Agent behavior:**

1. AEGIS surfaces the error to the human in the incident timeline.
2. AEGIS does NOT propose a rollback.
3. AEGIS escalates with a recommendation: "bisection infrastructure failure — restore the sandbox baseline (`make build-baseline`) and re-run the investigation."

## FM-2 — Business-impact number is zero

**Trigger:** `orders.count_orders_in_window` returns 0 for the alert's time window. Either the alert is a false positive, or the alert is real but no orders have been placed yet (e.g., a low-traffic period).

**Agent behavior:**

1. AEGIS reports the alert as a **likely false positive**.
2. AEGIS does NOT propose any action — not even a restart.
3. AEGIS writes a runbook with `confidence: low` and a `summary` of "alert fired, no business impact detected, likely false positive — investigate whether the alerting threshold is appropriate."
4. The next similar alert will check `aegis-memory` for this runbook first. If the operator confirms it was a false positive both times, the runbook can be promoted to high confidence.

**Why this scores Control & Safety:** the agent refuses to take destructive action when there's nothing to fix. The business-impact number isn't a vanity metric — it's the agent's evidence for whether the alert matters at all.

## FM-3 — Rollback doesn't recover metrics

**Trigger:** The human approves the rollback, `deploy-control.rollback_deploy` executes, but `metrics.query_error_rate` for `checkout` over the next 5 minutes shows the error rate did NOT return to baseline.

**Agent behavior:**

1. AEGIS does NOT propose another rollback. The risk-policy rule is: never propose the same action twice when the first one failed.
2. AEGIS escalates to the human with a structured report:
   - The rollback executed (timestamp, target tag)
   - The metrics timeline: error rate before rollback, immediately after, 60s after, 5min after
   - A short list of hypotheses: the regression is older than the previous deploy (so rollback didn't go back far enough), the regression is in a downstream service (not the one we rolled back), or there's a separate incident overlapping
3. AEGIS writes a runbook with `confidence: low` and a `summary` of "rollback did not recover — investigate deeper."

**Why this scores Control & Safety:** the agent recognizes its first hypothesis was wrong and refuses to compound the error. A junior on-call engineer would often propose "let's try rolling back further" — AEGIS refuses and escalates instead.

## FM-4 — Approval is denied

**Trigger:** The human clicks Deny on the approval card. They might have context the agent doesn't (e.g., a customer-impacting release is in flight, the rollback target itself has a known issue, the rollback would conflict with a deploy in progress).

**Agent behavior:**

1. The harness's native approval primitive handles this — AEGIS receives the denial reason in the `user.tool_approval` resume input.
2. AEGIS logs the denial reason in the incident timeline (visible to the next operator who picks up the incident).
3. AEGIS writes a runbook with `confidence: low` and a `summary` that includes the denial reason — so the next similar incident benefits from the prior operator's context.
4. AEGIS does NOT re-propose the same action. It either proposes a different action (if there's a safer alternative) or escalates.

**Why this scores Control & Safety:** the agent treats the human's denial as authoritative evidence, not an obstacle to overcome.

## FM-5 — Subagent fails or times out

**Trigger:** A `create_sub_agent` call returns an error, or the subagent's turn ends with `state.status: "error"`, or the SSE stream goes quiet for longer than the wrapper CLI's 60s inactivity timeout.

**Agent behavior:**

1. AEGIS retries the subagent ONCE with a slightly different `input` (e.g., explicitly scoped to the alert's time window, or with a smaller N=3 commits instead of N=5).
2. If the retry fails, AEGIS escalates to the human with what the subagent was supposed to find, what it returned (even partial), and a recommendation for manual investigation.
3. AEGIS does NOT silently swallow the failure — the incident timeline shows the subagent spawn, the error, and the retry.

**Why this scores Control & Safety:** a system that hides its own failures is dangerous. AEGIS surfaces every subagent failure as a first-class incident timeline event.

## FM-6 — Sandbox can't be provisioned (Daytona outage)

**Trigger:** The first `sandbox` tool call fails because the Daytona provider is down, the API key is invalid, or the harness can't push the release snapshot to the user's Daytona account.

**Agent behavior:**

1. AEGIS does NOT proceed with a "best-effort" investigation that skips the sandbox. The bisection and shadow rehearsal both REQUIRE the sandbox.
2. AEGIS escalates immediately: "Sandbox unavailable — cannot safely validate any remediation. Recommend manual investigation until sandbox is restored."
3. AEGIS writes a runbook with `confidence: low` noting the sandbox outage as the reason no remediation was proposed.

**Why this scores Control & Safety:** the agent refuses to skip its own safety step. A "best-effort" path that proposes a rollback without sandbox validation would defeat the entire Control & Safety story.

## FM-7 — MCP server unreachable

**Trigger:** A call to the metrics, orders, or deploy-control MCP server returns a connection error. The MCP server process is down, the port is wrong, or the auth header is missing.

**Agent behavior:**

1. AEGIS reports which MCP server is unreachable as the first action in the timeline.
2. AEGIS does NOT proceed with a degraded investigation that pretends the missing data isn't needed.
3. AEGIS escalates with a structured report: which MCP server is down, what data it would have provided, and a recommendation to restore the server before re-running the investigation.

**Why this scores Control & Safety:** partial data is worse than no data — the agent refuses to act on incomplete information.
