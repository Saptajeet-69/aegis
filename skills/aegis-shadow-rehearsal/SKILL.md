---
name: aegis-shadow-rehearsal
description: Smoke-test the rollback target in an isolated sandbox BEFORE asking the human to approve anything. Stands up the candidate PLUS its full dependency chain on an isolated network and requires HTTP 200 (not just "any non-zero code") on the POST smoke test.
version: 0.2.0
type: git
---

# AEGIS Shadow Rehearsal Skill

## What this Skill provides

A shell script the agent invokes via the TrueForge `sandbox` tool:

```text
sandbox: bash /opt/tfy/skills/aegis-shadow-rehearsal/scripts/shadow_rehearsal.sh \
  <service-name> <target-image-tag>
```

The script:
1. Verifies the candidate image (`aegis/<svc>:<tag>`) exists. If not,
   emits `validated: false, error: image_not_found` and exits. The
   architecture review's P0-5 finding: the rollback target MUST be a
   previously-validated known-good revision, not an arbitrary LLM-
   invented tag.
2. Verifies every required downstream image (`aegis/<downstream>:good`)
   exists. Missing any one of them is a fail-closed abort — the
   sandbox cannot reproduce production behavior without the full
   dependency chain.
3. Creates an isolated docker network.
4. Starts every downstream on the network, wired to each other by
   service name.
5. Starts the candidate on the network, wired to the downstreams by
   service name (NOT `localhost` — the previous version fell back to
   `http://localhost:9102` inside the candidate container, where no
   service existed, so the smoke POST returned a fast 502 that the
   test accepted as PASS).
6. Runs 3 smoke tests against the candidate via the host's mapped
   port (19101):
     - `GET /health` → HTTP 200 with a JSON body containing `"ok"`.
     - `GET /metrics` → HTTP 200, body contains `service_requests_total`.
     - `POST /place-order` → HTTP 200 specifically (NOT just `!= 000`)
       within 1.5s.
7. Tears down the candidate + downstreams + network.
8. Emits a single JSON object on stdout.

## Output contract

```json
{
  "validated": true,
  "target_tag": "good",
  "smoke_results": [
    {"name": "health", "pass": true, "http": 200},
    {"name": "metrics", "pass": true, "http": 200},
    {"name": "place_order", "pass": true, "http": 200, "seconds": 0.42}
  ]
}
```

`validated: false` if ANY smoke test fails. The agent does NOT
propose the rollback when `validated: false`.

## Why HTTP 200 specifically

The previous version's smoke test accepted `HTTP_CODE != 000` as PASS
— meaning a fast 502 from a broken container (missing downstream,
bad env, etc.) counted as a successful rehearsal. That defeated the
entire Control & Safety story. The new contract: the POST MUST return
HTTP 200. A 502 means the candidate is broken; the rehearsal FAILS;
the agent does NOT propose the rollback.

## What this Skill does NOT do

- It does NOT call `rollback_deploy`. Validation is a separate step
  from the destructive action.
- It does NOT run in the host shell. The agent MUST call it via the
  TrueForge `sandbox` tool.
