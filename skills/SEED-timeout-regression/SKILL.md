---
name: SEED-timeout-regression
description: Symptom signature + safety constraints + available tools for the timeout-regression incident. Diagnosis steps are intentionally NOT in the seed — they are learned during investigation and written as a runbook via aegis-memory.write_runbook.
version: 0.2.0
type: git
---

# SEED — Timeout Regression (incident 1)

## Symptom signature

```
checkout.error_rate.spike.post_deploy
```

The alert fires when `metrics.query_error_rate({ service: "checkout",
window_minutes: 3 })` returns `error_rate > 0.05`. The windowed error
rate is computed from the metrics-exporter's ring buffer — a genuine
counter delta, not a labeled cumulative counter.

## Safety constraints (from the risk policy)

- This incident's likely remediation is `rollback_deploy({ service:
  "checkout", target_revision: "good" })`. That call is on the
  `deploy-control` MCP server, which has `require_approval_for_tools:
  ["@all"]`. The harness pauses the turn natively — AEGIS does not
  implement its own gate.
- Before calling `rollback_deploy`, AEGIS MUST:
  1. Call `deploy-control.list_known_revisions` to confirm `"good"` is
     in the available list. Arbitrary LLM-invented tags are rejected
     by the deploy-control server.
  2. Call the TrueForge `sandbox` tool with
     `bash /opt/tfy/skills/aegis-shadow-rehearsal/scripts/shadow_rehearsal.sh checkout good`
     and confirm `validated: true` with HTTP 200 on the smoke POST.
     The previous version's smoke test accepted any HTTP != 000 — the
     new contract requires HTTP 200 specifically.
  3. Call `aegis-memory.record_evidence` with the structured decision
     object so the dashboard renders WHY → PROOF → IMPACT → VALIDATION
     → APPROVAL → ACTION in the approval card's body.
- After the action executes, call `aegis-memory.append_evidence_result`
  with `status: "recovered" | "partial" | "failed"` and the final error
  rate.
- After resolution, call `aegis-memory.write_runbook` with the
  symptom signature, the diagnosis steps you actually followed, the
  fix, the outcome, and a confidence level. This is what the next
  similar incident will load via `aegis-memory.read_runbook`.

## Available tools

- `metrics.query_error_rate` — confirm the spike.
- `metrics.list_active_alerts` — list firing alerts.
- `orders.count_orders_in_window` — count affected orders over the
  incident's time window. The orders-ledger is written by checkout on
  every /place-order attempt — this is the REAL incident-impact count.
- `orders.revenue_in_window` — sum revenue at risk.
- TrueForge `sandbox` tool with `bash /opt/tfy/skills/aegis-bisect/scripts/bisect_commits.sh <repo> checkout 0.05`
  — real binary-search bisection across the last N=5 commits. Brings
  up the FULL dependency chain (payments, inventory,
  metrics-exporter, orders-ledger) on an isolated compose network per
  candidate.
- TrueForge `sandbox` tool with `bash /opt/tfy/skills/aegis-shadow-rehearsal/scripts/shadow_rehearsal.sh checkout good`
  — smoke-test the rollback target in an isolated sandbox BEFORE
  asking the human to approve anything.
- `deploy-control.rollback_deploy` — gated. Requires approval.

## What is NOT in this seed

Diagnosis steps, the bad-commit SHA, the rollback target's tag, and the
observed error rate are all learned during investigation. They are
written into a learned runbook by `aegis-memory.write_runbook` after
the incident resolves. The next similar incident loads the learned
runbook via `aegis-memory.read_runbook` — the audience sees the
diagnosis ACTUALLY came from prior experience, not from the seed.
