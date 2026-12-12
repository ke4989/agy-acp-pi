# agy-acp-pi

[English](README.md) · [简体中文](README.zh-CN.md)

Google Antigravity delegation for [Pi](https://pi.dev) through the official Agent Client Protocol (ACP). One `/agy` control panel brings together models, thinking levels, permissions, shared quotas, sessions and display preferences.

## Features

- **Unified control panel:** keyboard navigation, filtering, current-value selectors and immediately saved defaults.
- **Verified model selection:** query server configuration, select a model and its supported thinking level, and check the confirmed values before sending the task.
- **Five permission modes:** official default approval, OS sandbox, explicit permission skipping, independent agent review, and task-scoped preauthorization with manual or agent fallback.
- **Visual quotas:** shared-pool quota bars, reset countdowns, cache freshness and bounded refresh backoff. Quota queries use official CLI commands.
- **Customizable status:** theme-aware footer or above-editor status, selectable fields and width-limited single-line task details above or below the editor.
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

`pi-acp-delegate` is optional. If installed separately, its `/acp` and `acp_delegate` interfaces can coexist with this package's `/agy`, `agy_delegate` and `agy_usage`. It is not an installation prerequisite or runtime dependency. See [NOTICE.md](NOTICE.md) for upstream attribution.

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

Ask your main assistant to use AGY, supplying the goal, allowed paths and expected deliverables. `agy_delegate` accepts `task`, `model`, `effort`, `newSession`, `proxyPort` or `proxy`, `permissionMode`, and `permissionFallback`. Model IDs and thinking levels come from live server options and are confirmed before the task starts. `agy_usage` accepts optional `refresh` and `model` arguments.

The first delegated task must be self-contained: include the goal, background, allowed paths and expected deliverables. AGY has its own context. Later tasks can reuse a compatible session, or set `newSession: true` for a fresh context.

## Configuration

Settings live in `agy-acp.json` under Pi's agent directory (normally `~/.pi/agent`, or `PI_CODING_AGENT_DIR` when overridden). Copy values from [config.example.json](config.example.json) as needed. `/agy` saves valid persistent settings immediately; task overrides remain task-scoped.

The example matches defaults: no model/effort override, no proxy injection, `inheritPiAcpEnv: false`, default permissions, manual preauthorization fallback, low-effort review, 10-minute task timeout, five-minute quota refresh, footer status, three task rows below the editor, collapsed output, and `approvalCounts: false`. `model`, `effort`, `command`, `proxy` and `proxyPort` are omitted when unset. `permission.deny` may contain explicit deny rules.

### Proxy behavior

No fixed port is injected. AGY inherits the current process environment, including any existing standard proxy variables, or connects directly when the environment has none. Clearing extension proxy settings restores this behavior; it does not remove proxy variables from the parent process.

Use **Proxy Settings** to set a local port, a full URL, a temporary Pi session override, or to clear the proxy. A session override takes precedence over the persistent proxy; a task override takes precedence over both. Set only one of `proxyPort` and `proxy` at each level.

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
| `agent` | Independent model inference reviews requests without tools; failures or uncertainty return to manual approval. |
| `preauth` / `preauthorize` | Task-scoped ACP client rules; uncovered requests use `manual` or `agent` fallback. |

Select modes and reviewer provider/model in **Permission Settings**, or use `/agy permission <mode>`. Review inference uses Pi's model registry and can consume the selected provider's quota independently of AGY. Preauthorization is an in-memory client policy, not an OS sandbox. Paths are canonicalized; command and working-directory grants are exact. Explicit deny rules take priority. Audit summaries use namespaced entries in the Pi session; audit persistence can be disabled.

When no UI is available, a request needing manual approval is cancelled. Model, network and sandbox errors retain the selected permission mode.

### Quotas and display

**Usage & Quotas** and `agy_usage` share one cache. The extension preserves shared groups and reports missing model membership or reset times as unknown. Unsupported JSON schemas or command failures produce a version/command diagnostic; previous values remain visible as stale, and missing values are reported as unknown. The `usage` settings control automatic, startup and after-task refresh, the interval and the query timeout.

**Display & Preferences** controls status fields and placement, quota countdowns, task-row placement/limits, keeping recent tasks, compact approval counts and output expansion. The normal Pi footer remains in use. Full permission and session details are available in the panel and tool result.

## Runtime dependencies

Runtime dependencies are ACP SDK, cross-spawn and zod. Pi supplies its host modules at runtime; they are declared as peer dependencies. The extension loads directly from TypeScript through Pi.

See [CHANGELOG.md](CHANGELOG.md) for release history. Report bugs and feature requests in the [issue tracker](https://github.com/ke4989/agy-acp-pi/issues).

## License and service use

MIT. Copyright (c) 2026 ke4989. Adapted upstream code and its original copyright notice are retained in [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md). Dependencies retain their respective licenses.

This independent extension only invokes the user's locally installed official, unmodified `agy acp` and official CLI usage/version commands. It does not extract credentials, expose a generic API, or convert a subscription into general API access. Authentication stays with the official CLI. Users are responsible for complying with Google's applicable terms, account entitlements and usage limits. This project is not affiliated with or endorsed by Google. Service access and compatibility depend on the official CLI and Google's service.
