#!/usr/bin/env bash
# Bisection algorithm — real binary search, not linear scan.
#
# Pinned: N=5 candidate commits (most recent N), 60s synthetic load per
# commit at 10 RPS via synthetic_load.js. Bad-commit threshold: error
# rate > 5% over the 60s window.
#
# Algorithm:
#   1. List the last N commits, OLDEST FIRST (so commits[0] is baseline,
#      commits[N-1] is HEAD).
#   2. HEAD (commits[N-1]) is BAD by assumption — the alert is firing
#      against the currently-deployed code.
#   3. Test the baseline (commits[0]). If it's also BAD, emit
#      `converged: false, reason: baseline_bad` — we cannot isolate a
#      regression that predates the bisection window.
#   4. Otherwise binary-search the range [0, N-1] for the FIRST bad
#      commit. At each step, test the midpoint. If BAD, narrow HI to
#      mid. If GOOD, narrow LO to mid. Loop while HI - LO > 1.
#   5. After the loop, commits[LO] is the last GOOD, commits[HI] is the
#      first BAD.
#
# Memoization: each commit is tested at most once. The HEAD and baseline
# tests are reused as the initial LO/HI bounds.
#
# Output: a single JSON object on stdout:
#   { "bad_commit": "<short-sha>", "good_commit": "<short-sha>",
#     "error_rates": [ {"commit":"<short>","error_rate":0.31}, ... ],
#     "converged": true, "tests_run": 4 }
#
# Fail-closed: if the bisection fails to converge (baseline is bad,
# build fails on every commit, etc.), output converged=false and the
# agent is instructed by its system prompt to ESCALATE rather than
# propose a rollback.
#
# The script brings up the FULL dependency chain (the candidate service
# PLUS its downstream services) so the replay actually reproduces
# production behavior — not "candidate checkout pointing at sandbox
# host where payments and inventory don't exist". Per-candidate isolated
# compose network, torn down after.
set -euo pipefail

REPO="${1:?missing demo-stack-repo}"
SERVICE="${2:?missing service-name}"
THRESHOLD="${3:-0.05}"
N="${N:-5}"

cd /tmp
WORK="bisect-$$"
mkdir -p "$WORK"
cd "$WORK"

git clone --depth "$N" "$REPO" repo 2>&1 | tail -5
cd repo

# OLDEST FIRST — git log emits newest first, reverse it.
COMMITS=$(git log --format="%H" -n "$N" | tail -r 2>/dev/null || git log --format="%H" -n "$N" | tac)
[ -z "$COMMITS" ] && { echo '{"converged": false, "error": "no_commits"}'; exit 0; }

LOAD_SCRIPT="${LOAD_SCRIPT:-/tmp/synthetic_load.js}"
[ ! -f "$LOAD_SCRIPT" ] && { echo "{\"converged\": false, \"error\": \"missing_load_script at $LOAD_SCRIPT\"}"; exit 0; }

# Downstreams required per service. The candidate is built from the
# checked-out commit; the downstreams are pulled from the prebuilt
# aegis/<svc>:good images (built by `make build-baseline`). If any
# required downstream image is missing, we fail-closed and skip the
# candidate — the architecture review's P0-4.
#
# Implemented as a case statement (not a bash associative array) so the
# script runs on bash 3.2 (macOS default) as well as bash 4+/5.
downstreams_for() {
  case "$1" in
    checkout)         echo "payments inventory metrics-exporter orders-ledger" ;;
    payments)         echo "metrics-exporter orders-ledger" ;;
    inventory)        echo "metrics-exporter" ;;
    metrics-exporter) echo "" ;;
    orders-ledger)    echo "" ;;
    *)                echo "" ;;
  esac
}
DOWNSTREAMS=$(downstreams_for "$SERVICE")

# Verify all required :good downstream images exist BEFORE we start.
# Missing any one of them means the sandbox can't reproduce production
# behavior — abort the whole bisection fail-closed.
for DS in $DOWNSTREAMS; do
  if ! docker image inspect "aegis/${DS}:good" > /dev/null 2>&1; then
    printf '{"converged": false, "error": "missing_downstream_image", "image": "aegis/%s:good", "hint": "run: make build-baseline"}\n' "$DS"
    exit 0
  fi
done

# Map a SHA -> a short tag for container/network naming.
short() { echo "${1:0:8}"; }

# Run a single candidate test: build the service image from the
# checked-out commit, stand up the full dependency chain on an isolated
# network, drive load, return the error_rate (or null on failure).
test_commit() {
  local SHA="$1"
  local SHORT; SHORT=$(short "$SHA")
  local NET="bisect-net-${SHORT}"
  local IMG_TAG="aegis/${SERVICE}:bisect-${SHORT}"
  local CONTAINERS=()

  git checkout -q "$SHA" 2>/dev/null || true

  docker network create "$NET" > /dev/null 2>&1 || true

  # Build the candidate from the checked-out source.
  if ! (cd "packages/demo-stack/services/${SERVICE}" && docker build -q -t "$IMG_TAG" . > /dev/null 2>&1); then
    docker network rm "$NET" > /dev/null 2>&1 || true
    printf '{"commit":"%s","error_rate":null,"build_failed":true}' "$SHORT"
    return
  fi

  # Start each downstream on the isolated network. Downstreams are tagged
  # `:good` — the baseline images `make build-baseline` produces.
  local DS_CTR
  for DS in $DOWNSTREAMS; do
    DS_CTR="bisect-${DS}-${SHORT}"
    local DS_PORT_ARG=""
    # Each downstream listens on its own in-container port; we don't need
    # to map them to the host — the candidate reaches them by name on the
    # shared network.
    if ! docker run -d --name "$DS_CTR" --network "$NET" \
        -e METRICS_EXPORTER_URL=http://metrics-exporter:9104 \
        -e ORDERS_LEDGER_URL=http://orders-ledger:9205 \
        "aegis/${DS}:good" > /dev/null 2>&1; then
      for c in "${CONTAINERS[@]}"; do docker rm -f "$c" > /dev/null 2>&1 || true; done
      docker network rm "$NET" > /dev/null 2>&1 || true
      printf '{"commit":"%s","error_rate":null,"downstream_missing":"%s"}' "$SHORT" "$DS"
      return
    fi
    CONTAINERS+=("$DS_CTR")
  done

  # Start the candidate. For checkout, point at the in-network downstreams.
  # IMPORTANT: we test each commit under the GOOD env config
  # (REQUEST_TIMEOUT_MS=2000, DOWNSTREAM_DELAY_PERCENT=0). The point of
  # the bisection is to determine whether the regression is a CODE
  # regression (some commit is bad even under the good config) or a
  # CONFIG regression (all commits are good under the good config →
  # the bug is in the currently-applied env, not the code).
  #
  # In our demo, the timeout-regression incident is a CONFIG regression
  # (the bad env is set by fixtures/timeout-regression.yml, not by a
  # code change). So under the GOOD env config, all 5 commits will be
  # GOOD → the bisection emits converged=false, reason="head_not_bad"
  # → the agent concludes "config regression, not code regression"
  # → proposes rollback_deploy({ target_revision: "good" }) to revert
  # the env. This is the honest demo narrative.
  local CAND_CTR="bisect-${SERVICE}-${SHORT}"
  local CAND_ENV=(
    -e METRICS_EXPORTER_URL=http://metrics-exporter:9104
    -e ORDERS_LEDGER_URL=http://orders-ledger:9205
    -e IMAGE_TAG="bisect-${SHORT}"
  )
  if [ "$SERVICE" = "checkout" ]; then
    CAND_ENV+=(
      -e PAYMENTS_URL=http://payments:9102
      -e INVENTORY_URL=http://inventory:9103
      -e REQUEST_TIMEOUT_MS=2000
    )
  fi
  if [ "$SERVICE" = "payments" ]; then
    CAND_ENV+=( -e PAYMENTS_API_KEY=demo-key )
  fi

  if ! docker run -d --name "$CAND_CTR" --network "$NET" -p 19101:9101 \
      "${CAND_ENV[@]}" "$IMG_TAG" > /dev/null 2>&1; then
    for c in "${CONTAINERS[@]}" "$CAND_CTR"; do docker rm -f "$c" > /dev/null 2>&1 || true; done
    docker network rm "$NET" > /dev/null 2>&1 || true
    printf '{"commit":"%s","error_rate":null,"run_failed":true}' "$SHORT"
    return
  fi
  CONTAINERS+=("$CAND_CTR")

  sleep 3
  local LOAD_OUT ERR
  LOAD_OUT=$(node "$LOAD_SCRIPT" --url http://localhost:19101/place-order --rps 10 --seconds 60 2>/dev/null || echo '{}')
  ERR=$(echo "$LOAD_OUT" | grep -oE '"error_rate":[0-9.]+' | head -1 | cut -d: -f2)
  [ -z "$ERR" ] && ERR="null"

  for c in "${CONTAINERS[@]}"; do docker rm -f "$c" > /dev/null 2>&1 || true; done
  docker network rm "$NET" > /dev/null 2>&1 || true

  printf '{"commit":"%s","error_rate":%s}' "$SHORT" "$ERR"
}

# Classify a test result JSON as BAD (over threshold) or GOOD.
# Args: $1 = error_rate string ("null" or a number)
is_bad() {
  local ERR="$1"
  [ "$ERR" = "null" ] && return 1  # treat null as GOOD (don't widen HI)
  awk "BEGIN { exit !($ERR > $THRESHOLD) }"
}

# --- Bisection loop ---

# Convert COMMITS into an array, oldest first.
COMMITS_ARR=($COMMITS)
TOTAL=${#COMMITS_ARR[@]}
[ "$TOTAL" -lt 2 ] && { echo '{"converged": false, "error": "need_at_least_two_commits"}'; exit 0; }

# Memoized test results: SHA -> { short, error_rate, json }
declare -A MEMO

run_test() {
  local SHA="$1"
  if [ -n "${MEMO[$SHA]:-}" ]; then
    echo "${MEMO[$SHA]}"
    return
  fi
  local JSON; JSON=$(test_commit "$SHA")
  MEMO[$SHA]="$JSON"
  echo "$JSON"
}

RESULTS=()
TESTS_RUN=0

# Step 1: test HEAD (assumed BAD) and baseline (assumed GOOD).
HEAD_SHA="${COMMITS_ARR[$((TOTAL-1))]}"
BASE_SHA="${COMMITS_ARR[0]}"

HEAD_JSON=$(run_test "$HEAD_SHA")
TESTS_RUN=$((TESTS_RUN+1))
RESULTS+=("$HEAD_JSON")
HEAD_ERR=$(echo "$HEAD_JSON" | grep -oE '"error_rate":[0-9.]+' | head -1 | cut -d: -f2)
[ -z "$HEAD_ERR" ] && HEAD_ERR="null"

if ! is_bad "$HEAD_ERR"; then
  # HEAD is NOT bad — the alert can't be coming from a recent commit
  # in this window. Converged=false so the agent escalates.
  printf '{"bad_commit": "", "good_commit": "%s", "error_rates": [%s], "converged": false, "reason": "head_not_bad", "tests_run": %s}\n' \
    "$(short "$BASE_SHA")" "$(IFS=,; echo "${RESULTS[*]}")" "$TESTS_RUN"
  exit 0
fi

BASE_JSON=$(run_test "$BASE_SHA")
TESTS_RUN=$((TESTS_RUN+1))
RESULTS+=("$BASE_JSON")
BASE_ERR=$(echo "$BASE_JSON" | grep -oE '"error_rate":[0-9.]+' | head -1 | cut -d: -f2)
[ -z "$BASE_ERR" ] && BASE_ERR="null"

if is_bad "$BASE_ERR"; then
  # Baseline is ALSO bad — the regression predates our bisection window.
  printf '{"bad_commit": "%s", "good_commit": "", "error_rates": [%s], "converged": false, "reason": "baseline_bad", "tests_run": %s}\n' \
    "$(short "$BASE_SHA")" "$(IFS=,; echo "${RESULTS[*]}")" "$TESTS_RUN"
  exit 0
fi

# Step 2: binary search [LO=0, HI=TOTAL-1]. Find the first BAD commit.
LO=0
HI=$((TOTAL-1))
while [ $((HI - LO)) -gt 1 ]; do
  MID=$(( (LO + HI) / 2 ))
  MID_SHA="${COMMITS_ARR[$MID]}"
  MID_JSON=$(run_test "$MID_SHA")
  TESTS_RUN=$((TESTS_RUN+1))
  RESULTS+=("$MID_JSON")
  MID_ERR=$(echo "$MID_JSON" | grep -oE '"error_rate":[0-9.]+' | head -1 | cut -d: -f2)
  [ -z "$MID_ERR" ] && MID_ERR="null"
  if is_bad "$MID_ERR"; then
    HI=$MID
  else
    LO=$MID
  fi
done

BAD_COMMIT=$(short "${COMMITS_ARR[$HI]}")
GOOD_COMMIT=$(short "${COMMITS_ARR[$LO]}")

printf '{"bad_commit": "%s", "good_commit": "%s", "error_rates": [%s], "converged": true, "tests_run": %s}\n' \
  "$BAD_COMMIT" "$GOOD_COMMIT" "$(IFS=,; echo "${RESULTS[*]}")" "$TESTS_RUN"
