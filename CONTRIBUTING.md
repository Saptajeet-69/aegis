# Contributing to AEGIS

This document defines the PR workflow every substantive change must
follow. The hackathon rules require **every substantive change** to go
through a Qodo-reviewed PR — direct pushes to `main` are forbidden by
the CI workflow at `.github/workflows/ci.yml`.

## Branch protection (enforced by CI)

- The `build-and-test` job runs on every push to `main` AND every PR.
- The `demo-stack-build` job runs on every PR that touches
  `packages/demo-stack/**` or `docker-compose.yml`.
- Both jobs MUST pass before merge. The branch protection rule on your
  fork should require both as required status checks.

## PR workflow (15 minutes per PR)

1. **Branch off `main`** with a descriptive name:
   ```bash
   git checkout -b fix/shadow-rehearsal-http-200
   ```

2. **Make the substantive change.** "Substantive" = anything that changes
   behavior or public API. Pure typo fixes in comments don't need a PR.

3. **Run local checks before pushing**:
   ```bash
   pnpm install --frozen-lockfile
   pnpm lint
   pnpm typecheck
   pnpm test                                    # 9-file vitest suite
   pnpm --filter @aegis/cli exec tsx src/index.ts assert-policy
   ```

4. **Push and open a PR.** Fill in the PR template (`.github/PULL_REQUEST_TEMPLATE.md`)
   — it reminds you of the Qodo trail.

5. **Install the Qodo GitHub app on your fork** (one-time setup, free
   for public repos). The app auto-runs `/agentic_review` on PR open.

6. **If Qodo is silent on first open**, comment `/agentic_review` on the PR
   manually.

7. **Address every high-severity finding**: either fix the code
   (preferred) OR dismiss the finding with a one-line recorded reason
   in the PR body. The hackathon rules require either fix or explicit
   dismissal — silent dismissal is disqualifying.

8. **Squash-merge the PR.** The merged commit on `main` now carries the
   Qodo review summary in its PR page on GitHub.

9. **Paste the merged PR URL + Qodo findings summary into the
   "Qodo Code Review Evidence" section of `README.md`.**

## What counts as a "substantive" change

- Any change to `agents/aegis-root.json`, `risk-policy.yaml`,
  `packages/*/src/**`, `sandbox-jobs/**`, `skills/*/SKILL.md`,
  `skills/*/scripts/**`, `docker-compose.yml`, `fixtures/**`, or
  `tests/**`.
- Pure documentation changes (`docs/**`, `README.md`, `CONTRIBUTING.md`)
  don't strictly require Qodo review — but if a doc change claims new
  behavior, the implementation that backs the claim must already be in
  a Qodo-reviewed PR.

## The Qodo trail — what judges look for

Per the hackathon rules (https://www.wemakedevs.org/hackathons/trueforge/rules):

- A public repository with the source code.
- At least one representative **merged** PR with meaningful hackathon
  code (not just config tweaks).
- Qodo review evidence — what Qodo found.
- What you changed in response, or intentionally dismissed (with a
  recorded reason).
- Follow-up review history.

The README's "Qodo Code Review Evidence" section is where the trail
lands. Fill it in AFTER your first merged PR. Before that, the section
exists as a placeholder that's honest about being a placeholder.

## Pre-submission checklist

Before the hackathon deadline:

- [ ] At least ONE merged PR with Qodo review evidence linked in README.
- [ ] All CI checks pass on `main`.
- [ ] `pnpm test` passes locally — 9 test files, 0 failures.
- [ ] `make build-baseline` produces all 5 `:good` images without errors.
- [ ] `make stack` brings up the demo shop; all 5 healthchecks pass.
- [ ] `make inject-regression` produces the ~31% checkout error rate
      (verifiable with `node sandbox-jobs/synthetic_load.js --url
      http://localhost:9101/place-order --rps 10 --seconds 60`).
- [ ] `make inject-bad-env-var` produces 100% 402 on payments /charge.
- [ ] `make inject-good` restores the baseline (0% errors).
- [ ] The dashboard at `ui/timeline-dashboard/index.html` opens and
      renders the Evidence Ledger panel.
- [ ] The demo video is recorded and linked in README.
