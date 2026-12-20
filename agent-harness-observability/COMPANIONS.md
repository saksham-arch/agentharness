# Observatory workflow guide

## From a failed run to a repeatable test

1. Open **Sessions**, check Failures, and narrow the results by source, project, date or message type. Use the arrow keys to move between matches and Enter to open a trace. Recent edits shows file writes. Saved searches are specific to the actor and workspace in this browser.
2. Open **Activity & cost** for the UTC heatmap and usage by model. Click a date to filter. **Tool health** lists error rates and p95 durations. Select a tool to inspect its calls. These reports cover stored runs across environments. Costs may be estimates, and missing usage can appear as zero.
3. Select **Review** on a session or add up to ten recent failures to **Review queue**. The queue shows the final user exchange. Correct the reference answer and grade the recorded output. Stale, skipped, pending and empty cases are excluded from dataset export. Workspace reviews persist and carry the reviewer’s name. The hosted shared demo keeps its reviews in this tab.
4. Select **Test reviewed cases** or use **Test** directly from a trace. Paste spreadsheet rows in input, reference, A, B order. Duplicate, remove or undo cases. Choose exact, contains, case-insensitive, numeric, JSON or all-reference-words judging. Only complete paired cases contribute to scores. Save a version before changing a prompt. Drafts and the latest 20 comparisons are scoped to the workspace and current tab. Export a comparison before closing the tab to retain a file.
5. **Tune formatting** fits eight deterministic transformations of the existing A answers on the first 80% of eligible rows, rounded down. It applies the winner to B and reports the remainder separately. A formatting transformation does not run a model or establish prompt quality. Prompt edits require fresh model responses. The optional local runner posts to [Ollama](https://docs.ollama.com/api/chat) on loopback. Local model installation and browser access are required.
6. Use **Recorded evals** to find a suite, then **Releases** to review the paired release decision. Experiments do not change production prompts.

Scrolling down moves the sun behind the ridge and shifts the workspace from daylight to dusk. Scrolling up reverses the scene. Reduced motion or a page with no scroll range holds the scene at sunset. The canvas ignores pointer input. Wheel, touch and keyboard scrolling remain active with hidden tracks.

## Charts and local files

Activity & cost plots daily tokens, spend, model tokens and cache reads. Tool health plots result counts and p95 latency. Hover or use the arrow keys, then select **Inspect** to open matching sessions. Profiler charts show CPU and resident memory for the chosen PID and token counts by session. Recorded evals and History plot saved results when available. Charts use the existing TUFFUI components. Tables retain all matching rows.

**Open local capture** reads a v1 JSON report up to 12 MB in the current tab. Use Sources to import a copy into the workspace for the embedded session explorer. Editing a prompt or an input marks earlier answers as unscored. Edit or rerun those answers to include them again. Stopping a local batch retains the previous answers. Importing an exported comparison restores the scoring rule, prompts, and answers. Undo returns to the previous draft.

## Implementation and coverage

| Integration | Available here | Still external or limited |
| --- | --- | --- |
| [AgentsView](https://github.com/kenn-io/agentsview) | Selected session bridge, message and tool mapping, compactions, usage, project and branch, local original link, upstream search cursor and money utilities. | The upstream daemon owns source discovery, full-text and semantic search, native storage, file and database sync, memory, CLI and MCP. Observatory matches terms within each message or title. Use double quotes for phrases and a leading minus sign to exclude a term. Individual upstream source formats have not all been exercised. |
| [AgentSight](https://github.com/eunomia-bpf/agentsight) | V1 snapshot import, CPU and memory by PID, lineage, sandbox identities, destination and audit tables, timings and retries, embedded upstream overview and session workspace. | Live Linux collection, control plane, continuous streaming, pprof and full upstream CLI remain external. The bundled sample is explicitly labeled. Normal traces show tools and file checks when no system capture exists. |
| [Opik](https://www.comet.com/docs/opik/development/optimization-runs/overview) | Job generation for five prompt optimizers, local Python SDK bridge, imported scores, prompt comparison, trial history, model calls and cost when supplied. | Provider and Opik credentials belong in the local runner. The offline runner and editor support all six scoring rules. No hosted background optimization, parameter search, automatic tool execution or promotion. |
| [Langfuse](https://langfuse.com/docs/evaluation/evaluation-methods/annotation-queues) and [ccusage](https://ccusage.com/guide/daily-reports) | Inspired the correction queue and daily usage drill-down. | Independent implementations. No remote account sync. |

## Data boundary

Under **Connection settings and file formats** download the bridge. Run `node agentsview.mjs --search PHRASE` against the local daemon, then `node agentsview.mjs SESSION_ID`. It checks transcript length and revision and writes a private JSON file. Review the file before uploading it through **Sources**. AgentSight accepts a schema v1 report from `agentsight report export -o snapshot.json`. Uploaded data becomes part of the chosen workspace. Redaction settings apply at ingestion. They do not retroactively remove existing content. Identifiers remain stable and should contain no secrets.

In **Experiments → Data and optimizer settings**, download a job and runner. Install `opik-optimizer==3.2.0` and run `python optimize.py job.json` for validation. Only the explicit `--run` option requests optimization and sends examples and prompts to configured services. Provider charges may apply. Import the resulting JSON through **Sources** after review.

## Rebuilding the embedded views

The compiled assets in `web/vendor/companions` are ready to serve. Their MIT notices travel with them. Source adapters live under `web-src/companions`. AgentsView source revision is `f30068e3a6b8a72b359eb1f5d11f29a1e58a81e6`. The bridge was exercised with the 0.51.0 daemon on a synthetic transcript. The AgentSight checkout under `../integrations/agentsight` is pinned at `23cb283e46260e5aef9f8dc1d197f4b23d8ca2ed`. The build reads the upstream frontend and ext/web sources. The sibling `../integrations/build` contains React and React DOM 18.3.1, Heroicons 2.2, diff 8, ECharts 6 and Tailwind CSS 3.4.19. Use `node web-src/companions/build.mjs` from the application directory after installing the development dependencies. The local daemon, model environments, fixtures and screenshots are outside the deployment.
