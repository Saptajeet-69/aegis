<!--
  PR template — every substantive change must follow the Qodo trail.
  See CONTRIBUTING.md for the full workflow.
-->

## Summary

<!-- 1-2 sentence summary of what this PR changes. -->

## Substantive change?

<!-- Check all that apply. "Substantive" = behavior or public API change. -->
- [ ] Change to `agents/aegis-root.json` or `risk-policy.yaml`
- [ ] Change to `packages/*/src/**` (CLI, MCP servers)
- [ ] Change to `sandbox-jobs/**` or `skills/*/scripts/**` (sandbox scripts)
- [ ] Change to `skills/*/SKILL.md` (Skills-as-memory)
- [ ] Change to `docker-compose.yml` or `fixtures/**` (incident fixtures)
- [ ] Change to `tests/**` (test suite)
- [ ] Documentation-only change (no Qodo review needed)

## Local checks passed

- [ ] `pnpm install --frozen-lockfile`
- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm test` (9 test files)
- [ ] `pnpm --filter @aegis/cli exec tsx src/index.ts assert-policy` (risk-policy fail-closed check)

## Qodo review trail

- [ ] The Qodo GitHub app is installed on this fork.
- [ ] Qodo auto-ran `/agentic_review` on this PR (or I commented `/agentic_review` to trigger it).
- [ ] Every high-severity finding is either:
  - [ ] Fixed in this PR (preferred), OR
  - [ ] Dismissed with a one-line recorded reason below.

### Qodo findings + my response

<!-- Fill in after the Qodo review runs. Example:

- HIGH: `packages/mcp-deploy-control/src/index.ts:148` — `execa` call
  with unsanitized user input. **Fixed** — added `z.string().regex(/^[a-z-]+$/)`
  to the rollback_deploy inputSchema.
- LOW: `packages/mcp-orders/src/index.ts:50` — missing JSDoc on the
  `count_orders_in_window` tool. **Dismissed** — the tool's
  `description` field already serves as the JSDoc-equivalent for MCP
  consumers; the redundant JSDoc would just drift from the
  description.
-->

## Honest demo impact

<!-- If this PR changes a behavior that the demo script (docs/demo-script.md)
relies on, note it here. The demo script must stay in sync with the code. -->

## Linked issue / follow-up

<!-- Optional. -->
