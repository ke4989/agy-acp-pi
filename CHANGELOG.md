# Changelog

## 0.1.3

### Features

- Introduce five explicit Permission Modes — Always Proceed, Request Review, Strict, Preauthorize and Sandbox — with an independent Manual or Agent Approval Method. Mode-only and method-only task overrides preserve the other saved choice.
- Add isolated Review Profile setup, selection and compatibility checks without changing global AGY settings or sign-in. Source-profile setup and diagnostics remain available before task permissions are selected.
- Recognize direct task-specific permission choices such as “always ask” and “总是询问” as Strict, including combined Strict + Manual requests. Task overrides do not change saved settings.

### Improvements

- Separate Permission Mode, Approval Method, Approval Agent and Review Profile throughout the panel, commands, tools, status and results. Keep model, thinking, proxy, session, permissions and execution limits in task parameters rather than the AGY work description.
- Improve settings help, cursor-following descriptions and input guidance. Preserve the saved-value mark until confirmation and keep recoverable errors on the current page or task draft.
- Show elapsed time alone for unlimited tasks. Default task details to above the editor independently of footer status, preserve saved preferences and respect task-row limits.
- Include effective permissions, sandbox limitations and reported tool failures in results, including failed and cancelled tasks. Clarify Approval Agent recovery retries and keep them within the stage deadline.
- Disable automatic updates in extension-launched official AGY processes to suppress background updater windows, while leaving standalone terminal updates available.
- Reorganize the bilingual user guides and English Skill around installation, task parameters, settings and permission recovery.

### Fixes and compatibility

- Require explicit supported permission choices instead of silently migrating legacy `default`, `skip` or `agent` modes. Give recovery instructions; retain only the equivalent `preauthorize` spelling and saved Preauthorize fallback method. Reject the obsolete `permissionFallback` parameter and command alias.
- Require Strict or Preauthorize for operation restrictions (`permission.deny`); reject incompatible tasks before execution without switching modes. Preserve AGY's own Ask/Deny rules and workspace-access restrictions.
- Keep permission profiles separate and stable, detect changed or missing selected settings, and invalidate pending decisions when policy or user authorization changes. Preserve newly saved Deny rules during concurrent settings updates.
- Restrict permission-change authorization to trusted direct user choices and explicit command/panel controls. Reject quoted or reported directives, conflicting choices, duplicate permission keys and revoked overrides before prompting.
- Validate model, thinking and session parameters even when supplied through command JSON. Preserve single-task limits, including `0` for unlimited, and keep model/effort inheritance independent.
- Allow clearing a task proxy override and retain an existing valid proxy when replacement input is invalid. Preserve environment/direct defaults, full proxy URLs, session/task overrides and Windows command-shim support.
- Report incompatible ACP protocols, unsafe session modes and unsupported permission configurations, including changes reported during a task. Retain hidden Windows launches and owned-process cleanup on cancellation, timeout and transport failure. Sandbox availability remains AGY/platform-dependent; successful work does not establish OS isolation.

## 0.1.2

- Preserve direct-user authorization across continuation and branch reload; apply later restrictions and retire task grants. Parse real AGY command/write/edit requests, validate preauthorization rules independently, and improve redacted permission diagnostics without changing the review escalation order.
- Check official CLI review policies and live ACP modes before and during Agent/Preauthorize work; report notification-time policy violations as task failures. Keep exact grants, explicit denials and cancellation boundaries.
- Default task execution to unlimited; add per-call and persistent execution limits, pause explicit budgets during manual approval, and retain independent setup/reviewer/CLI deadlines. Report typed failures and current unrecovered tool failures with scoped process/timer cleanup.
- Stop Windows CLI and ACP shim process trees on cancellation, expiry and transport failures while preserving cross-spawn launches.
- Default every Approval Agent stage to 200 seconds and direct output requests to 32,768 tokens. Retain existing overrides, allow longer custom deadlines within the Node timer range, respect model limits, and prevent retries on truncated output.
- Update the control panel, tools, configuration example, concise Skill guidance and bilingual documentation. Keep the public repository focused on runtime source and user documentation while retaining environment/direct proxy defaults, URL/session/task overrides, cross-spawn shims, runtime dependencies and MIT attribution.

## 0.1.1

- Give quota documents priority over the action list so all shared pools fit when space allows; show the content range and paging controls for smaller terminals. Fix third-party quota rows being hidden below their group heading.
- Show unavailable pool/bucket data explicitly, preserve zero and count-only allowances, and include missing data, reset times and failed-query/cache state in status-bar quota summaries.
- Keep the official CLI quota schema working for Gemini and third-party weekly and 5-hour pools, including a full allowance with no reset time; preserve legacy usage command support and the existing refresh/authentication lifecycle.

- Escalate unresolved Subagent permission reviews through a tool-free managed `pi-subagents` agent, then the current Pi model, then manual approval. Record every stage; preserve explicit rejection, cancellation and incomplete-operation boundaries.
- Accept conversational model display names and thinking levels without requiring IDs; prevent repeated numeric tokens from matching the wrong model version or quota group.
- Check the official CLI's documented `login --status` capability before quota and ACP operations, using the child environment and proxy. Pause automatic quota work on explicit authentication failures, keep cached quotas visible and recover through an explicit refresh after signing in from a terminal. Distinguish token-verification network failures from missing credentials.
- Apply failure deadlines to startup, timer and after-task quota requests, make startup idempotent, invalidate the version capability when the launch context changes, and stop pending processes and timers on shutdown. Explicit queries remain available, including for older or custom launchers, while automatic work is paused without a verified authentication check.
- Record redacted call sources, commands, arguments, proxy, process IDs, timestamps and outcomes in recent diagnostics and `agy-acp/cli` session entries.
- Place TUI above-editor status and task rows immediately before the native editor through editor-factory composition, below ordinary widgets such as `pi-subagents`. Preserve editor focus, callbacks, cursor markers and mouse coordinates; update mounted components in place. Footer/below-editor and RPC displays keep their native surfaces.
- Improve compatibility with unsupported authentication-check syntax and CLI versions prefixed with `v`; apply quota query timeouts to authentication probes and retain version/command context in quota parsing errors.
- Require an explicitly selected Subagent reviewer model and a managed-review response reporting zero tool calls; redact executable diagnostics.
- Update the package description and synchronize the package, lockfile, ACP client and diagnostic display versions.

## 0.1.0

Initial release of agy-acp-pi.

- Unified `/agy` control panel, live server model/effort discovery and confirmed result metadata.
- Five permission modes, independent review and task-scoped preauthorization.
- Shared official quota cache, visual quota bars and diagnostic handling for unknown usage schemas.
- Theme-aware status placement, configurable fields and single-line task details.
- Environment/direct proxy defaults, explicit local port or URL overrides, opt-in legacy environment import.
- Cross-platform executable discovery, Windows command-shim support and official sandbox capability validation.
- English skill and bilingual documentation with MIT licensing and upstream attribution.
