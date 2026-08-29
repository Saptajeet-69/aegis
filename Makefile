SHELL := /bin/bash
.DEFAULT_GOAL := help

# Load .env if present so make picks up ports/keys without exporting them by hand.
-include .env
export

PORTS        := CHECKOUT_PORT PAYMENTS_PORT INVENTORY_PORT METRICS_EXPORTER_PORT ORDERS_LEDGER_PORT
PORTS        += MCP_METRICS_PORT MCP_ORDERS_PORT MCP_DEPLOY_CONTROL_PORT MCP_AEGIS_MEMORY_PORT
TRUEFORGE_URL ?= $(TRUEFORGE_BASE_URL)

# All compose invocations stack the base file with zero or one fixture
# override. The fixtures/ directory ships three named incident states
# (good, timeout-regression, bad-env-var) — each is a single small YAML
# that overrides the env vars for the affected service(s). No image
# variants, no `docker tag` swapping, no build args. The state is
# unambiguous: the active fixture name IS the incident state.
COMPOSE_BASE      := docker-compose.yml
COMPOSE_FIXTURE   := fixtures/$(INCIDENT).yml

# Single image tag for every service: `:good`. The base compose file
# pins all five services to `:good`. There is no `:regressed` tag, no
# `:active` tag, no tag swapping at runtime. The `build-baseline`
# target builds all five `:good` images — it is the only image build
# target. Sandbox scripts (bisect, shadow rehearsal) reference the
# `:good` tag for downstreams; this target is what produces them.
.PHONY: help install build-baseline stack stack-good stack-bad \
        up down logs mcp-up mcp-down \
        trueforge seed-skills seed-orders \
        incident-up incident-down inject-regression inject-bad-env-var inject-good \
        register resume switch-model demo cold-start primer test typecheck lint clean \
        qodo-evidence

help: ## Show this help.
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z_-]+:.*?## / {printf "  \033[36m%-22s\033[0m %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## Install all workspace dependencies.
	pnpm install

build-baseline: ## Build all 5 demo services as aegis/<svc>:good. Required before bisect / shadow rehearsal.
	docker build -t aegis/checkout:good        ./packages/demo-stack/services/checkout
	docker build -t aegis/payments:good        ./packages/demo-stack/services/payments
	docker build -t aegis/inventory:good       ./packages/demo-stack/services/inventory
	docker build -t aegis/metrics-exporter:good ./packages/demo-stack/services/metrics-exporter
	docker build -t aegis/orders-ledger:good   ./packages/demo-stack/services/orders-ledger
	@echo "All 5 :good images built. Sandbox scripts can now reference them."

stack: build-baseline ## Build and start the demo shop in the GOOD baseline state.
	docker compose -f $(COMPOSE_BASE) up -d --force-recreate
	@echo "Demo stack up (good baseline). Healthchecks:"
	@for p in $(CHECKOUT_PORT) $(PAYMENTS_PORT) $(INVENTORY_PORT) $(METRICS_EXPORTER_PORT) $(ORDERS_LEDGER_PORT); do \
	  echo "  http://localhost:$$p/health"; \
	done

# Compose-override incident injection. Stacks a fixture YAML on the
# base compose and force-recreates the affected service(s). The fixture
# file's name IS the incident state — no image swapping, no env drift.
# Usage:  make incident-up INCIDENT=timeout-regression
incident-up: ## Apply a named incident fixture. Usage: make incident-up INCIDENT=timeout-regression
	@if [ -z "$(INCIDENT)" ]; then echo "usage: make incident-up INCIDENT=<good|timeout-regression|bad-env-var>"; exit 1; fi
	@if [ ! -f "$(COMPOSE_FIXTURE)" ]; then echo "unknown fixture: $(COMPOSE_FIXTURE)"; exit 1; fi
	@echo "[incident-up] applying fixture: $(COMPOSE_FIXTURE)"
	docker compose -f $(COMPOSE_BASE) -f $(COMPOSE_FIXTURE) up -d --force-recreate

incident-down: ## Tear down whatever fixture is active; restart in the good baseline.
	docker compose -f $(COMPOSE_BASE) -f fixtures/good.yml up -d --force-recreate
	@echo "[incident-down] restored to good baseline."

# Convenience aliases — the documented incident names map directly to
# fixture files. Each alias just calls `incident-up` with the right
# INCIDENT value, then force-recreates the specific service(s)
# affected by that fixture. (Compose's up --force-recreate without a
# service list recreates everything; passing the affected service(s)
# recreates only what the fixture changes, which is faster.)
inject-regression: ## Inject the timeout-regression incident (checkout + inventory).
	$(MAKE) incident-up INCIDENT=timeout-regression
	docker compose -f $(COMPOSE_BASE) -f fixtures/timeout-regression.yml up -d --force-recreate checkout inventory
	@echo "[inject-regression] checkout timeout=500ms + inventory 31% slow path active."

inject-bad-env-var: ## Inject the bad-env-var incident (payments).
	$(MAKE) incident-up INCIDENT=bad-env-var
	docker compose -f $(COMPOSE_BASE) -f fixtures/bad-env-var.yml up -d --force-recreate payments
	@echo "[inject-bad-env-var] payments PAYMENTS_API_KEY=invalid → 100% 402 on /charge."

inject-good: ## Restore the good baseline (the rollback target).
	$(MAKE) incident-up INCIDENT=good
	docker compose -f $(COMPOSE_BASE) -f fixtures/good.yml up -d --force-recreate checkout inventory payments
	@echo "[inject-good] good baseline restored across checkout, inventory, payments."

# Backwards-compat aliases. Older docs / CI may still call stack-good /
# stack-bad. They now both just call build-baseline — there are no
# separate image variants in the compose-override model.
stack-good: build-baseline ## Alias for build-baseline (was: build good image variants).
	@echo "[stack-good] now identical to build-baseline. Variant is runtime, not image."

stack-bad: build-baseline ## Alias for build-baseline (was: build regressed image variants).
	@echo "[stack-bad] now identical to build-baseline. Variant is runtime, not image."

up: stack mcp-up ## Start demo stack + AEGIS MCP servers.

down: mcp-down ## Stop everything.
	docker compose -f $(COMPOSE_BASE) down

logs: ## Tail demo stack logs.
	docker compose -f $(COMPOSE_BASE) logs -f --tail=50

mcp-up: ## Start the four AEGIS MCP servers (background, tsx for hot-reload during dev).
	@echo "Starting AEGIS MCP servers..."
	@pnpm --filter @aegis/mcp-metrics start &
	@pnpm --filter @aegis/mcp-orders start &
	@pnpm --filter @aegis/mcp-deploy-control start &
	@pnpm --filter @aegis/mcp-aegis-memory start &
	@wait

mcp-down: ## Stop the AEGIS MCP servers.
	-@pkill -f "tsx .*mcp-" || true

trueforge: ## Start TrueForge in local mode (npx). Blocks; run in another shell.
	npx @truefoundry/trueforge@latest --port 8790

seed-skills: ## Hint: the skills/ tree is registered with TrueForge via the UI (Settings → Skills → Add git repo).
	@echo "Seed Skills live in ./skills/. To register them with TrueForge:"
	@echo "  1. Push the ./skills/ tree to a public GitHub repo (e.g. your-handle/aegis-skills)."
	@echo "  2. In the TrueForge UI: Settings -> Skills -> Add. Point at the repo URL."
	@echo "  3. The agent spec's `skills:` block references them by name."

seed-orders: ## Seed the orders-ledger DB with baseline traffic (optional — the ledger is also written live by checkout).
	docker exec aegis-orders-ledger node -e "const http=require('http'); for(let i=0;i<200;i++){http.request({method:'POST',hostname:'localhost',port:9205,path:'/order',headers:{'content-type':'application/json'},timeout:1000},()=>{}).on('error',()=>{}).end(JSON.stringify({order_ref:'seed_'+i,amount_cents:499,status:i%5===0?'failed':'paid'}));}"

register: ## Register AEGIS agent + MCP servers with TrueForge. Idempotent.
	pnpm --filter @aegis/cli exec tsx src/index.ts register

demo: register ## Full demo: register + run first incident end-to-end. Blocks.
	pnpm --filter @aegis/cli exec tsx src/index.ts run-demo --incident timeout-regression

cold-start: ## Cold-start demo: agent starts from seed Skills only (no prior session).
	pnpm --filter @aegis/cli exec tsx src/index.ts run-demo --cold-start --incident bad-env-var

resume: ## Reconnect to the saved session's turn stream (real reconnect survival).
	pnpm --filter @aegis/cli exec tsx src/index.ts resume

switch-model: ## Operator-driven mid-session root model switch. Usage: make switch-model M=<model>
	@if [ -z "$(M)" ]; then echo "usage: make switch-model M=openai/gpt-5.6-sol"; exit 1; fi
	pnpm --filter @aegis/cli exec tsx src/index.ts switch-model aegis-root $(M)

primer: ## Cache bisection results before the live demo (so the 25-second slot fits).
	bash sandbox-jobs/primer_bisect.sh $(DEMO_STACK_REPO) checkout 0.05

test: ## Run the test suite (vitest).
	pnpm test

typecheck: ## TypeScript typecheck across the workspace.
	pnpm typecheck

lint: ## ESLint across the workspace.
	pnpm lint

clean: ## Remove build outputs, runbook store, evidence ledger, and session state.
	rm -rf packages/*/dist runbooks/*.md evidence-ledger/*.json .trueforge/aegis-session.json
	docker compose -f $(COMPOSE_BASE) down -v 2>/dev/null || true

qodo-evidence: ## Print the Qodo evidence block to paste into the README.
	@echo "Paste this block into README.md under ## Qodo Code Review Evidence:"
	@echo ""
	@echo "- Representative PR: <paste the merged PR URL>"
	@echo "- Qodo findings: <1-2 sentence summary>"
	@echo "- What we changed / why we dismissed: <1-2 sentences>"
	@echo ""
	@echo "Run /agentic_review on the PR if Qodo is silent on first open."
