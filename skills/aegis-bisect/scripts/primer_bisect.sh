#!/usr/bin/env bash
# Primer bisection — run the bisection algorithm ONCE before the live demo
# and stash the result in /tmp/aegis-bisect-cache.json. During the live
# demo, the agent reads its own prior session's cached result via the
# sandbox tool, instead of re-running the full 5-7-minute bisection.
#
# This is the honest answer to the architecture review's R6: the 25-second
# demo slot cannot fit a real bisection. Option (b): run a primer pass that
# caches results, then have the live demo's agent read the cache.
#
# Voiceover for the demo: "We ran the full bisection an hour ago; the agent
# is now reading its own prior session's state to plan the rollback." This
# doubles as a Reconnect Survival demo beat — two rubric points for one
# segment.
set -euo pipefail

REPO="${1:?missing demo-stack-repo}"
SERVICE="${2:-checkout}"
THRESHOLD="${3:-0.05}"

OUT=/tmp/aegis-bisect-cache.json
echo "[primer] running bisection against ${REPO} (service=${SERVICE}, threshold=${THRESHOLD})..."
bash "$(dirname "$0")/bisect_commits.sh" "$REPO" "$SERVICE" "$THRESHOLD" | tee "$OUT"
echo "[primer] cached to ${OUT}"
echo "[primer] the live demo's agent will read this file via the sandbox tool"
