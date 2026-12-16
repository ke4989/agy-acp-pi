# agy-acp-pi

[English](README.md) · [简体中文](README.zh-CN.md)

Google Antigravity delegation for [Pi](https://pi.dev) through the official Agent Client Protocol (ACP), with flexible proxy overrides, live task display and a customizable status bar. One `/agy` control panel brings together models, thinking levels, permissions, shared quotas, sessions and display preferences.

## Features

- **Unified control panel:** keyboard navigation, filtering, current-value selectors and immediately saved defaults.
- **Verified model selection:** query server configuration, select a model and its supported thinking level, and check the confirmed values before sending the task. Display names and thinking levels can be requested in natural language and are resolved against live server options.
- **Five permission modes:** official default approval, OS sandbox, explicit permission skipping, independent subagent review, and task-scoped preauthorization with manual or model review.
- **Proxy overrides:** configure a child-only proxy port or URL, with overrides for a Pi session or a single task.
- **Visual quotas:** shared-pool quota bars, reset countdowns, cache freshness and bounded refresh backoff. Quota queries use official CLI commands, and the CLI's authentication status is checked before quota and ACP work.
- **Call diagnostics:** recent AGY CLI calls record source, command, redacted proxy, process IDs, timing and outcome, also as `agy-acp/cli` session entries.
- **Live tasks and customizable status bar:** follow queued and running tasks, confirmed models, approval waits and elapsed time. Choose status fields and place the display in the footer or above the editor. Above-editor rows sit immediately before the native editor, below ordinary widgets such as `pi-subagents`.
- **Session control:** compatible session reuse on the current Pi branch, fresh sessions, cancellation, queued execution and child cleanup. Results include actual model/effort, state, duration and session metadata.

## Requirements

- Node.js **22.19.0 or newer** and a compatible Pi installation.
- An official, unmodified `agy` CLI installed and authenticated by the user. Version 1.5.21 provides the legacy official usage command; 1.5.22+ uses `usage --json`. Model and sandbox features depend on the installed CLI and platform.
- A terminal with Pi's interactive UI for the full panel; commands and tools also work in noninteractive mode.

## Install

Install from npm or GitHub:

```sh
# Pi package from npm
pi install npm:agy-acp-pi

# Pi package from GitHub
pi install git:github.com/ke4989/agy-acp-pi

# Download with npm only; then add the package directory to Pi resources
npm install agy-acp-pi
```

Restart Pi or reload resources, then enter `/agy`. The manifest exposes the extension and the accompanying `agy-acp` skill. `pi-package` metadata makes the package eligible for discovery through [pi.dev/packages](https://pi.dev/packages); publication and indexing are separate steps.

`pi-acp-delegate` is optional. If installed separately, its `/acp` and `acp_delegate` interfaces can coexist with this package's `/agy`, `agy_delegate` and `agy_usage`. See [NOTICE.md](NOTICE.md) for upstream attribution.

## Use

```text
/agy
/agy help
/agy model
/agy models
/agy status
/agy usage
/agy run Review the current changes and report findings
/agy run {"task":"Review the current changes","newSession":true}
/agy cancel
/agy new
```

`/agy model` opens the model and thinking-level selector. `/agy models` lists available models and the current model's supported thinking levels. `/agy model <name or ID> [level]` selects and saves a confirmed default; `/agy model reset` restores the server defaults.

Ask your main assistant to use AGY, supplying the goal, allowed read/write paths, prohibited actions and deliverable criteria. `agy_delegate` accepts `task`, `model`, `effort`, `newSession`, `proxyPort` or `proxy`, `timeoutMs`, `permissionMode`, and `permissionFallback`. Model display names, IDs or unambiguous shorthand and thinking levels are resolved against live server options and confirmed before the task starts; model IDs are not required. `agy_usage` accepts optional `refresh` and `model` arguments.

Tasks run without an overall time limit by default. Set `timeoutMs` per call (`0` means unlimited), or use **Task Settings** / `/agy timeout [0|minutes|default]` for future tasks. Explicit limits exclude queue and manual approval waits; CLI, ACP setup and reviewer deadlines remain independent. Results distinguish deadline, cancellation, transport and agent failures, and include unrecovered tool failures.

The first delegated task must be self-contained: include the goal, background, allowed read/write paths and deliverable criteria. AGY has its own context. Later tasks can reuse a compatible session, or set `newSession: true` for a fresh context.

## Configuration

Settings live in `agy-acp.json` under Pi's agent directory (normally `~/.pi/agent`, or `PI_CODING_AGENT_DIR` when overridden). Copy values from [config.example.json](config.example.json) as needed. `/agy` saves valid persistent settings immediately; task overrides remain task-scoped.

The example matches defaults: no model/effort override, no proxy injection, `inheritPiAcpEnv: false`, default permissions, manual preauthorization fallback, low-effort review, unlimited task execution, five-minute quota refresh, footer status, three task rows below the editor, collapsed output, and `approvalCounts: false`. `model`, `effort`, `command`, `proxy` and `proxyPort` are omitted when unset. `permission.deny` may contain explicit deny rules.

### Proxy behavior

No fixed port is injected. AGY inherits the current process environment, including any existing standard proxy variables, or connects directly when the environment has none. Clearing extension proxy settings restores environment inheritance. Parent proxy variables retain their existing values.

Use **Proxy Settings** to set a persistent local port, a full URL, a temporary Pi session override, or to clear the proxy. Precedence is: task → Pi session → persistent settings → explicitly imported `PI_ACP_ENV` → parent environment. Set only one of `proxyPort` and `proxy` at each level.

```json
{ "proxyPort": 8080 }
```

```json
{ "proxy": "socks5://127.0.0.1:1080" }
```

```text
/agy proxy 8080
/agy proxy http://proxy.example:8080
/agy proxy clear
/agy run {"task":"Inspect the project","proxyPort":8080}
/agy run {"task":"Inspect the project","proxy":"http://proxy.example:8080"}
```

Full URLs support HTTP, HTTPS and SOCKS schemes; actual transport support is determined by the official AGY CLI. Overrides set upper- and lowercase HTTP/HTTPS/ALL_PROXY variables in the child only. Existing NO_PROXY values are preserved. Avoid embedding credentials in shared configuration.

Legacy `PI_ACP_ENV` is ignored unless `inheritPiAcpEnv: true` is explicitly configured, or `AGY_ACP_INHERIT_PI_ACP_ENV=1` is set with the setting omitted. It must be a JSON object of strings. Explicit proxy settings override imported proxy values. Legacy `proxyPort`, `PI_ACP_COMMAND`, `PI_ACP_ARGS` and `PI_ACP_LABEL` remain readable.

### Executable and platform support

Executable precedence: `command` in settings → `AGY_ACP_COMMAND` → legacy `PI_ACP_COMMAND` → automatic discovery. Explicit paths may contain spaces; do not add shell quotes to the path value. `PI_ACP_ARGS` is an optional JSON string array and requires an explicit command; the default arguments are `["acp"]`.

Discovery searches PATH for `agy` on macOS/Linux and `agy.exe` / `agy.cmd` on Windows, then conventional per-user install locations. Windows command shims are launched with `cross-spawn`. Do not put untrusted wrapper commands in executable settings.

Sandbox mode passes official `--sandbox`, and AGY checks support using the installed CLI and operating-system capabilities. Unsupported environments return official diagnostics while the extension retains the selected permission mode.

### Permissions

| Mode | Behavior |
| --- | --- |
| `default` | Official AGY rules, with manual approval when requested. |
| `sandbox` | Request the official OS sandbox; AGY validates availability. |
| `skip` | Explicitly selected official `--dangerously-skip-permissions`. |
| `agent` | Independent model inference reviews requests without tools; unresolved reviews escalate through a managed `pi-subagents` agent and the current Pi model before manual approval. |
| `preauth` / `preauthorize` | Task-scoped ACP client rules; uncovered requests use `manual` or `agent` fallback. |

Select modes and reviewer provider/model in **Permission Settings**, or use `/agy permission <mode>`. Reviews use Pi's model registry and the selected provider's quota. Subagent review follows configured Subagent → managed `pi-subagents` agent → current Pi model → human; Main review goes directly to human on an unresolved decision. Each context is fresh and tool-free. The managed stage uses the optional `pi-subagents` extension and is skipped when it is absent. Explicit rejection and cancellation stop escalation. Incomplete or ambiguous operations go to manual approval; without a UI they are cancelled.

Each Approval Agent stage defaults to **200 seconds**, independent of thinking level. **Stage Timeout** accepts 1000–2147483647 integer milliseconds; existing overrides remain effective. Direct reviews request **32,768 output tokens** by default, configurable from 256 to 32768 and capped by the declared model limit. Pi/provider limits also apply; managed output uses the host budget. One configurable transient/JSON recovery retry shares the stage deadline. Explicit decisions and output truncation are not retried.

Authorization comes from direct user input. Original goals survive proxy changes, brief continuations and same-branch reload; later restrictions revoke earlier grants and invalidate pending decisions. Agent, tool and delegated text supplies context without adding authority. Preauthorization validates rules independently, canonicalizes paths and matches command/cwd grants exactly; explicit denies take priority, and task completion retires active grants. **Permission History** and **Whitelist** show parsing, planning and review diagnostics. Session audit summaries record actual models, calls and timing, while omitting file bodies; audit persistence can be disabled.

Official Agent/Preauthorize tasks require **Request Review** or **Strict** (which also reviews reads). The extension checks the selected profile and live ACP mode before prompting; `default` mode and root `--settings` alone do not establish review enforcement. Saved permission choices need no repeated selection, and configuration errors do not trigger a change of mode. Preauthorization remains an in-memory ACP client policy; sandboxing stays with the official CLI.

If normal AGY usage proceeds automatically, choose **Permission Settings → Set Up Isolated Strict Review**, or run `/agy permission setup-review`. This explicit operation creates a separate Strict profile and checks it without inference before enabling it; existing Pi/AGY settings and authentication remain unchanged, and credentials are not copied. `/agy permission check` checks compatibility, `/agy permission profile <absolute directory>` selects an existing profile, and `/agy permission inherit-review` restores inheritance while keeping profile files and history. Selection is stored in `agy-acp/review-selection.json` beside `agy-acp.json`. Normal tasks only read this selection; reviewed sessions bind to the effective profile and policy. Configuration checks and live permission interception are verified separately. Custom launchers retain their configuration.

### Quotas and display

**Usage & Quotas** and `agy_usage` share one cache. The extension preserves shared groups and reports missing model membership or reset times as unknown. Unsupported JSON schemas or command failures produce a version/command diagnostic; previous values remain visible as stale. Empty pools show `Quota data unavailable`, missing bucket amounts show `unavailable`, and a reported zero remains `0.0%`. The status bar also displays missing data and query failures while keeping cached values visible. The quota document uses the available panel height first; `Content start-end/total` shows the visible range. Page Up/Down scrolls the document, and arrows select actions. The `usage` settings control automatic, startup and after-task refresh, the interval and the query timeout.

Before quota and ACP work, the extension checks the official CLI's documented `login --status` capability with the child command, environment and proxy. Explicitly missing or revoked credentials pause automatic quota refresh and are reported with the recovery path; token-verification network failures retain their network diagnostics and use normal backoff. Sign in from a terminal with `agy login`, then choose **Refresh Now**. Older or custom launchers without a verified status-only check remain usable for explicit queries while automatic work is paused. **Diagnostics → Recent CLI Calls & Sources** lists recent calls.

**Display & Preferences** controls status fields and placement, quota countdowns, task-row placement/limits, keeping recent tasks, compact approval counts and output expansion. The normal Pi footer remains in use. Full permission and session details are available in the panel and tool result.

## Runtime dependencies

Runtime dependencies are ACP SDK, cross-spawn and zod. Pi supplies its host modules at runtime; they are declared as peer dependencies. The extension loads directly from TypeScript through Pi.

See [CHANGELOG.md](CHANGELOG.md) for release history. Report bugs and feature requests in the [issue tracker](https://github.com/ke4989/agy-acp-pi/issues).

## License and service use

MIT. Copyright (c) 2026 ke4989. Adapted upstream code and its original copyright notice are retained in [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md). Dependencies retain their respective licenses.

This independent extension invokes the user's locally installed official, unmodified `agy acp` and official CLI authentication, version and usage commands. Authentication and credentials are managed by the official CLI. Users are responsible for complying with Google's applicable terms, account entitlements and usage limits. Service access and compatibility depend on the official CLI and Google's service.
