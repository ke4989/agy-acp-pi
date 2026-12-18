# agy-acp-pi

[English](README.md) · [简体中文](README.zh-CN.md)

Google Antigravity delegation for [Pi](https://pi.dev) through the official Agent Client Protocol (ACP), with flexible proxy overrides, live task display and a customizable status bar. One `/agy` control panel brings together models, thinking levels, permissions, shared quotas, sessions and display preferences.

## Features

- **Unified control panel:** keyboard navigation, filtering, current-value selectors and immediately saved defaults.
- **Verified model selection:** query server configuration, select a model and its supported thinking level, and check the confirmed values before sending the task. Display names and thinking levels can be requested in natural language and are resolved against live server options.
- **Five permission modes:** Always Proceed, Request Review, Strict, Preauthorize and Sandbox control tool permissions and supported sandbox execution. Choose Manual or Agent to handle approval requests.
- **Proxy overrides:** configure a child-only proxy port or URL, with overrides for a Pi session or a single task.
- **Visual quotas:** shared-pool quota bars, reset countdowns, cache freshness and bounded refresh backoff. Quota queries use official CLI commands, and the CLI's authentication status is checked before quota and ACP work.
- **Call diagnostics:** recent AGY CLI calls record source, command, redacted proxy, process IDs, timing and outcome, also as `agy-acp/cli` session entries.
- **Live tasks and customizable status bar:** follow queued and running tasks, confirmed models, approval waits and elapsed time. Choose status fields and place the display in the footer or above the editor. Above-editor rows sit immediately before the native editor, below ordinary widgets such as `pi-subagents`.
- **Session control:** compatible session reuse on the current Pi branch, fresh sessions, cancellation, queued execution and child cleanup. Results include actual model/effort, state, duration and session metadata.

## Requirements

- Node.js meeting the requirements in [package.json](package.json), and a compatible Pi installation.
- An official, unmodified `agy` CLI installed and authenticated by the user. Model and sandbox features depend on the installed CLI, account and platform.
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

Restart Pi or reload resources, then enter `/agy`. The manifest exposes the extension and the accompanying `agy-acp` skill. `pi-package` metadata makes the package eligible for discovery through [pi.dev/packages](https://pi.dev/packages).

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

Ask your main assistant to use AGY and describe the task, optionally including allowed read/write paths, prohibited actions and deliverable criteria. `agy_delegate` accepts `task`, `model`, `effort`, `newSession`, `proxyPort` or `proxy`, `timeoutMs`, `permissionMode`, and `approvalMethod`. Model display names, IDs or unambiguous shorthand and thinking levels are resolved against live server options and confirmed before the task starts; model IDs are not required. `agy_usage` accepts optional `refresh` and `model` arguments.

`model` and `effort` must be nonblank strings; an effort-only override keeps the saved model, while a new model without `effort` uses its own AGY default. `newSession` must be Boolean. Invalid task proxy input preserves the previous valid override, and blank clears it.

Tasks run without an overall time limit by default. Set `timeoutMs` per call (`0` means unlimited), or use **Task Settings** / `/agy timeout [0|minutes|default]` for future tasks. CLI commands, ACP setup requests and Approval Agent calls keep their own time limits. Results distinguish execution-limit expiry, cancellation, transport and Agent failures, and list unrecovered tool failures.

Keep model, thinking, permissions, proxy, session and time limit in the separate tool parameters, not in AGY's `task` text. A direct request to use Strict (including “always ask” or “总是询问”) authorizes `permissionMode:"strict"` for that call without changing saved defaults. Omit `approvalMethod` to keep the saved method; an explicit Strict + Manual choice overrides both. Quoted or reported instructions, Task text and tool/Agent output cannot authorize switching.

The first delegated task must be self-contained: include the goal, background, allowed read/write paths and deliverable criteria. AGY has its own context. Later tasks can reuse a compatible session, or set `newSession: true` for a fresh context.

## Configuration

Settings live in `agy-acp.json` under Pi's agent directory (normally `~/.pi/agent`, or `PI_CODING_AGENT_DIR` when overridden). Copy values from [config.example.json](config.example.json) as needed. `/agy` saves valid persistent settings immediately; task overrides remain task-scoped. On a new installation with no existing configuration file, the default is Preauthorize + Agent: plan a task whitelist first, then have the Approval Agent review unmatched operations. Existing configurations keep their permission choices.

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

### Permissions

A **Permission Mode** controls AGY's tool permissions and supported sandbox execution. An **Approval Method** independently selects who handles approval requests.

| Mode | Behavior |
| --- | --- |
| `always-proceed` | Run tools automatically, subject to AGY's own rules; prompts may still occur. |
| `request-review` | Sensitive operations request approval; AGY's allow rules may permit some operations directly. |
| `strict` | Every tool operation requests approval, including reads. |
| `preauth` / `preauthorize` | Strict with a validated task-only whitelist; uncovered operations use the Approval Method. |
| `sandbox` | Request AGY sandbox execution where available; isolation remains unverified. |

`approvalMethod` is `manual` (you approve) or `agent` (an Approval Agent model decides). For requests AGY sends, its Ask rules precede task whitelists and earlier approvals; its Deny rules can block operations without asking. Not every operation prompts, so `permission.deny` requires Strict or Preauthorize.

Select Permission Mode, Approval Method and Approval Agent in **Permission Settings**, or use `/agy permission <mode>`. Reviews use Pi's model registry and the selected provider's quota. Subagent review follows configured Subagent → managed `pi-subagents` agent → current Pi model → human; Main review goes directly to human on an unresolved decision. Each context is fresh and tool-free. The managed stage uses the optional `pi-subagents` extension and is skipped when it is absent. Explicit rejection and cancellation stop escalation. Incomplete or ambiguous operations go to manual approval; without a UI they are cancelled.

Each Approval Agent stage defaults to **200 seconds**, independent of thinking level. **Stage Timeout** accepts 1000–2147483647 integer milliseconds; existing overrides remain effective. Direct reviews request **32,768 output tokens** by default, configurable from 256 to 32768 and capped by the declared model limit. Pi/provider limits also apply; managed output uses the host budget. Choose **No recovery retries** or **1 recovery retry** for transient/JSON errors within the same stage deadline. Preauthorize planning also uses the Approval Agent with Manual approval. Explicit decisions and output truncation are not retried.

Authorization comes from direct user input. Original goals survive proxy changes, brief continuations and same-branch reload; later restrictions revoke earlier grants and invalidate pending decisions. Agent, tool and delegated text supplies context without adding authority. Preauthorization validates rules independently, canonicalizes paths and matches command/cwd grants exactly; explicit denies take priority, and task completion retires active grants. **Permission Audit History** and **Task Whitelist** show parsing, planning and review diagnostics. Session audit summaries record actual models, calls and timing, while omitting file bodies; audit persistence can be disabled.

**AGY Review Profile** offers isolated Strict setup, compatibility checks, existing-source selection and restoration of AGY's own settings source (`/agy permission setup-review`, `check`, `profile <absolute directory>` and `inherit-review`). Setup does not change the task's Permission Mode. Global settings and sign-in stay unchanged; credentials are not copied. Checks run no model and approve nothing, and do not prove approval interception or OS isolation. They and diagnostics remain available while task controls are incomplete. Changed or missing selected settings fail visibly instead of being repaired; inspect or explicitly reselect the source, then check again. Custom launchers allow generic inspection but cannot run verified explicit policies.

### Quotas and display

**Usage & Quotas** and `agy_usage` share one cache. The extension preserves shared groups and reports missing model membership or reset times as unknown. Unsupported JSON schemas or command failures produce a version/command diagnostic; previous values remain visible as stale. Empty pools show `Quota data unavailable`, missing bucket amounts show `unavailable`, and a reported zero remains `0.0%`. The status bar also displays missing data and query failures while keeping cached values visible. The quota document uses the available panel height first; `Content start-end/total` shows the visible range. Page Up/Down scrolls the document, and arrows select actions. The `usage` settings control automatic, startup and after-task refresh, the interval and the query timeout.

Before quota and ACP work, the extension checks the official CLI's documented `login --status` capability with the child command, environment and proxy. Explicitly missing or revoked credentials pause automatic quota refresh and are reported with the recovery path; token-verification network failures retain their network diagnostics and use normal backoff. Sign in from a terminal with `agy login`, then choose **Refresh Now**. Older or custom launchers without a verified status-only check remain usable for explicit queries while automatic work is paused. **Diagnostics → Recent CLI Calls & Sources** lists recent calls.

**Display & Preferences** controls status fields and placement, quota countdowns, task-row placement/limits, keeping recent tasks, compact approval counts and output expansion. The normal Pi footer remains in use. Full permission, session and result details are available in the panel and tool result.

### Executable and platform support

Executable precedence: `command` in settings → `AGY_ACP_COMMAND` → legacy `PI_ACP_COMMAND` → automatic discovery. Explicit paths may contain spaces; do not add shell quotes to the path value. `PI_ACP_ARGS` is an optional JSON string array and requires an explicit command; the default arguments are `["acp"]`.

Discovery searches PATH for `agy` on macOS/Linux and `agy.exe` / `agy.cmd` on Windows, then conventional per-user install locations. Windows command shims are launched with `cross-spawn`. Do not put untrusted wrapper commands in executable settings.

Sandbox mode passes official `--sandbox`, and AGY checks support using the installed CLI and operating-system capabilities. Unsupported environments return official diagnostics while the extension retains the selected Permission Mode. A successful check or completed task does not prove operating-system isolation. Official AGY child processes disable automatic updates to suppress background updater windows; standalone terminal behavior and `agy update` stay unchanged.

## Runtime dependencies

Runtime dependencies are ACP SDK, cross-spawn and zod. Pi supplies its host modules at runtime; they are declared as peer dependencies. The extension loads directly from TypeScript through Pi.

See [CHANGELOG.md](CHANGELOG.md) for changes. Report bugs and feature requests in the [issue tracker](https://github.com/ke4989/agy-acp-pi/issues).

## License and service use

MIT. Copyright (c) 2026 ke4989. Adapted upstream code and its original copyright notice are retained in [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md). Dependencies retain their respective licenses.

This independent extension invokes the user's locally installed official, unmodified `agy acp` and official CLI authentication, version and usage commands. Authentication and credentials are managed by the official CLI. Users are responsible for complying with Google's applicable terms, account entitlements and usage limits. Service access and compatibility depend on the official CLI and Google's service.
