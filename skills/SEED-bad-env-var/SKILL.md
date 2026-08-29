---
name: SEED-bad-env-var
description: Symptom signature + safety constraints + available tools for the bad-env-var incident (config regression in payments, NOT timeout regression in checkout). Forces the Skills loop to generalize across two structurally different incidents.
version: 0.2.0
type: git
---

# SEED — Bad Env Var (incident 2)

## Symptom signature

```
payments.402.rate.100_percent.post_deploy
```

Also surfaces as `checkout.error_rate.spike.post_deploy` because
checkout sees payments' 402 and returns 502 to the user — the symptom
surface is the same as the first incident. The generalization the
Skills loop must learn: when the symptom is on `checkout` but the
root cause is on `payments`, the bisection target must change.

## Safety constraints (from the risk policy)

- Likely remediation: `rollback_deploy({ service: "payments",
  target_revision: "good" })`. Same gate as incident 1 — pauses for
  human approval.
- Before calling `rollback_deploy`, AEGIS MUST:
  1. Call `deploy-control.list_known_revisions({ service: "payments" })`
     to confirm `"good"` is available.
  2. Call the TrueForge `sandbox` tool with
     `bash /opt/tfy/skills/aegis-shadow-rehearsal/scripts/shadow_rehearsal.sh payments good`
     and confirm `validated: true` with HTTP 200 on the smoke POST.
  3. Call `aegis-memory.record_evidence` with the structured decision
     object.
- After the action, close the loop via `aegis-memory.append_evidence_result`
  and write a runbook via `aegis-memory.write_runbook` — using a
  DIFFERENT symptom signature than the timeout-regression runbook so
  the next similar incident can look it up.

## Available tools

- `metrics.query_error_rate` for BOTH `checkout` and `payments` —
  the agent must confirm BOTH are spiking to detect the cross-service
  pattern that distinguishes this incident from a checkout-only
  timeout regression.
- `orders.count_orders_in_window` + `orders.revenue_in_window`.
- TrueForge `sandbox` tool with `bash /opt/tfy/skills/aegis-bisect/scripts/bisect_commits.sh <repo> payments 0.05`
  — bisect across the last N=5 commits of the PAYMENTS service (not
  checkout). The bisection script's `DOWNSTREAM_MAP` knows payments's
  downstreams are just `metrics-exporter` and `orders-ledger`.
- TrueForge `sandbox` tool with `bash /opt/tfy/skills/aegis-shadow-rehearsal/scripts/shadow_rehearsal.sh payments good`
  — smoke-test the rollback target.
- `deploy-control.rollback_deploy({ service: "payments", target_revision: "good" })` — gated.

## What is NOT in this seed

Diagnosis steps, the bad-commit SHA, and the observed error rate. The
seed intentionally omits these so the second incident's "agent got
smarter" beat is real: AEGIS reads the LEARNED runbook (written by
`aegis-memory.write_runbook` after the first incident) and adapts the
procedure to the new service + new failure mode. The seed only tells
the agent what symptom to recognize, what safety constraints apply,
and what tools are available.

## Cold-start demo path

`make cold-start` runs this incident WITHOUT a saved AEGIS session —
the agent must load the seed Skills and check `aegis-memory` for
prior runbooks. If a learned runbook matches the symptom signature,
AEGIS uses it; otherwise it falls back to fresh investigation and
writes a new runbook at the end.
