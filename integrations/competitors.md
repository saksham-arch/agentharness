# Harness Observatory competitor review

This review covers 46 products and open source projects. Each name links to the source for that entry. The last column gives a product recommendation. See the [workflow guide](../agent-harness-observability/COMPANIONS.md) for shipped features and integration limits.

## Session tools

| Product | Capability | Takeaway for Observatory |
| --- | --- | --- |
| [AgentsView](https://github.com/kenn-io/agentsview) | Multi-agent history, session search and usage analytics on the developer’s machine. | Match search speed. Open directly at a failed action. |
| [AgentMeter](https://github.com/LyleMi/AgentMeter) | Local costs, timings and tool usage across Codex, Claude Code and DeepSeek Harness. | Closest source overlap. Measure repeated work per completed task. |
| [Agent Trail](https://github.com/camtrik/agent-trail) | Coding history with replay and subagent trees. | Show which child was on the critical path and where it failed. |
| [Agent Sessions](https://github.com/jazzyalex/agent-sessions) | Native Mac search, session resumption and quota tracking. | Let a user return to the original session from the event. |
| [AgentSight](https://github.com/eunomia-bpf/agentsight) | System-level eBPF profiling including repeated calls and delays. | Mark process evidence separately from transcript inferences. |
| [Agent Observability TUI](https://github.com/ContractorKeith/agent-observability-tui) | Terminal import, replay and comparison for agent and MCP sessions. | Offer a CLI summary that links to the same investigation. |
| [Claude Code Hooks Observatory](https://github.com/disler/claude-code-hooks-multi-agent-observability/) | Hook-driven monitoring of concurrent Claude Code instances. | Make agent, current action, age and blocker readable without hovering. |
| [ccusage](https://ccusage.com/guide/codex/) | Local usage reports across coding tools. | Keep token summaries free. Document differences from provider billing. |
| [Conductor](https://www.conductor.build/docs/guides/parallel-agents/run-multiple-codex-sessions) | Parallel coding workspaces with diffs, checks and pull requests. | Deep-link into the worktree and its last check. |

## Debugging

| Product | Capability | Takeaway for Observatory |
| --- | --- | --- |
| [Euron Open Agent Debugger](https://github.com/euron-sde-team/euron-open-agent-debugger) | Self-hosted inspection, failure classification, delegation and recorded replay. | Closest visual workflow. Compete on a correct diagnosis that becomes a test. |
| [AgentOps](https://www.agentops.ai/) | Point-in-time replay and event export across agent frameworks. | Make the first failed result shareable with surrounding state. |
| [LangGraph](https://docs.langchain.com/oss/python/langgraph/use-time-travel) | Checkpoint replay and branching into different execution paths. | Distinguish watching a recording from running an alternative. |
| [Pydantic Logfire](https://pydantic.dev/docs/logfire/observe/agents/) | Agent views discovered through GenAI spans. | Resolve parent, child and tool boundaries without manual setup. |
| [Traceloop OpenLLMetry](https://www.traceloop.com/docs/openllmetry/introduction) | Framework and model instrumentation for LLM applications. | Accept existing instrumentation before asking users to add another SDK. |

## Evals & tracing

| Product | Capability | Takeaway for Observatory |
| --- | --- | --- |
| [Braintrust](https://www.braintrust.dev/articles/turn-llm-production-failures-into-regression-tests) | Production failures become regression records with inputs and expected behavior. | Make the proposed test editable and preserve the source event through CI. |
| [Langfuse](https://langfuse.com/docs/evaluation/overview) | Live scores, trace examples, datasets and experiments in one workflow. | Keep existing dataset IDs when exporting a case. |
| [LangSmith](https://docs.langchain.com/langsmith/evaluation-types) | Offline datasets and live evaluation of runs. | Keep observed incidents and evaluation results clearly distinct. |
| [Arize Phoenix](https://arize.com/docs/phoenix/) | Open-source tracing via OpenTelemetry and OpenInference, plus evaluations. | Prove multi-trace fidelity with a public compatibility suite. |
| [Opik](https://www.comet.com/docs/opik/development/optimization-runs/overview) | Agent optimization across multiple prompts, tools and orchestration logic. | Validate proposed changes against unseen task families. |
| [MLflow](https://www.mlflow.org/docs/latest/genai/datasets/) | Evaluation datasets include examples drawn from production failures. | Version the fixture set and the grader with every decision. |
| [Galileo](https://galileo.ai/webinar/evaluating-multi-agent-systems-with-crewai-galileo) | Action completion, tool selection and latency in multi-agent evaluations. | Score useful completion separately from tool success. |
| [LangWatch Scenario](https://scenario-docs.langwatch.ai/) | Simulation-driven agent testing. | Exercise retry, recovery and escalation branches in isolation. |
| [Promptfoo](https://www.promptfoo.dev/docs/guides/evaluate-coding-agents/) | CI-oriented evaluation of coding agents using multiple SDKs. | Export a portable case with expected file and test outcomes. |
| [DeepEval](https://deepeval.com/docs/metrics-tool-correctness) | Tool selection and calling correctness metrics. | Check arguments and order alongside final output. |
| [Axiom](https://axiom.co/changelog/offline-evals-alerting) | Offline evaluation and data availability alerts. | Alert on missing telemetry before calling a release healthy. |
| [W&B Weave](https://docs.wandb.ai/ja/weave/guides/integrations/claude_code) | Claude Code integration for viewing traces in Weave. | Make session ingestion useful within the first minute. |

## Operations

| Product | Capability | Takeaway for Observatory |
| --- | --- | --- |
| [Datadog](https://docs.datadoghq.com/llm_observability/improve/online_experiments/) | Live comparisons between application variants with outcome evaluations. | Measure recurrence after rollout on comparable tasks. |
| [Sentry](https://sentry.io/changelog/ai-agent-monitoring--open-beta/) | Agent tracing alongside tools and model performance. | Group incidents and link to the deployment where they started. |
| [Honeycomb](https://www.honeycomb.io/blog/introducing-ai-bubbleup) | BubbleUp identifies distinguishing patterns in a selected population. | Compare failures with a visible, matched baseline and show denominator. |
| [Amazon Bedrock AgentCore](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/observability-service-provided.html) | Gateway, tool and policy telemetry in CloudWatch. | Connect each policy decision to the affected run. |
| [Microsoft Foundry](https://learn.microsoft.com/azure/foundry/agents/how-to/register-external-agent) | Registration of externally hosted agents for tracing and evaluation. | Treat cross-cloud observability as a baseline expectation. |
| [Google Gemini Enterprise Agent Platform](https://docs.cloud.google.com/gemini-enterprise-agent-platform/optimize/observability/overview) | Agent topology, individual monitoring and MCP metrics. | Explain which handoff matters to this incident. |

## Tool control

| Product | Capability | Takeaway for Observatory |
| --- | --- | --- |
| [Portkey](https://portkey.ai/features/mcp) | MCP authentication, policy enforcement and usage visibility by tool, server and team. | Explain the policy delta before rollout. |
| [LiteLLM](https://docs.litellm.ai/docs/mcp_control) | MCP tool filtering by permissions and checks against pinned metadata. | Diff the tool surface the model could actually see. |
| [Docker MCP Gateway](https://docs.docker.com/ai/governance/organization/policies/mcp/) | Organization-level rules for MCP servers and tools. | Show effective access for the selected principal. |
| [Arcade](https://docs.arcade.dev/en/build/tool-calling/custom-apps/auth-tool-calling) | User authorization for connected tool calls. | Separate user consent from internal reviewer approval. |
| [Coder Agent Firewall](https://coder.com/docs/ai-governance/agent-firewall) | Workspace HTTP activity streamed to central audit logs. | Declare which traffic was actually observed. |
| [Check Point AI Guardrails](https://docs.lakera.ai/docs/prompt-defense) | Screening tool results and tool descriptions for prompt risks. | Label where screening happened and what evidence was retained. |
| [Helicone](https://docs.helicone.ai/getting-started/quick-start) | Model gateway with automatic request logging. | Correlate provider retries with the corresponding tool decision. |

## Work evidence

| Product | Capability | Takeaway for Observatory |
| --- | --- | --- |
| [Entire](https://entire.io/blog/entire-dispatch-0x0002) | Git-linked checkpoints preserve coding-session context. | Link commits, test artifacts and changes to the exact decision. |
| [Agent Trace specification](https://agent-trace.dev/) | Open format for AI code attribution. A standard, not a commercial rival. | Support interoperable attribution and indicate confidence. |
| [DX](https://getdx.com/whitepaper/DevEx-is-for-humans-AX-is-for-agents/) | Agent experience measurement focused on context quality. | Track missing context and rework per repository. |
| [GitHub Copilot](https://docs.github.com/en/copilot/reference/copilot-usage-metrics/copilot-usage-metrics) | Built-in usage, code generation and impact dashboards. | Verify outcomes against PRs and checks with consent. |
| [Claude Code](https://code.claude.com/docs/en/monitoring-usage) | Native monitoring via OpenTelemetry metrics, events and traces. | Ingest native signals and explain where history adds detail. |
| [Codex](https://developers.openai.com/codex/enterprise/admin-setup/) | Workspace analytics and programmatic reporting for administrators. | Reconcile aggregate adoption with task-level evidence. |
| [Cursor analytics](https://cursor.com/docs/account/teams/analytics) | Code tracking and acceptance metrics across workflows. | Separate accepted edits from merged and tested work. |
