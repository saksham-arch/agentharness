# Harness Observatory (`aho`)

Observability, debugging and governance for teams that **build, test and run agent harnesses**. It records every run from any harness, shows what happened the way the DeepSeek Harness Trajectory does, finds the layer a failure started in, gates releases on eval suites, finds cost savings, and enforces identity-aware policy on every tool call before it runs.

```bash
node bin/aho.mjs serve --demo     # corporate demo workspace → http://127.0.0.1:7070
node bin/aho.mjs serve            # your own workspace (~/.aho): import or stream real runs
npm install && npm test           # end-to-end system tests: server, CLI, MCP gateway and UI in Chrome
```

The server and CLI have no runtime dependencies and need Node ≥ 22.15. Dev dependencies only build the chart bundle (`npm run build:charts`) and drive Chrome in the UI tests. The dashboard loads three.js and Lucide icons from jsDelivr.

Hosted app: https://agent-harness-observability.vercel.app · Design and trade-offs: [ARCHITECTURE.md](ARCHITECTURE.md) · What the design is based on: [RESEARCH.md](RESEARCH.md) · Licences: [THIRD_PARTY.md](THIRD_PARTY.md)

## Who it is for

| Person | What they come to do | Where |
|---|---|---|
| **Harness engineer** | Find out why a run failed and which layer broke; inspect tool schemas, subtools, skills and context growth | Run → Trajectory, Diagnosis, Harness, Graph |
| **Eval / QA engineer** | Decide whether a new harness version or prompt variant can ship | Evals and releases, Compare runs, `aho eval gate` in CI |
| **SRE / on-call** | Know whether production is healthy and what to do now | Overview, Incidents, SLOs, Recovery |
| **Security and compliance** | Control which employee's agent may call which tool, review held calls, prove what happened | Policies, Approvals, Audit log, Guard |
| **Engineering lead / FinOps** | Keep each agent on budget and cut cost without losing quality | Optimize, budgets, cost per successful task |
| **Workspace admin** | Manage who can do what | Settings: members and roles, employees, API keys, data handling, targets |

## The demo workspace

`aho serve --demo` seeds **Larkspur Logistics**, a fictional company, into `~/.aho-demo` (`--reset` starts over). Every name, email, key and amount is fake.

- **Agents:** support-agent (custom loop on deepseek-chat), code-review-bot (DSH code mode on deepseek-reasoner), data-pipeline-agent (LangGraph on Claude Sonnet) and release-orchestrator (Claude Code on Claude Opus, with subagents).
- **Runs:** 14 days of production and staging traffic. The demo stores 1 in 40 production runs in full, the way head sampling works at scale, and extrapolates totals.
- **Faults with a story:**
  - An orders-api rate-limit storm (L1). It's resolved, with the on-call notes.
  - dbt warehouse-lock timeouts (L5). They're acknowledged and assigned.
  - Context saturation in a staging release candidate (L3).
  - A committed `.env.example` with a key pattern (L7, critical).
  - A crashed deploy that ran twice (L8).
  - A failed smoke-test subagent (L6).
- **Eval suites:** `support-regression` is blocked (the refund-policy skill isn't loaded in v2.4.0-rc1), and a short-prompt variant passes at 38% lower cost. `code-review-golden` is blocked on a regression and a 37% cost increase.
- **People:** seven console members with different roles, and nine employees the agents act for (support agents, a contractor, engineers, a release manager).
- **Governance history:** approvals waiting and decided, three policy versions (monitor mode, then enforce mode), and a hash-chained audit trail.

Use the member switcher at the bottom of the sidebar to act as a different person. Buttons and API calls follow that member's role.

**What isn't connected.** In this build, external integrations are listed but never contacted: Okta / Entra SSO, Slack, PagerDuty, email, webhooks, Datadog, Splunk, S3, Jira and GitHub. Incident notifications are recorded with *"not sent: integration not connected"*. Importing local transcripts is off in the demo workspace, so only demo data is shown. Run `aho serve` without `--demo` to import your own.

## How the pieces fit

**Monitor**
- **Overview:** one inbox for everything that needs a person. Agents paused on an approval come first, then incidents and *issues* (failed and degraded runs grouped by root cause and layer), ranked by severity and trend. Views: Needs me, Open, Unowned, Done. The pinned panel acts on the selection: approve or deny with a recorded reason, take, acknowledge, snooze or resolve, and a specific next step per issue (for example *Tune get_order* opens that tool's fix in Agent chain). Keyboard: `j` `k` move, `↵` opens the next step, `t` `e` `s` `r` act. Enter never approves. Below: one proportional bar of where faults start by layer, agents with daily run columns, success change, p95, cost per success and error budget, and daily trends against the previous period.
- **Runs:** every run, with saved views (failed, waiting for approval, security findings, running, subagents) and filters by agent, environment, version, root-cause layer and text.
- **Incidents:** alert rules evaluated per agent and environment per day:
  - task failure rate
  - tool error rate
  - p95 duration against the agent's SLO
  - daily spend against budget
  - critical security findings
  - stuck runs
  - context saturation

  Each incident shows the likely cause (the most common root cause among affected runs), the affected runs, the daily metric against its threshold, and a timeline. Acknowledge, assign, add notes, resolve.

**Analyse a run** (the DSH-style trajectory)
- **Story:** a plain-language account of who asked for what, what the agent did, and how it ended, with clickable key moments (approval, first failure, skill loaded, compaction).
- **Trajectory:**
  - Turn → Assistant → Tool → Subtool ledger, with each row reading `name {args} → result`.
  - Input / Model / Tool timeline with the TTFT vs decoding split, drag-to-focus and keyboard stepping.
  - Inspector tabs: Summary · Code · Input · Result · Schema · Timing · State. State is the agent's state replayed to that event.
- **Chat:** the conversation as the agent saw it, including injected context.
- **Harness:** configuration, context growth, where the tokens went, per-tool calls / failures / latency / output size, declared-but-unused tools, skills, MCP servers, subagents, the system prompt and every tool schema.
- **System:** what the run teaches. A one-line shape of the run, a strip of every call coloured by what it did (read, change, validate, browser…) with check pass/fail marks, and a system map of the modules, toolchain commands, services and agents it touched, with the hand-offs between them. Below: each edit → validate loop with what changed since the last pass, how each failure was handled (retried unchanged, adjusted, switched tool) and whether it recovered, every file with reads, re-reads and changes, and lessons that cite their events (late first edit, re-reads, churn, fix cycles, changes left unverified, interface changed but never opened, blind retries). Tools and skills → Work profile aggregates the same lessons across runs per harness. API: `/api/threads/:id/learn`, `/api/learn`.
- **Diagnosis:** the eight-layer fault model (L1 infrastructure … L8 durability) with root cause, cascade and the 3D layer stack.
- **Guard:** this run's approvals, security findings, and what the active policy would block.
- **Recovery:** the crash-recovery plan: skip completed operations, reconcile in-flight ones, flag duplicated side effects.
- **Forecast:** next-tool prediction and what to pre-warm.
- **Graph:** the 3D trace helix.
- **Compare:** the same task in another version, or a recent run of the same agent, side by side. The diff marks the first *structural* divergence (a different tool or a failure), not incidental argument values.

**Improve**
- **Evals and releases:** suites × versions × prompt variants. The comparison shows pass rate, regressions and fixes, cost and duration changes, a per-task table with grader notes, and links to compare the two runs. The release gate blocks on any regression, a pass-rate drop over 2 points, or a cost rise over 20%. Use `aho eval gate --suite … --base … --head …` in CI (exit 1 = blocked).
- **Optimize:**
  - Recommendations ranked by estimated monthly savings: drop unused tool declarations, raise the prompt-cache hit rate, cap oversized tool output, try a cheaper model, stop identical-retry loops.
  - A what-if simulator that re-prices recorded runs under another model, cache rate, output cap or retry guard, or an **edited system prompt** (the token difference is applied to every call).
  - Budgets with projected spend.
  - Quality is never simulated: every recommendation links to the agent's eval suite to validate it.
- **Tools and skills:** every tool, skill and MCP server across all runs, with failure rate, latency, and the run where each tool fails most.

**Govern**
- **Policies:**
  - **Identity-aware rules:** agents inherit the permissions of the employee they act for.
  - **Access matrix:** every tool × every employee role, computed from the compiled policy.
  - **Simulate:** check any call as any employee against the unsaved draft.
  - **Impact preview:** replay the draft over 14 days of recorded calls, showing what would newly be blocked or allowed.
  - **History:** every version, with rollback.
  - **Monitor mode:** shadow decisions before enforcing.
- **Approvals:** tool calls held by `require approval` rules, routed to the roles named in the rule. Requests expire after 24 hours. **Separation of duties:** nobody can approve a request made on their own behalf.
- **Audit log:** every human and administrative action, hash-chained so any edit or deletion breaks verification. Filter it and export it as CSV.

**Workspace**
- **Sources:** SDK, OpenTelemetry, CLI wrap, pre-tool hook and HTTP snippets, transcript importers (DSH, Claude Code, Codex) and integrations.
- **Settings:**
  - Members and roles (Owner, Admin, Security, Engineer, Auditor, Viewer), enforced on every write.
  - The employee directory (policy principals).
  - API keys, stored as hashes, with optional enforcement on ingest.
  - Redaction at ingest (secrets and emails). Scanning runs on the raw event first, so redaction never hides a leak.
  - Retention per environment.
  - Budgets and SLO targets.

## Identity-aware policy

```text
policy "larkspur-prod"
mode enforce
Never run destructive shell commands                       # plain-English intents compile to rules
allow tool issue_refund only for role Support Agent, Support Lead
require approval for tool issue_refund when args.amount_usd > 100 approved by role Security, Admin
deny tool issue_refund for role Support Agent when args.amount_usd > 500
deny tool @shell for role Contractor
allow tool deploy only for role Release Manager in env production
grant u_lucas tool deploy until 2026-12-01 because "Covering release duty"
```

Harnesses send the principal with each run (`meta.principal = { id, name, role, team }`) or with each check. A missing principal fails closed for `only for` rules.

```bash
aho policy check --tool issue_refund --args '{"amount_usd":640}'   # exit 2 = deny, 3 = needs approval
aho hook                                                          # Claude Code / Codex PreToolUse hook
```

**Improve**
- **Agent chain:** the system prompt and every tool, in the order the model receives them, with how each tool's calls ended (succeeded, not found, bad arguments, upstream errors…). Findings come from recorded runs: thin or missing descriptions, identifiers that get reformatted, a tool mistaken for another, undocumented parameters, unused tools, overlapping tools, repeated or cache-breaking prompt text. Each fix says how many of the failures it can address. *Check on held-out decisions* replays a 70/30 split of recorded decision points. With `ANTHROPIC_API_KEY` set it replays against a model (`AHO_JUDGE_MODEL`, default `claude-haiku-5-5`); without one the result is labelled an estimate. A change applies only when held-out decisions do not get worse. Applied changes are versioned overrides with a revert, and the MCP gateway serves them to agents.
- **Optimize:** spend against budget per agent with the model driving it, then changes ranked by monthly saving with the evidence behind each (measured in runs, or not validated until an eval runs), a conservative total that accounts for overlap, and the what-if simulator.
- **Evals and releases:** a Ship or Hold verdict for every candidate against the version live in production, with the same gate `aho eval gate` runs in CI.

**Govern**
- **Approvals:** each held call as a sentence (*Jordan Ellis wants to call issue_refund for $128.50 on LK-56404*), its arguments, the rule, and the person's history with that tool. Role checks and separation of duties are enforced on the server.
- **Policies:** what is live and whether a draft is waiting, what the policy did in the last 7 days (rule, effect, calls, who), rules, who can call what, a call simulator, the impact of a draft replayed over recorded calls, and versions with rollback. In enforce mode a policy with any line that cannot be enforced is refused.

## Enforcing policy where agents run

| Enforcement point | How | Sees |
|---|---|---|
| SDK | `run.tool()` checks before the tool runs and waits for approval | every call made through it |
| Pre-tool hook | `aho hook` in Claude Code's `PreToolUse` (exit 2 blocks) | every tool the harness runs |
| MCP gateway | `aho mcp-gateway --agent A --principal '{…}' -- <mcp server>` | calls routed through MCP |

The gateway evaluates the policy locally from a cached bundle, answers denied calls itself, waits on approvals, hides tools the employee may never call, serves verified chain overrides in `tools/list`, records the session, and fails closed when it cannot load a policy. See ARCHITECTURE.md for the trade-offs.

## Running an agent under enforcement (macOS)

```bash
aho run --project ./repo --policy policies/agent.policy [--provider anthropic] -- claude --mcp-config @mcp
```

The agent runs under `sandbox-exec` with no direct project writes, no `.env` or SSH key reads and no network except the local broker. Project reads and writes go through the broker's `read_file` / `write_file` tools (exposed over MCP via `@mcp`), each checked against an enforce-mode policy and journaled before the run is sent to `aho serve`. Model calls go through the broker only when `--provider` is given.

## Bringing runs in

Send `meta.project`, `env`, `version`, `principal` and, for evals, `suite`, `task` and `outcome` with each run. The dashboards, SLOs, release gates and policies all build on those fields.

- **SDKs:** `sdk/js/aho-sdk.mjs` and `sdk/python/aho_sdk.py`. `run.tool()` does the policy check, approval wait, idempotency and tracing in one call.
- **OpenTelemetry:** `POST /v1/traces` (OTLP/HTTP JSON, `gen_ai.*` conventions).
- **CLI:**
  - `aho wrap -- <any agent CLI>` records a run.
  - `my-agent | aho emit` pipes events in.
  - `aho thread create|set|append|note`.
- **Importers:** `aho import dsh|claude-code|codex|antigravity|generic`. DSH imports keep code-mode / PTC subtools, skill loads, the system prompt and tool schemas.

### Work profile and evidence

Open **Tools and skills → Work profile** (`#/tools?view=work`). It uses the existing Reaviz charts and right-hand inspector. Filter by source, recorded project/directory or explicit person identity; select a topic, metric or finding to inspect examples and open the exact event in the run debugger. Export the selected analysis as JSON with `/api/work-profile?source=codex&timezone=Asia%2FKolkata`.

The report counts request topics, projects, tool failures, validation-related commands, delegation, missing results and identical-call recovery. Topics are keyword matches, counted once per session per topic. Categories overlap. Known continuation summaries, internal reviews, automation and linked subagent prompts are excluded from requested-work topics and counted separately. Claude transcripts do not declare context-window limits, so the importer does not assume a fixed limit. Commands are evidence of agent actions, not proof of a shipped product or the uploader's ability. Event activity is not hours worked; approximate token prices are not invoices. Person attribution requires a recorded `meta.principal.id`. No employee performance, personality or hiring score is computed. The inspector caps examples at 30 per metric; totals cover all selected sessions.

### Antigravity transcripts

```bash
aho import antigravity
aho import antigravity /path/to/transcript.jsonl
```

Discovery checks `~/.gemini/{antigravity,antigravity-cli,antigravity-ide,antigravity2}/brain/` for `.system_generated/logs/transcript.jsonl`, preferring a sibling `transcript_full.jsonl` only when it is at least as recent. A custom directory can also be passed. See Google's [documented transcript locations](https://antigravity.google/docs/hooks).

The importer understands trajectory steps (`USER_INPUT`, `PLANNER_RESPONSE`, `RUN_COMMAND`, `CODE_ACTION`, context `CHECKPOINT`), decodes JSON-encoded tool arguments, preserves other steps as logs, and deduplicates revisions by step index. Execution records are linked only to an unambiguous matching pending call, with the inference marked in event attributes. `DONE` is a step status, so conversation completion remains unknown. Tokens, prices and model identity are not fabricated when absent. Opaque `.pb`/database files are unsupported and rejected with an explanation.

Validation uses synthetic edge cases and a [public captured agy transcript](https://github.com/srjn45/warden/tree/main/internal/agentbackend/backends/testdata/antigravity); a real local Antigravity session is still needed to verify compatibility with a particular installed version. Importing reads local logs; it does not launch Antigravity or call a model.

The full HTTP API is in `src/core.mjs` (`on(...)` lines). Every route checks the acting member's role (`x-aho-actor` header in this build) and writes to the audit log.

## Layout

```
bin/aho.mjs                CLI (serve, demo, import, wrap, emit, thread, diagnose, policy, hook, eval gate, replay, recover, predict…)
src/core.mjs               service + router with role checks and audit
src/workspace/             settings, roles, API keys, approvals inbox, hash-chained audit log
src/policy/                compiler (intents, identity, grants, modes) and engine (decide, audit, access matrix)
src/ops/ops.mjs            alert rules → incidents, SLOs, eval suites and release gates
src/ops/optimize.mjs       pricing, what-if simulator, savings recommendations
src/optimize/chain.mjs     chain optimizer: findings, candidates, decision points, held-out verification
src/gateway/mcp-gateway.mjs stdio MCP proxy: local policy, approvals, overrides, recording, fail closed
src/analysis/harness.mjs   harness profile, tool schemas, tool/skill/MCP catalog
src/diagnose/              eight-layer fault model
src/demo/enterprise.mjs    the Larkspur Logistics demo workspace
web/                       dashboard: app.js (shell, ⌘K palette), home.js (inbox), monitor.js, run.js, chain.js, improve.js, govern.js, admin.js, views3d.js, search.js
web-src/charts.jsx         reaviz chart layer, built into web/vendor/charts.js
e2e/                       system tests: api, cli (eval gate, hook, MCP gateway), ui (Chrome)
upstream/deepseek-harness/ the DSH observability packages this started from (MIT)
```

## Limits

- Prices are demo list prices. Simulated savings re-price recorded tokens and never predict quality.
- The `x-aho-actor` role selector is demo-only. Real mode is a single-owner workspace; network access requires AHO_TOKEN. Separate employee accounts and SSO still require an identity-provider integration.
- The store is in memory with append-only files on disk, which suits thousands of runs. At larger scale it needs a database behind the same router.


## Real mode, authentication and browser import

`npm start` / `aho serve` starts a real workspace with no sample data. `npm run demo`, `aho serve --demo`, or `AHO_DEMO=1` explicitly enables the separate populated demo workspace. `/api/demo` and the CLI demo seeder are rejected by real-mode servers. No separate mock frontend is used.

The loopback-only default is a trusted local-owner workspace. To protect it with a token, set `AHO_TOKEN` before starting. Network binding requires a token. The browser uses HTTP Basic authentication: username `aho`, password equal to the configured token. CLI/SDK clients use `Authorization: Bearer <token>`. Serve remote traffic through HTTPS. Authentication covers static assets, API reads/writes and the live stream. Workspace API keys only authorize the ingest endpoints when their `ingest` scope is present; revoked and wrong-scope keys are rejected. Real mode ignores `x-aho-actor`, so a client cannot become another member by changing that header. This is single-workspace authentication, not SSO or per-person account provisioning.

**Sources → Choose folder** uploads an entire folder, including subfolders. JSON/JSONL, gzip and Zstandard are supported; Auto-detect identifies Claude Code, Codex, DeepSeek Harness, Antigravity and generic exports. The queue processes files sequentially in batches of 10, reports each result, and supports pause, resume, stop and retry. Unrelated/configuration files are skipped. Relative paths distinguish matching filenames; duplicate/older copies of the same session are skipped. The queue survives page navigation; after a reload, reselect the folder to continue. Uploads go to the server hosting the app. Limits: 64 MB per input or expanded file, 128 MB stored data per hosted workspace. Local **Import** reads the server's folders instead.

The Vercel deployment uses private Blob storage. **Try demo** creates a private workspace with labeled sample data. `AHO_DEMO=1` also seeds newly created hosted workspaces; it is off by default. Hosted demos use the same authenticated live backend and permit imports. The local `--demo` role simulator remains separate. Create a workspace and save its key; use the key to reopen it or as the SDK bearer token. The browser stores an HttpOnly, Secure, SameSite cookie. Workspaces are isolated by a hash of a random 256-bit key. Uploads are chunked; files are limited to 64 MB and each workspace to 128 MB of uncompressed storage. Writes use ETag preconditions; concurrent edits return 409 rather than overwrite newer data. There is no password recovery or SSO. Do not share the workspace key unless granting owner access.

## Debugger

Open a run → Debugger. Error and tool breakpoints support Pause, Resume, Step and Stop. JavaScript SDK clients opt in with `new Aho({ debuggerEnabled: true, token: workspaceKey })`. A checkpoint runs before each tool callback; failure, Stop or a timeout prevents execution. Pausing takes effect at the next checkpoint, not inside a tool already executing. Imported transcripts are inspectable recordings. Other SDKs and gateways need checkpoint integration before their execution can be paused.

Replay displays recorded results without executing tools. Strict programmatic replay rejects mismatched tool arguments and model/turn/step identifiers. Transcripts without full model request payloads cannot establish identical prompts or reproduce external effects.

Link test, commit or artifact references to exact events. Links carry an event hash and become stale when the underlying event changes. `recorded` means present in the transcript, not independently verified by CI, GitHub or an artifact server. Lifecycle completion alone does not prove delivery.

Create canonical projects and identities in Debugger → Attribution. Register exact aliases, apply them to existing runs, or assign a run manually. Directory aliases group worktrees; identity requires an explicit assignment or recorded alias. Original metadata and attribution provenance are retained. Re-import preserves assignments.

Trace previews load in pages of 500 events; the ledger renders 150 records, Chat 100, and Graph 400 nodes plus required ancestors. Select a record to fetch its full payload. Search checks complete event data on the server. Tabs reuse loaded events.


### Timeline controls

Open a run → Trajectory. Drag the scrubber to select an event; its input, result and state appear in the inspector. Play, pause, step and jump to flagged events across pages. Use **Pan** and drag the timeline, **+ / −** to zoom, **Focus selected** to isolate nearby events, or **Show all** to reset. Shift+wheel pans; Ctrl+wheel zooms. Arrow keys pan a focused timeline. **Steps** spreads events evenly; **Clock** preserves elapsed time. Drag without Pan to select a range.

Chat and Graph retain the selected event. The graph puts event order left to right, event types in lanes and parent depth on the third axis. Reset view and Focus selected control the camera. Charts retain tooltips and explicit clicks without hover growth, dimming or focus animations.

### Recorded-data inspectors

Open a run → **Inspect**:

- **Network** searches recorded model, tool, MCP and explicitly captured HTTP calls. Filter status or kind, sort by duration/cost, and select request/response evidence to open its inspector.
- **Profile** compares recorded span timing, duration and cost. Active union avoids double-counting overlapping intervals. Summed duration and concurrency are shown separately; overlapping nested work does not prove an independent parallel branch. Gaps are uninstrumented time. Without explicit dependencies, this view does not claim an exact critical path.
- **Context** shows recorded request messages, instructions, tool schemas, injected context and compactions. Exact repeated components link to their earlier occurrence. Component token counts and truncation are shown only when recorded; transcript exports cannot reconstruct omitted model context.

UImaxxing surfaces, CategoryNav, TerminalCard and CodeDiffCard are adapted to the existing theme and real data. The terminal/diff panels inspect recordings; they do not execute commands. Hover-driven focus, growth and motion remain disabled. The registry base was installed with `npx shadcn@latest add https://uimaxx.ing/r/uimaxxing.json` in an isolated integration folder before adapting its product components.

Cult UI Halo controls supply the compact buttons, form fields, search clear controls, segmented filters, upload dropzone and real progress display. The adapters keep native accessibility and existing application handlers; animation/shader dependencies are not loaded. Original component sources and the MIT licence remain in `web-src/cult-ui/`.
