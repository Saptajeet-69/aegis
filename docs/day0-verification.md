# Day-0 Verification (every 🔍 assumption in the architecture plan, verified or fallback)

> The original architecture plan flagged several things to verify live on Day 0 against `trueforge.dev` and `github.com/truefoundry/trueforge`. This document records the verification result for each, with the source URL, the actual finding, and the fallback if the assumption was wrong.

## Verification method

All claims sourced to first-hand fetches (HTTP 200):
- `https://raw.githubusercontent.com/truefoundry/trueforge/main/README.md`
- `https://raw.githubusercontent.com/truefoundry/trueforge/main/package.json`
- `https://registry.npmjs.org/@truefoundry/trueforge`
- `https://registry.npmjs.org/@truefoundry/trueforge-sdk`
- `https://trueforge.dev/llms.txt` (docs index)
- All 18 doc pages listed in `llms.txt`
- `https://trueforge.dev/openapi.json` (206 KB canonical spec)
- The three shipped YAML catalogs at `packages/trueforge/catalog/{mcp,model,skill}-catalog.yaml`

Full research report with verbatim quotes for every claim is in `/home/z/my-project/worklog.md` (Task R-2, lines 878–2226).

## Verification table

| # | Capability | Status | Source | What AEGIS does if assumption holds / if not |
|---|---|---|---|---|
| 1 | Launch via `npx @truefoundry/trueforge` standalone | **CONFIRMED** | quickstart.md | Use `npx @truefoundry/trueforge --port 8790` for local dev; `docker compose -f docker-compose.prod.yml up` for the scale story. |
| 2 | Launch via Docker Compose (Postgres + Redis) | **CONFIRMED** | quickstart.md | `docker-compose.prod.yml` matches the documented shape: Postgres on 5433, Redis on 6380, TrueForge on 8791. |
| 3 | Agent spec is JSON (not YAML/Python) | **CONFIRMED** | create-agent/overview.md + openapi.json AgentSpec | `agents/aegis-root.json` is JSON. The wrapper CLI reads it and patches `model` + `require_approval_for_tools` at registration time. |
| 4 | Custom MCP servers must be `type: "remote"` (no stdio) | **CONFIRMED** | mcp-servers.md + mcp-catalog.yaml + openapi | All four AEGIS MCP servers are HTTP servers (Hono + `@modelcontextprotocol/sdk` StreamableHTTPServerTransport). No stdio anywhere. |
| 5 | Custom MCP server registration via `PUT /api/v1/settings/mcp-servers` | **CONFIRMED** | openapi route list | The wrapper CLI's `registerMcpServers` does a PUT per server with a fallback to POST if 404. |
| 6 | OAuth-protected MCP servers supported via DCR | **CONFIRMED** | mcp-servers.md + openapi | Not used by AEGIS (the four custom servers use header auth), but the GitHub MCP server uses OAuth if the operator chooses to wire it. |
| 7 | Sandbox is invoked via the built-in `sandbox` tool with a shell-command string arg | **CONFIRMED** | sandbox.md + large-tool-responses.md | `sandbox-jobs/bisect_commits.sh` and `shadow_rehearsal.sh` are shell scripts the agent calls with `bash /opt/tfy/skills/.../scripts/<name>.sh <args>`. |
| 8 | Sandbox is Daytona-backed (the only provider today) | **CONFIRMED** | npm deps + repo root package.json | `.env.example` requires `DAYTONA_API_KEY`. Documented honestly in the README. Local-sandbox execution is on the roadmap. |
| 9 | Sandbox persists across turns in the same session | **CONFIRMED** | sandbox.md + sandbox.created event spec | The primer pass writes `/tmp/aegis-bisect-cache.json` once before the live demo. The live demo's agent reads it via the `sandbox` tool — same session, accumulated state. |
| 10 | Human approval gate is a NATIVE harness primitive (not developer-built) | **CONFIRMED — NATIVE** | openapi MCPServer schema + api/use-agent.md tool approvals recipe + tool.approval_required SSE event | `agents/aegis-root.json` sets `require_approval_for_tools: ["@all"]` on the `deploy-control` MCP server. AEGIS does NOT implement its own gate. The fallback plan was NOT needed. |
| 11 | Subagents cannot ask the user questions, but their approval-gated calls still pause | **CONFIRMED** | subagents.md + code-mode.md | The Deploy Bisector and Fix Validator subagents can call `deploy-control.rollback_deploy` and the harness will pause for the user even though the subagent is the one calling. |
| 12 | Session resume via `getTurn` + `subscribeToTurn(afterSequenceNumber)` | **CONFIRMED** | api/use-agent.md Resume a stream recipe + openapi route | The wrapper CLI persists `session.id` + `turnId` + `lastSequenceNumber`; the timeline dashboard reconnects via Last-Event-ID. |
| 13 | Named sessions resolve the live agent on each turn (enables mid-session model switch) | **CONFIRMED** | llms.txt create-session doc + openapi route | The wrapper CLI's `switchRootModel` does `PUT /api/v1/agents/aegis-root` with a new `model.name`. The next turn in any session bound to `aegis-root` picks up the new model. |
| 14 | Per-subagent model override via `agent_info.model` (AgentInfo schema) | **CONFIRMED** | openapi AgentInfo schema, lines 48-77 | The root agent calls `create_sub_agent` with `model: "openai/gpt-5.6-luna"` for each of the four subagents. The fallback ("two parallel sessions") was NOT needed. |
| 15 | Skills are git-backed (`SkillManifest.type: "git"` only — no inline type) | **CONFIRMED — LIMITATION** | skills.md + openapi SkillManifest schema + skill-catalog.yaml | AEGIS uses two seed Skills (`SEED-timeout-regression`, `SEED-bad-env-var`) plus `SEED-aegis-policy` — all git-backed, registered at setup time. For learned runbooks (which need to be authored at runtime), AEGIS uses the `aegis-memory` MCP server backed by host filesystem — NOT a TrueForge Skill. This is the recommended fallback from the research. Documented honestly in the README and architecture.md. |
| 16 | 40+ built-in tools claim | **INFERRED** | The README does NOT claim "40+"; the hackathon briefing does. The shipped MCP catalog has 14 servers; the harness's own meta-tools are 8 (`create_sub_agent`, `ask_user_question`, `list_tools`, `get_tool_info`, `get_tool_output_schema`, `call_tool`, `sandbox`, Generative UI). The "40+" likely counts the sum of individual tools across all catalog servers. | AEGIS uses 5 of the 8 meta-tools (`create_sub_agent`, `sandbox`, and the deferred-loading meta-tools when needed) and 5 of the 14 catalog MCP servers (GitHub + the four custom AEGIS servers). |
| 17 | Model providers: OpenAI, Anthropic, Gemini, DeepSeek (via Fireworks/Together), Moonshot, Z.ai, Alibaba, custom | **CONFIRMED** | models.md + model-catalog.yaml | `.env.example` documents OPENAI, ANTHROPIC, GOOGLE_GEMINI, ZAI keys + CUSTOM for OpenAI-compatible endpoints. The hackathon's free $50 OpenAI credit (SF attendees) works directly. |
| 18 | CLI is minimal — only `npx @truefoundry/trueforge [--port N]` | **CONFIRMED** | quickstart.md FAQ + npm bin metadata | All non-startup operations (session resume, model switch, skill/MCP registration) go through the HTTP API / TypeScript SDK. The wrapper CLI (`packages/aegis-cli`) is a small TypeScript program using `@truefoundry/trueforge-sdk`. |
| 19 | TypeScript SDK is the primary interface; no Python SDK published | **CONFIRMED** | npm metadata | The entire wrapper CLI and all four MCP servers are TypeScript. No Python anywhere in the AEGIS codebase (the sandbox scripts are shell + node, not Python). |

## What was NOT verifiable without a running TrueForge instance

These need a live `npx @truefoundry/trueforge` instance to test end-to-end. The architecture is sound against the documented API, but the wire shape of certain SSE events (e.g., the exact `tool.approval_required` payload's tool_calls array shape) may have small variances the docs don't capture.

Recommended Day-0 smoke tests (15 minutes total, on a dev box):

1. **MCP registration** — confirm `PUT /api/v1/settings/mcp-servers/{name}` registers each of the four AEGIS servers and `GET /api/v1/mcp-servers/{name}/tools` lists the expected tools.
2. **Sandbox provision** — confirm the first `sandbox` tool call by an agent pushes the release snapshot to your Daytona account and returns stdout. The harness builds the snapshot on first config; budget 2-5 minutes.
3. **Per-subagent model override** — call `create_sub_agent({ type: "dynamic", name: "smoke", input: "say hello", model: "openai/gpt-5.6-luna" })` from a Sol-rooted agent and confirm the subagent runs on Luna (visible in the `thread.created` event's `agent_info.model`).
4. **Mid-session root switch** — create a named session on `aegis-root` (Sol), `PUT /api/v1/agents/aegis-root` to change `model.name` to Terra, then create the next turn in the same session — confirm the turn runs on Terra while the session history is preserved.
5. **Native approval gate** — call a tool on the `deploy-control` MCP server from any agent and confirm the turn ends paused with `state.required_actions` listing the `tool.approval_required` event.

If any of these fail, the wrapper CLI surfaces the error and the operator can file a TrueForge issue or fall back to the documented behavior.
