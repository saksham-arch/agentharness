# Architecture

Harness Observatory exposes one HTTP API to SDKs, OpenTelemetry, the CLI, hooks, the MCP gateway and the dashboard. Local workspaces use files on disk. Hosted workspaces persist those files in private Vercel Blob storage.

## Components

```
 harnesses ──► SDK (in process) ─────────────┐
           ──► aho hook (pre-tool) ───────────┤
           ──► aho mcp-gateway (stdio proxy) ─┤──► HTTP API (src/core.mjs router) ──► store (JSONL per run)
           ──► OTLP /v1/traces ───────────────┤        │                              workspace files
           ──► aho import / wrap / emit ──────┘        │                              (settings, approvals,
                                                       ├─ diagnose: eight-layer fault model     audit, overrides)
                                                       ├─ policy: compiler + engine
                                                       ├─ ops: incidents, SLOs, evals, gates
                                                       ├─ optimize: prices, simulator, chain optimizer
                                                       └─ workspace: roles, keys, approvals, audit
 dashboard (web/, static) ──► authenticated HTTP API
 hosted API ──► workspace snapshot in private Vercel Blob storage
```

- **Router** (`src/core.mjs`): `route(core, method, url, body, headers)` is transport-agnostic. The Node server and Vercel function authenticate HTTP requests before dispatch. CLI requests use the same API. Routes declare permissions where required; mutations such as imports, policy changes and debugger controls write audit entries.
- **Store** (`src/store.mjs`): one JSONL event file per run plus an index in memory. Live ingest appends events; re-import can replace a run's recorded events. Derived views are computed from the stored events and cached. Event hashes detect when linked evidence no longer matches an imported recording.
- **Hosted store** (`src/hosted-store.mjs`): restores a workspace snapshot into a temporary directory and runs the same Core used locally. Successful mutations write a compressed snapshot to private Blob storage with an ETag precondition. Temporary files are a cache, not the durable copy.
- **Diagnosis** (`src/diagnose/`): each run is scored on eight layers, L1 Infrastructure through L8 State and durability. The root cause is the earliest serious finding that the later findings causally overlap, so a rate-limit storm is reported as L1 rather than as the L5 tool errors it caused.
- **Policy** (`src/policy/`): a small DSL compiles to an IR of rules, limits, grants and redactions. `decide()` is a pure function of the IR, the call, the principal and counters, so the server, the SDK and the gateway reach the same decision from the same bundle.
- **Chain optimizer** (`src/optimize/chain.mjs`): reads the declared tools and system prompt from recorded runs, measures how calls ended, proposes deterministic candidates, and verifies them on recorded decision points.
- **Dashboard** (`web/`): plain ES modules with small React islands. Reaviz charts are built from `web-src/charts.jsx`; the Base UI event-position slider is built from `web-src/controls.jsx`. Both bundles are checked into `web/vendor/` and use the existing theme. Product-specific tables and timelines use SVG and HTML. Chart hover reveals values without changing mark size, colour or unrelated series opacity.
- **Browser import** (`web/import-queue.js`, `src/upload-import.mjs`): the browser queues selected files and folders; the server detects the transcript format, validates the complete file, converts it and records its provenance. Hosted uploads are assembled from chunks before conversion.

## Data model

| Entity | Shape | Notes |
|---|---|---|
| Run (thread) | `{id, title, harness, source, status, parentId, meta: {project, env, version, principal, suite, task, outcome}}` | `meta` drives every dashboard, SLO, gate and policy |
| Event | `{seq, ts, kind, name, callId, status, data, attrs}` | kinds include `llm.request`, `llm.response`, `tool.call`, `tool.result`, `policy.decision`, `checkpoint`, `thread.end` |
| Issue | derived: runs grouped by root-cause layer and title | ownership and lifecycle stored separately (`/api/issues/state`) |
| Incident | derived: an alert rule breached on a day for an agent and environment | acknowledge, assign, notes, resolve |
| Approval | `{tool, args, matched, approvers, principal, status, decidedBy}` | expires after 24 hours |
| Policy version | `{version, source, hash, by, note, ts}` | activation and rollback are audited |
| Override | `{tools: {name: {description, parameters, removed, rename, alias}}, prompt, history}` | produced only by a verified chain change |
| Experiment | `{target, fix, mode, train, heldout, verdict, canApply}` | every check is kept, applied or not |
| Audit entry | `{seq, ts, actor, action, target, details, prev, hash}` | hash-chained; editing any entry breaks verification |
| Registry asset | `{id, kind: tool\|skill, name, project, owner, channels: {eval, production}, history, versions}` | one per tool or skill per agent; `registry.json` |
| Asset version | `{version, def, hash, parent, by, at, note, review: {status, requestedBy, decidedBy}}` | tool `def`: description, JSON-schema parameters, optional handler; skill `def`: description, markdown body |
| Test case / test run | `{title, prompt, expect, source}` / `{version, baselineVersion, mode, results, summary}` | mode is `model`, `estimate` or `static`; unrunnable cases are `unknown`, never pass |

## Where policy is enforced, and the trade-offs

| Point | Latency | Coverage | Failure mode | Best for |
|---|---|---|---|---|
| **SDK** (`run.tool()`) | none beyond a local decision | only calls made through the SDK | the harness must adopt the SDK | custom loops you own |
| **Pre-tool hook** (`aho hook`) | one local HTTP call per tool | every tool the harness runs, including built-ins like Bash | depends on the harness exposing a hook | Claude Code and similar CLIs |
| **MCP gateway** | a stdio hop; decisions use a cached bundle, no network per call | only traffic routed through MCP | fails closed: no policy, no calls | MCP servers shared across many agents |
| **OTLP ingest** | none | everything that emits traces | observes after the fact; enforces nothing | visibility for harnesses you cannot change |

The rule of thumb: enforce as close to the tool as the harness allows, and use OTLP only for visibility. A company usually runs two: the SDK or a hook for their own agents, and the gateway in front of MCP servers that many agents share.

**Strict enforce mode.** A line the compiler cannot turn into a rule is fine in monitor mode (it is reported) and fatal in enforce mode: the server refuses to activate a policy that would silently enforce less than it says. This follows the managed-policy lesson in T3 Code: a policy that half-applies is worse than one that is rejected.

**Identity.** Agents inherit the permissions of the employee they act for (`meta.principal`). Rules can scope by role, team, environment and project; `allow tool X only for role A` compiles to a deny for everyone else. Grants give one person a tool until a date. Approvals enforce separation of duties: nobody approves a request made on their own behalf.

## Tool and skill registry

`src/registry/` holds versioned tool and skill definitions and the path every change takes:

1. **Draft.** Created from scratch, registered from what recorded runs declared (`chainDefinition`), or opened from an Agent chain finding (`POST /api/registry/from-finding`), so proposed fixes and hand-written changes share one pipeline.
2. **Static checks** (`checks.mjs`, no model): schema validity, name collisions, description token cost, breaking changes against the version in production, and compatibility: every recorded successful call's arguments are re-validated against the new schema, with links to the calls that would break. Skills: size, structure and description overlap with the agent's other skills.
3. **Tests** (`testing.mjs`): the person's cases plus recorded calls (failures first), run with the candidate and with the production version side by side. With `ANTHROPIC_API_KEY` each case is asked of a model; without it recorded calls are scored against the schema, failures are estimated from what the definition documents, and everything else is reported as not run.
4. **Channels.** `eval` and `production`. Agents load `GET /api/registry/bundle?project=&channel=` through the SDK (`aho.tools()`) or the MCP gateway (`--env eval` serves eval), and stamp `attrs.assetVersions` on every tool call. Releasing a version that fails its checks is refused.
5. **Compare.** Per-version failure rate by failure kind, invalid arguments, identical retries, latency, result size and run success, computed from stamped calls. Unstamped calls are shown as "before registry".
6. **Review and production.** `registry.promote` (Owner, Admin) releases to production; with `requireReview` (default on) the version needs an approved review from someone other than its author. Rollback restores the previous version on a channel. Every step is an audit entry.

The debugger uses the same registry: from any recorded tool call it can save a test case, open a draft, or ask what the model would do at that point with another version (`POST /api/threads/:id/whatif`).

The registry is a JSON file in the workspace directory, so hosted workspaces snapshot it with everything else. At high volume, the `calls` scan (which reads recorded events per request) is the first thing to move behind an index.

## The chain optimizer loop

1. **Find.** From recorded production runs: failure kinds per tool (not found, bad arguments, upstream, timeout, refused), retries and substitutions (a failed call followed by a different tool with the same value is a tool confusion), unused declarations, overlapping descriptions, prompt duplicates and cache-breaking prefixes.
2. **Propose.** Deterministic candidates: descriptions that say where identifiers come from and give a typical successful call, schemas with parameter descriptions, enums for closed sets and required fields, removals, renames with aliases, de-duplicated prompts.
3. **Check.** Recorded decision points are split 70/30 by a stable hash into train and held-out sets. With an API key the candidate is replayed against a model; without one the result is an estimate and is labelled as one everywhere. A change can apply only when held-out decisions do not get worse, because optimizing on the cases you can see tends to over-fit (the GEPA held-out lesson).
4. **Ship.** Applied changes become versioned overrides. The MCP gateway serves them in `tools/list`, so agents get better descriptions without a code change, and any version can be reverted.

## Storage and scale

The local store maintains its run index and derived caches in memory. Capacity depends on event size and available memory; there is no database-backed query layer.

Hosted workspaces are isolated by the SHA-256 hash of a random 256-bit workspace key. Each snapshot contains the workspace files and is stored privately as gzip-compressed JSON. Mutations serialize within an instance. ETag preconditions detect concurrent writes from other instances and return HTTP 409 rather than overwrite a newer snapshot. At most two hydrated workspaces remain cached per instance.

A hosted workspace is limited to 128 MB of uncompressed files. Each successful mutation serializes its workspace snapshot, so sustained high-volume ingest needs a database or event store behind the router. The local server supports an in-process SSE stream; the hosted `/api/stream` endpoint returns 204 and does not hold a live connection.

## Browser import and trace inspection

The upload queue accepts individual files or a folder tree, sorts newer files first and deduplicates identical path/size/modification-time entries within the queue. It skips dependency folders, repository metadata, common configuration files, empty files and unsupported extensions. Supported exports are JSON/JSONL, including gzip or Zstandard compression, from Claude Code, Codex, DeepSeek Harness, Antigravity and the generic adapter.

Files upload sequentially, with a workspace refresh after each batch of ten. Pause and cancel stop before the next file; they do not interrupt the current request. Failed files can be retried. The queue is held in browser memory and does not survive a page reload. Relative paths are retained so equal filenames in different subfolders remain distinct when no native session ID exists. Content fingerprints skip identical imports, and batch imports reject older duplicates. Re-import preserves notes, tags and explicit attribution.

The file and decompressed-content limit is 64 MB. Hosted requests send 384 KB binary chunks encoded as base64, then complete the import through the same parser used locally. Malformed JSON/JSONL and invalid compressed files are rejected before conversion. Folder upload reads files selected in the browser; the separate server-directory import endpoint is disabled on Vercel.

Trace previews load in pages of 500 event summaries. The ledger displays 150 records at a time, Chat 100, and Graph 400 nodes plus required ancestors. Selecting an event fetches its complete payload. Server search checks complete event data rather than only the current page.

Playback, keyboard navigation, the scrubber and timeline share the selected record. Navigation works across page boundaries and supports first/last, previous/next and flagged events. The timeline offers a step axis for recordings with long idle gaps and a clock axis for elapsed time, with zoom, pan and range selection. Dense marks are aggregated into bounded bins per lane. The 3D graph uses event kinds, sequence and recorded parent links; selection opens the same event inspector.

Recorded playback does not execute tools. Live debugger controls require a checkpoint-enabled client: the JavaScript SDK checks before each tool callback, and a stop, timeout or failed checkpoint prevents that callback. Pause takes effect at the next checkpoint, not inside an already running tool. Evidence links identify transcript events and become stale when their event hash changes; they do not independently verify a CI result, commit or uploaded artifact.

## Security model

- The role model includes Owner, Admin, Security, Engineer, Auditor and Viewer. Real mode uses one workspace owner and ignores `x-aho-actor`. The role selector and that header are supported only by the explicit local demo mode. Recorded employee identity (`meta.principal`) scopes agent policy; it is not a separate authenticated dashboard account.
- A local server binds to loopback by default and trusts its local owner. Setting `AHO_TOKEN` requires HTTP Basic authentication (`aho` / token) for the browser or a bearer token for clients. Binding a network interface requires a token. Authentication covers local static files, API requests and SSE; remote deployment also requires HTTPS.
- Hosted static assets are public, but workspace API access requires its key or session cookie. Creating or opening a workspace sets an HttpOnly, Secure, SameSite=Strict cookie with a seven-day lifetime. The workspace key is an owner credential. There is no password recovery, per-person login or SSO integration.
- Workspace API keys authorize only supported ingest, policy-check and operation endpoints when the `ingest` scope is present. Revoked keys and keys with another scope are rejected. Cross-origin requests are rejected by the HTTP adapters.
- Secrets are scanned before redaction at ingest, so findings are raised even when the stored copy is redacted.
- The audit log is append-only and hash-chained; `/api/audit` returns its verification with the entries.

## Deployment modes

| Mode | How | Notes |
|---|---|---|
| Local, default | `aho serve` | Real workspace in `~/.aho`; no sample data |
| Local demo | `aho serve --demo` or `AHO_DEMO=1` | Separate `~/.aho-demo` workspace with Larkspur Logistics data; imports and integrations are disabled in this mode |
| Hosted, default | Vercel static `web/` and `api/index.js`, with private Blob storage configured | A newly created workspace is empty; its data survives function restarts |
| Hosted with sample data | Workspace creation with `demo: true`, or `AHO_DEMO=1` | Seeds a new private workspace and sets `workspace.demoData`; the workspace uses the real API and can import data |
| Self-hosted | Node server or container with persistent storage and HTTPS | Token-protected workspace; per-person identity needs additional integration |

Demo data is opt-in. The website labels seeded workspaces and uses the same views for sample and imported records. `/api/demo` rejects seeding requests outside local demo mode; hosted sample data is provisioned only during workspace creation.

## Testing

`npm test` runs the Node test files in `e2e/` sequentially. Coverage includes API and CLI processes, HTTP authentication, import adapters and batch uploads, debugger/evidence/attribution behavior, work-profile calculations, timeline navigation and chart component contracts. Separate UI tests use Chrome through `playwright-core`; passing the non-browser tests does not establish visual or browser-interaction correctness.

`npm run build:charts` and `npm run build:controls` regenerate the frontend bundles. Vercel installs production dependencies with `npm ci --omit=dev` and serves those committed bundles without rebuilding them.

## Recorded-data inspection

`GET /api/threads/:id/inspection?view=network|performance|context` provides bounded pages (200 maximum) from stored events. Network pairs model/tool requests and responses using recorded IDs; inferred pairing is labeled. Profile prefers explicit durations and preserves timestamp conflicts, reports interval union and nested overlaps, and attributes recorded tokens/cost. Context exposes recorded components and exact duplicates with event/path provenance. Missing transport phases, context and critical-path dependencies remain unknown.

The Inspect tab shares selection with the existing payload inspector. UImaxxing terminal/diff panels inspect actual recorded text. Cult UI native adapters style the existing buttons, inputs, filters, search, folder dropzone and real progress. These adapters omit animation and shaders; original sources and licences are retained under `web-src/`.
