# Track Selection Rationale (§1.3b — promised in the architecture review)

## The constraint

The hackathon rules state one team can win a maximum of one track. Even if the team produces excellent UI work (which would qualify for Savile Row — Best UI) AND writes a blog post (which would qualify for Field Report), they cannot also win Double-O. Pick one.

## The expected-value math

For a solo or small team building AEGIS:

| Track | Prize | Competition intensity | Probability of winning (estimate) | Expected value |
|---|---|---|---|---|
| **Double-O** — Best Use of TrueForge | NVIDIA DGX Spark (~$5,000) | High — incident responder is the "hero project" the organizers steered ambitious teams toward; expect 5-10 strong competitors | ~15-25% | $750-$1,250 |
| **Q Branch** — Best Code Quality (Qodo trail) | Mac Mini (~$1,000) | Medium — every submission has to use Qodo, but only teams optimizing for it compete here | ~10-20% | $100-$200 |
| **Savile Row** — Best UI | iPad per team member (~$1,000 / member for a 2-person team) | Medium — UI is judged on demo + running app; AEGIS's timeline dashboard is competitive but not best-in-class | ~10-20% | $100-$200 / member |
| **Universal Exports** — Job interviews | N/A (jobs) | Independent of track wins | N/A | N/A |
| **Field Report** — Best blog post | Keychron keyboard (~$150) | Low — most teams won't write a blog post | ~30-50% | $45-$75 |
| **Radio traffic** — Top 10 social posts | Swag | Low | ~50% if entered | swag |

## Why Double-O

For a small team that wants to maximize hardware value AND can credibly compete on the "best use of sponsor tools" axis, Double-O has the highest expected value despite the lower win probability, because:

1. **AEGIS's structural design hits all 8 TrueForge capabilities for an internal reason, not as a checklist.** Every capability is used because the job requires it, not because the rubric mentions it. That's what "best use" actually means — not "most capabilities ticked" but "the capabilities are load-bearing, not decorative."
2. **The Skills-as-memory angle is genuinely original.** Almost no other team will use Skills as a learned-memory mechanism (even via the aegis-memory MCP fallback, since most teams won't have researched the `SkillManifest.type` limitation). This scores Creativity.
3. **The native approval gate is the on-camera moment the organizers explicitly warn "nobody films."** AEGIS makes it the emotional center of the demo. This scores Control & Safety — the criterion most teams will under-invest in.
4. **The descope priority order means even a partial build is a credible submission.** If the team only ships tier 1 of the descope list (root agent + one subagent + sandboxed bisection + approval gate), that alone is a legitimate, demoable Double-O entry.

## Why NOT Savile Row

AEGIS's timeline dashboard is a single static HTML file. It's good — it renders the SSE event stream as a structured timeline with a live approval card — but it's not best-in-class UI. To win Savile Row, the team would need to invest meaningfully more in the UI (real React app, polished design, multiple views). That's time not spent on the agent. The iPad-per-member prize is also smaller than the DGX Spark, so the math doesn't favor the pivot.

**Acknowledgment:** if the team is genuinely time-constrained at the start of the build and realizes the agent won't be done in time, pivoting to Savile Row is a credible Plan B — the UI work is already in scope and the agent scaffold can be repurposed as a "this is what we would have built" reference. But this is a fallback, not the primary plan.

## Why NOT Field Report

The architecture document you're reading is ~80% of a blog post already. Converting it to a publishable post (dev.to or personal site, tagging WeMakeDevs + TrueFoundry + Qodo) takes ~2 hours of editing.

BUT — the Field Report prize is a Keychron keyboard worth ~$150. Entering costs nothing but the time, but the team can't *win* Field Report if they win Double-O (one track max).

The decision: **enter Field Report anyway, but only as a participation play** — write the blog post, post it, tag the sponsors. Even if the team doesn't win the Field Report prize, the post is good marketing for next year's hackathon, good portfolio content, and good signal for the Universal Exports (job interviews) track, which is independent of track wins.

## Why NOT Q Branch

Qodo is mandatory for every submission — every team must use it, every substantive change must go through a Qodo-reviewed PR. So Q Branch isn't really a separate competition; it's a separate *judging lens* on the same codebase. AEGIS's code quality is good (TypeScript strict mode, zod-validated policy, vitest suite, CI on every PR) but the team isn't optimizing specifically for the Qodo trail (e.g., we're not running every PR through multiple review passes, we're not measuring review-coverage ratios).

The Mac Mini prize is also smaller than the DGX Spark, so the math doesn't favor pivoting here either.

## Recommendation

**Primary: Double-O.** The architecture is purpose-built for it.

**Participate (no pivot required): Field Report + Universal Exports + Radio traffic.** The blog post takes 2 hours; the social post takes 30 minutes; the job-track is automatic. None of these conflict with Double-O as a participation play, even though the team can only WIN one track.

**Fallback: Savile Row** — only if the agent build is meaningfully behind by Aug 27-28. The UI work is already in scope; a pivot is cheap if needed.
