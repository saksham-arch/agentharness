# Upstream source

These packages are copied unmodified from DeepSeek Harness (MIT, see LICENSE) at the commit in
`UPSTREAM_COMMIT`. They are the agent-observability parts this product was derived from:

| Upstream package | Became |
|---|---|
| session/session-telemetry, session-telemetry-otel | universal event schema, ledger/ops channels, OTLP receiver + `aho export --format otel` |
| session/session-stats | per-thread stats and fleet totals |
| session/session-checkpoint-policy | checkpoint events + op ledger + recovery planner (feature 27) |
| runtime-diagnostics/invariants | L8 log-invariant detectors |
| test-support/llm-replay | replay tape extended to LLM + tool outputs + state (feature 28) |
| guard/repeat-tool-reminder | L4 identical-call loop detector |
| guard/timeout-policy | L5 timeout classification + policy limits |
| session-query/session-log-export | `aho export` / JSONL round-trip |

They are reference code: they depend on Cordis and are not imported at runtime.
