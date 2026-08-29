---
name: aegis-policy
description: The risk policy AEGIS loads at session start. Classifies every action as READ-ONLY, REVERSIBLE, or IRREVERSIBLE and pins which actions pause for human approval.
version: 0.2.0
type: git
---

# AEGIS Risk Policy (seed)

This Skill loads the auditable rule table from `risk-policy.yaml` at the
repo root. The wrapper CLI asserts the policy is internally consistent
(fail-closed) and matches the MCP configs actually registered with
TrueForge — see `tests/risk-policy.test.ts`.

## What the agent does with this Skill

1. **First call of every session:** `cat risk-policy.yaml` via the
   sandbox tool to load the rule table into context.
2. **Before every MCP tool call:** classify the call. If the call is
   on the `deploy-control` server, it ALWAYS pauses for human approval
   (the server's `require_approval_for_tools: ["@all"]` enforces this
   at the harness level — AEGIS does not implement its own gate).
3. **Before any irreversible action:** call `aegis-memory.record_evidence`
   with the structured decision object (cause, evidence, impact,
   validation, proposed_action). The dashboard reads the ledger and
   renders WHY → PROOF → IMPACT → VALIDATION → APPROVAL → ACTION so
   the human approves with the proof in front of them, not just the
   proposed action.

## Safety constraints

- `fail_closed: true` — any action whose effect triggers another action
  must be classified by the WORST action in the chain, not the first.
- `require_approval_for_tools: ["@all"]` on the `deploy-control` MCP
  server is non-negotiable. The CI test asserts this.
- The agent's system prompt explicitly forbids composing a sequence
  where a reversible action enables an irreversible one without
  re-classifying the chain as IRREVERSIBLE.

## Available tools (per server)

| Server | Approval | Tools |
|---|---|---|
| `metrics` | none (read-only) | `query_error_rate`, `query_p95_latency`, `list_active_alerts` |
| `orders` | none (read-only) | `count_orders_in_window`, `revenue_in_window` |
| `deploy-control` | `["all"]` — every call pauses | `rollback_deploy`, `restart_service`, `scale_to_zero`, `scale_up`, `list_service_replicas`, `list_known_revisions` |
| `aegis-memory` | none (the safest action AEGIS takes) | `write_runbook`, `read_runbook`, `list_runbooks`, `record_evidence`, `append_evidence_result`, `list_evidence`, `read_evidence` |
| `github` (catalog) | `["@read-only"]` | commit history, PR history, diffs |

## What is NOT in this seed

Diagnosis steps, fix recipes, and outcome notes are intentionally NOT
in the seed Skills. They live in the learned runbooks written by the
`aegis-memory.write_runbook` MCP tool after an incident resolves. The
distinction makes the "agent got smarter" demo beat visible: the seed
contains only the symptom signature + safety constraints + available
tools, so when the second incident loads a learned runbook the audience
sees the diagnosis ACTUALLY came from prior experience, not from the
seed.
