# Research behind the design

What we looked at, what we found, and what it changed in the product.

## Local agent threads on this machine

We analysed the agent sessions stored locally (DeepSeek Harness under `~/.dsh`, Claude Code under `~/.claude/projects`, Codex under `~/.codex`) with `scratchpad/analyze-local.mjs` during development. The numbers below are from that run.

| Finding | Number | What it changed |
|---|---|---|
| Tool declarations sent on model calls but never called in the run | 1,290 across DeepSeek Harness runs | the chain optimizer flags unused tools and prices their tokens |
| Median system prompt | about 18k characters | prompt checks for repeats and for changing values in the cache prefix |
| `subagent` calls that failed | 44% | orchestration (L6) is its own layer in the fault model |
| Bash calls, and the share that failed | 8,647, 2.1% (29 refused by permissions, 9 bad arguments) | failure kinds are split so a fix only claims the failures it can address |
| `browser_batch` calls, and the share that failed | 826, 4.8% | failure kinds and retries are tracked per tool |

## Products in this space

- **Langfuse and Arize Phoenix** are the open-source leaders for tracing LLM apps. Both centre on traces and evals. Teams still ask for decisions with reasons, not just spans.
- **Braintrust** leads on evals tied to CI. We took the release gate as a first-class object with a Ship or Hold verdict.
- **Helicone and Braintrust** run gateways for model traffic. We put a gateway in front of tools (MCP) instead, where policy matters most.
- **Sentry and Linear** set the expectation for triage: grouped issues, owners, a lifecycle, keyboard-first queues. The home inbox follows that model.
- **Honeycomb's BubbleUp** compares failing and healthy cohorts. That is on the roadmap as "what changed" for an agent.

## Tool and prompt optimization

- **Trace-Free+** (arXiv 2602.20426) improves tool descriptions without needing traces for every case. Our candidates are deterministic and built from recorded evidence, then checked.
- **ToolScope** reports an 8–38% gain in tool-selection accuracy from merging and clarifying overlapping tools. We flag overlapping tool pairs and propose merges or sharper descriptions.
- **Intuit's agent-tool-optimizer** works on descriptions and schemas from usage data, the same inputs we use.
- **GEPA** showed held-out accuracy falling from 95% to 85% on a Datasette agent when prompts were optimized on the visible cases. That is why every chain change is checked on a held-out split and cannot apply if held-out decisions get worse.

## MCP gateways

PolicyLayer Intercept, hoophq mcpproxy, Enkrypt and AuthzX all proxy MCP traffic to add authorization. Two lessons carried over. Decide locally from a cached bundle, so a policy check never needs a network round trip. And fail closed: a gateway that cannot load its policy refuses calls.

## T3 Code

T3 Code (MIT) informed two things. Its managed-policy handling inspired strict enforce mode, so a policy that cannot be fully enforced is rejected rather than half-applied. Its palette search is ported to `web/search.js` for the ⌘K command palette.

## Design critique

Screens were reviewed from screenshots by an outside model (Codex CLI) against the needs of each user. The changes that came out of it:

- Estimates are labelled as estimates. "Verified" appears only after a replay against a model.
- Each chain fix states how many of a tool's failures it addresses.
- Calls blocked by policy are reported as enforcement, not counted as faults.
- One status vocabulary across the app ("Paused · awaiting approval").
- Approvals open with a one-sentence decision brief and the person's history with that tool.
- Savings show their evidence, and a total that accounts for overlap.
- Counts say whether they are stored runs or extrapolated.
