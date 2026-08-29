#!/usr/bin/env bash
# Shadow-environment rollback rehearsal — full-dependency-chain smoke
# validation in an isolated compose network.
#
# Stands up the candidate service at the target git-tagged image PLUS
# every downstream it needs (payments, inventory, metrics-exporter,
# orders-ledger) on an isolated network. Runs 3 smoke tests against the
# candidate. Emits a single JSON object on stdout. The agent parses it
# and only proposes the rollback if validated=true.
#
# Smoke tests:
#   1. /health returns HTTP 200 with a parseable JSON body
#   2. /metrics returns HTTP 200 and exposes service_requests_total
#   3. /place-order returns HTTP 200 (NOT just "any non-zero code")
#      within 1.5s. The previous version accepted any HTTP != 000 as
#      PASS — which let a fast 502 from a broken container (e.g.
#      missing downstream) count as a successful rehearsal. The new
#      contract requires HTTP 200 specifically. (Architecture review
#      P0-5: shadow rehearsal can report success when the service is
#      actually broken.)
#
# The agent calls this from the TrueForge sandbox tool with:
#
#   bash /opt/tfy/skills/aegis-shadow-rehearsal/scripts/shadow_rehearsal.sh \
#     <service-name> <target-image-tag>
#
# Output: a single JSON object on stdout:
#   { "validated": true, "target_tag": "good",
#     "smoke_results": [{"name":"health","pass":true},
#                       {"name":"metrics","pass":true},
#                       {"name":"place_order","pass":true,"http":200,"seconds":0.42}] }
set -euo pipefail

SERVICE="${1:?missing service-name}"
TARGET_TAG="${2:?missing target-image-tag}"

IMG="aegis/${SERVICE}:${TARGET_TAG}"
CONTAINER="shadow-${SERVICE}-${TARGET_TAG}"
NET="shadow-net-${SERVICE}-${TARGET_TAG}"

# Pre-flight: verify the target image exists. The architecture review
# flagged that the rollback target must be a previously-validated
# known-good revision (typically `good`), not an LLM-invented tag.
if ! docker image inspect "$IMG" > /dev/null 2>&1; then
  printf '{"validated": false, "error": "image_not_found", "image": "%s", "hint": "call deploy-control.list_known_revisions to discover available tags"}\n' "$IMG"
  exit 0
fi

# Downstreams the candidate needs. Mirrors bisect_commits.sh's map.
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

# Pre-flight: every required downstream image must exist (tagged `:good`).
# Missing any one of them means we cannot reproduce production behavior
# in the sandbox — fail-closed.
for DS in $DOWNSTREAMS; do
  if ! docker image inspect "aegis/${DS}:good" > /dev/null 2>&1; then
    printf '{"validated": false, "error": "missing_downstream_image", "image": "aegis/%s:good", "hint": "run: make build-baseline"}\n' "$DS"
    exit 0
  fi
done

# Cleanup any prior shadow container + network with the same name.
docker rm -f "$CONTAINER" > /dev/null 2>&1 || true
docker network rm "$NET" > /dev/null 2>&1 || true

docker network create "$NET" > /dev/null 2>&1 || true

CONTAINERS=()

# Start downstreams on the isolated network. Each downstream is tagged
# `:good`. They wire to each other by service name on the network.
for DS in $DOWNSTREAMS; do
  DS_CTR="shadow-${DS}-${SERVICE}-${TARGET_TAG}"
  if ! docker run -d --name "$DS_CTR" --network "$NET" \
      -e METRICS_EXPORTER_URL=http://metrics-exporter:9104 \
      -e ORDERS_LEDGER_URL=http://orders-ledger:9205 \
      "aegis/${DS}:good" > /dev/null 2>&1; then
    for c in "${CONTAINERS[@]}"; do docker rm -f "$c" > /dev/null 2>&1 || true; done
    docker network rm "$NET" > /dev/null 2>&1 || true
    printf '{"validated": false, "error": "downstream_start_failed", "downstream": "%s"}\n' "$DS"
    exit 0
  fi
  CONTAINERS+=("$DS_CTR")
done

# Start the candidate on the same isolated network. The candidate's
# PAYMENTS_URL / INVENTORY_URL / etc. point at the in-network names
# (payments, inventory, ...) — NOT at host ports that don't exist
# inside the candidate container. (Architecture review P0-5: the old
# version fell back to http://localhost:9102 inside the container,
# where no service exists, so the smoke POST returned a fast 502 that
# the test accepted as PASS.)
CAND_ENV=(
  -e METRICS_EXPORTER_URL=http://metrics-exporter:9104
  -e ORDERS_LEDGER_URL=http://orders-ledger:9205
  -e IMAGE_TAG="$TARGET_TAG"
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

if ! docker run -d --name "$CONTAINER" --network "$NET" -p 19101:9101 \
    "${CAND_ENV[@]}" "$IMG" > /dev/null 2>&1; then
  for c in "${CONTAINERS[@]}" "$CONTAINER"; do docker rm -f "$c" > /dev/null 2>&1 || true; done
  docker network rm "$NET" > /dev/null 2>&1 || true
  printf '{"validated": false, "error": "container_start_failed"}\n'
  exit 0
fi
CONTAINERS+=("$CONTAINER")

# Give the candidate + downstreams a moment to bind their ports.
sleep 3

RESULTS=()

# Smoke 1: health — must return HTTP 200 with a JSON body.
H_HTTP=$(curl -s -o /tmp/aegis_shadow_health -w "%{http_code}" -m 5 "http://localhost:19101/health" 2>/dev/null || echo "000")
H_BODY=$(cat /tmp/aegis_shadow_health 2>/dev/null || echo '')
if [ "$H_HTTP" = "200" ] && echo "$H_BODY" | grep -q '"ok"'; then
  RESULTS+=('{"name":"health","pass":true,"http":200}')
else
  RESULTS+=("{\"name\":\"health\",\"pass\":false,\"http\":$H_HTTP}")
fi

# Smoke 2: metrics — must return HTTP 200 and expose service_requests_total.
M_HTTP=$(curl -s -o /tmp/aegis_shadow_metrics -w "%{http_code}" -m 5 "http://localhost:19101/metrics" 2>/dev/null || echo "000")
M_BODY=$(cat /tmp/aegis_shadow_metrics 2>/dev/null || echo '')
if [ "$M_HTTP" = "200" ] && echo "$M_BODY" | grep -q "service_requests_total"; then
  RESULTS+=('{"name":"metrics","pass":true,"http":200}')
else
  RESULTS+=("{\"name\":\"metrics\",\"pass\":false,\"http\":$M_HTTP}")
fi

# Smoke 3: one POST /place-order. Must return HTTP 200 specifically.
# A 502 from a broken checkout (missing downstream, bad env, etc.)
# is NOT a pass — that was the architecture review's P0-5 finding.
P_HTTP=$(curl -s -o /dev/null -w "%{http_code} %{time_total}" -m 10 \
  -X POST "http://localhost:19101/place-order" \
  -H "content-type: application/json" \
  -d '{"sku":"demo","qty":1,"amount":499}' 2>/dev/null || echo "000 0")
P_CODE=$(echo "$P_HTTP" | awk '{print $1}')
P_TIME=$(echo "$P_HTTP" | awk '{print $2}')
if [ "$P_CODE" = "200" ] && awk "BEGIN { exit !($P_TIME < 1.5) }"; then
  RESULTS+=("{\"name\":\"place_order\",\"pass\":true,\"http\":$P_CODE,\"seconds\":$P_TIME}")
else
  RESULTS+=("{\"name\":\"place_order\",\"pass\":false,\"http\":$P_CODE,\"seconds\":$P_TIME}")
fi

# Teardown: candidate + downstreams + network.
for c in "${CONTAINERS[@]}"; do docker rm -f "$c" > /dev/null 2>&1 || true; done
docker network rm "$NET" > /dev/null 2>&1 || true
rm -f /tmp/aegis_shadow_health /tmp/aegis_shadow_metrics 2>/dev/null || true

VALIDATED=true
for R in "${RESULTS[@]}"; do
  echo "$R" | grep -q '"pass":false' && VALIDATED=false
done

printf '{"validated": %s, "target_tag": "%s", "smoke_results": [%s]}\n' \
  "$VALIDATED" "$TARGET_TAG" "$(IFS=,; echo "${RESULTS[*]}")"
