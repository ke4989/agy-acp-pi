# Changelog

## 0.1.2

- Add explicit isolated Strict review setup and compatibility checks without editing existing global settings or copying credentials. Bind reviewed sessions to the selected profile and policy, keep saved permission choices, and use version-neutral configuration diagnostics.

- Preserve direct-user authorization across continuation and branch reload; apply later restrictions and retire task grants. Parse real AGY command/write/edit requests, validate preauthorization rules independently, and improve redacted permission diagnostics without changing the review escalation order.
- Check official CLI review policies and live ACP modes before and during Agent/Preauthorize work; report notification-time policy violations as task failures. Keep exact grants, explicit denials and cancellation boundaries.
- Default task execution to unlimited; add per-call and persistent execution limits, pause explicit budgets during manual approval, and retain independent setup/reviewer/CLI deadlines. Report typed failures and current unrecovered tool failures with scoped process/timer cleanup.
- Stop Windows CLI and ACP shim process trees on cancellation, expiry and transport failures while preserving cross-spawn launches.
- Default every Approval Agent stage to 200 seconds and direct output requests to 32,768 tokens. Retain existing overrides, allow longer custom deadlines within the Node timer range, respect model limits, and prevent retries on truncated output.
- Update the control panel, tools, configuration example, concise Skill guidance and bilingual documentation. Keep the public repository focused on runtime source and user documentation while retaining environment/direct proxy defaults, URL/session/task overrides, cross-spawn shims, runtime dependencies and MIT attribution.

## 0.1.1 - 2026-12-13

- Give quota documents priority over the action list so all shared pools fit when space allows; show the content range and paging controls for smaller terminals. Fix third-party quota rows being hidden below their group heading.
- Show unavailable pool/bucket data explicitly, preserve zero and count-only allowances, and include missing data, reset times and failed-query/cache state in status-bar quota summaries.
- Verify the current official CLI quota schema with both Gemini and third-party weekly/5h pools, including a full allowance with no reset time; preserve legacy usage command support and the existing refresh/authentication lifecycle.

- Escalate unresolved Subagent permission reviews through a tool-free managed `pi-subagents` agent, then the current Pi model, then manual approval. Record every stage; preserve explicit rejection, cancellation and incomplete-operation boundaries.
- Accept conversational model display names and thinking levels without requiring IDs; prevent repeated numeric tokens from matching the wrong model version or quota group.
- Check the official CLI's documented `login --status` capability before quota and ACP operations, using the child environment and proxy. Pause automatic quota work on explicit authentication failures, keep cached quotas visible and recover through an explicit refresh after signing in from a terminal. Distinguish token-verification network failures from missing credentials.
- Apply failure deadlines to startup, timer and after-task quota requests, make startup idempotent, invalidate the version capability when the launch context changes, and stop pending processes and timers on shutdown. Explicit queries remain available, including for older or custom launchers, while automatic work is paused without a verified authentication check.
- Record redacted call sources, commands, arguments, proxy, process IDs, timestamps and outcomes in recent diagnostics and `agy-acp/cli` session entries.
- Place TUI above-editor status and task rows immediately before the native editor through editor-factory composition, below ordinary widgets such as `pi-subagents`. Preserve editor focus, callbacks, cursor markers and mouse coordinates; update mounted components in place. Footer/below-editor and RPC displays keep their native surfaces.
- Improve compatibility with unsupported authentication-check syntax and CLI versions prefixed with `v`; apply quota query timeouts to authentication probes and retain version/command context in quota parsing errors.
- Require an explicitly selected Subagent reviewer model and a managed-review response reporting zero tool calls; redact executable diagnostics.
- Update the package description and synchronize the package, lockfile, ACP client and diagnostic display versions.

## 0.1.0 - 2026-12-12

Initial release of agy-acp-pi.

- Unified `/agy` control panel, live server model/effort discovery and confirmed result metadata.
- Five permission modes, independent review and task-scoped preauthorization.
- Shared official quota cache, visual quota bars and diagnostic handling for unknown usage schemas.
- Theme-aware status placement, configurable fields and single-line task details.
- Environment/direct proxy defaults, explicit local port or URL overrides, opt-in legacy environment import.
- Cross-platform executable discovery, Windows command-shim support and official sandbox capability validation.
- English skill and bilingual documentation with MIT licensing and upstream attribution.
