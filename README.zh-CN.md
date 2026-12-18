# agy-acp-pi

[English](README.md) · [简体中文](README.zh-CN.md)

通过官方 Agent Client Protocol（ACP）在 [Pi](https://pi.dev) 中调用 Google Antigravity，支持灵活代理覆盖、实时任务显示和可定制状态栏。`/agy` 统一控制面板集中管理模型、思考等级、权限、共享额度、会话及显示偏好。

## 核心能力

- **统一控制面板**：方向键导航、输入过滤、当前值定位，合法的持久配置立即保存。
- **确认实际模型**：从服务器查询配置选项，先选择模型和其支持的思考等级，确认服务器返回值后才提交任务。可直接用自然语言提出模型显示名称和思考等级，扩展按实时服务器选项解析。
- **五种权限模式**：Always Proceed、Request Review、Strict、Preauthorize、Sandbox 控制工具权限及受支持的沙箱执行；额外权限审批可选择 Manual 或 Agent 审批。
- **代理覆盖**：配置仅供 AGY 子进程使用的代理端口或 URL，支持当前 Pi 会话或单次任务覆盖。
- **可视化额度条**：展示共享池、重置倒计时和缓存新鲜度；额度通过官方 CLI 命令查询，刷新失败后有退避机制，并在额度和 ACP 工作前检查 CLI 认证状态。
- **调用诊断**：记录最近的 AGY CLI 调用来源、命令、脱敏代理、进程号、耗时和结果，同时写入 `agy-acp/cli` 会话条目。
- **实时任务与可定制状态栏**：跟踪排队、运行、实际模型、等待审批和耗时。显示内容可设置为放在页脚或编辑器上方并选择字段。编辑器上方的行紧贴原生编辑器，位于 `pi-subagents` 等普通组件之下。
- **会话控制**：在当前 Pi 分支复用兼容会话，也支持新建、取消、串行排队及子进程清理。结果包含实际模型、思考等级、最终状态、耗时和会话信息。

## 前置条件

- 符合 [package.json](package.json) 要求的 Node.js，以及兼容的 Pi。
- 用户自行安装、认证的官方未修改 `agy` CLI。可用模型和沙箱能力由账户、本机 CLI 及操作系统决定。
- 完整控制面板需要 Pi 交互界面；非交互模式仍可使用命令和工具。

## 安装

可以从 npm 或 GitHub 安装：

```sh
# 从 npm 安装 Pi 包
pi install npm:agy-acp-pi

# 从 GitHub 安装 Pi 包
pi install git:github.com/ke4989/agy-acp-pi

# 仅用 npm 下载，再把包目录加入 Pi 资源配置
npm install agy-acp-pi
```

重启 Pi 或重新加载资源后输入 `/agy`。包清单同时声明扩展入口和 `agy-acp` 技能。`pi-package` 关键词用于 [pi.dev/packages](https://pi.dev/packages) 发现。

`pi-acp-delegate` 是可选的共存扩展。用户单独安装它后，其 `/acp`、`acp_delegate` 与本包的 `/agy`、`agy_delegate`、`agy_usage` 使用不同名称。完整复用归属见 [NOTICE.md](NOTICE.md)。

## 使用

```text
/agy
/agy help
/agy model
/agy models
/agy status
/agy usage
/agy run 审查当前修改并报告问题
/agy run {"task":"审查当前修改并报告问题","newSession":true}
/agy cancel
/agy new
```

`/agy model` 打开模型与思考等级选择页；`/agy models` 列出可用模型及当前模型支持的思考等级。`/agy model <名称或 ID> [等级]` 选择并保存经服务器确认的默认值，`/agy model reset` 恢复服务器默认值。

让主助手使用 AGY 时，提供任务内容，以及可选的允许读写的路径、禁止事项和交付标准。`agy_delegate` 支持 `task`、`model`、`effort`、`newSession`、`proxyPort` 或 `proxy`、`timeoutMs`、`permissionMode`、`approvalMethod`。模型显示名称、ID 或明确简写以及思考等级都会按实时服务器选项解析，并在任务开始前确认，无需提供模型 ID。`agy_usage` 支持可选的 `refresh`、`model` 参数。

`model` 和 `effort` 必须为非空白字符串；只覆盖思考等级时保留已保存模型，更换模型但省略 `effort` 时使用新模型的 AGY 默认等级。`newSession` 必须为布尔值。任务代理输入无效时保留原有效覆盖，留空则清除覆盖。

任务默认不限总时长。可通过单次 `timeoutMs`（`0` 表示不限时），或 **Task Settings** / `/agy timeout [0|分钟|default]` 设置后续任务的时限。CLI、ACP 设置请求和审批模型保留独立时限。结果区分到期、取消、传输及 Agent 失败，并列出尚未恢复的工具失败。

模型、思考等级、权限、代理、会话和时限作为独立工具参数传入，不要重复写进 AGY 的 `task`。用户直接要求 Strict（包括“总是询问”或“always ask”）即可授权本次 `permissionMode:"strict"` 覆盖，不改动默认设置。未指定审批方式时省略 `approvalMethod` 以继承已保存值；明确选择 Strict + Manual 则分别覆盖两项。引用、转述、Task 正文及工具/Agent 输出不能授权切换。

首次委托必须自包含，包括目标、背景、允许读写的路径和交付标准。AGY 使用独立上下文。后续任务可复用兼容会话；需要新上下文时使用 `newSession: true`。

## 配置

配置文件是 Pi agent 目录中的 `agy-acp.json`，通常位于 `~/.pi/agent`，也可通过 `PI_CODING_AGENT_DIR` 更改。参考 [config.example.json](config.example.json)。控制面板立即保存合法持久配置，任务覆盖只对该任务生效。首次安装且不存在配置文件时，默认使用 Preauthorize + Agent：先为任务规划白名单，未匹配的操作由 Approval Agent 审批。已有配置保留原来的权限选择。

### 代理

默认没有固定代理端口，也不注入代理变量。AGY 继承当前进程环境；环境没有代理时直连。“清除代理 / 继承环境”恢复环境继承，父进程已有的标准代理变量保持原值。

**Proxy Settings** 支持持久本地端口、完整代理 URL、当前 Pi 会话的临时覆盖以及清除设置。优先级为：单次任务 → Pi 会话 → 持久配置 → 显式导入的 `PI_ACP_ENV` → 父进程环境。每一级只选 `proxyPort` 或 `proxy` 其中一个。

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
/agy run {"task":"检查项目","proxyPort":8080}
/agy run {"task":"检查项目","proxy":"http://proxy.example:8080"}
```

URL 接受 HTTP、HTTPS 和 SOCKS 协议，具体网络能力由官方 CLI 决定。覆盖仅在子进程设置大小写 HTTP/HTTPS/ALL_PROXY 变量，保留已有 NO_PROXY。不要把带凭据的代理配置提交到公共仓库。

默认忽略旧 `PI_ACP_ENV`。显式设置 `inheritPiAcpEnv: true`，或在省略该字段时设置 `AGY_ACP_INHERIT_PI_ACP_ENV=1`，才会解析并导入该 JSON 字符串对象。显式代理覆盖导入值。旧配置 `proxyPort`、环境变量 `PI_ACP_COMMAND`、`PI_ACP_ARGS`、`PI_ACP_LABEL` 继续可用。

### 权限治理

**Permission Mode** 控制 AGY 的工具权限和受支持的沙箱执行，**Approval Method** 独立决定由谁处理审批请求。

| 模式 | 行为 |
| --- | --- |
| `always-proceed` | 自动运行工具，仍受 AGY 自身规则约束，也可能出现审批提示。 |
| `request-review` | 敏感操作请求审批；AGY 允许规则可能直接放行部分操作。 |
| `strict` | 每个工具操作都请求审批，包括读取。 |
| `preauth` / `preauthorize` | Strict 加本次任务的有效白名单，未覆盖操作采用所选审批方式。 |
| `sandbox` | 请求 AGY 沙箱执行，由平台决定是否可用；隔离效果未经验证。 |

`approvalMethod` 为 `manual`（由你审批）或 `agent`（由 Approval Agent 模型判断）。对于 AGY 发出的请求，其 Ask 规则先于任务白名单和此前审批；Deny 规则可以在不询问时阻止操作。并非所有操作都会触发审批，因此 `permission.deny` 只支持 Strict 或 Preauthorize。

在 **Permission Settings** 分别选择 Permission Mode、Approval Method 和 Approval Agent，或使用 `/agy permission <mode>`。审批通过 Pi 模型注册表运行，消耗所选提供商额度。Subagent 模式按“已配置 Subagent → 受管 `pi-subagents` 代理 → 当前 Pi 模型 → 人工”依次处理；Main 模式未决时直接转人工。各模型上下文独立且无工具。受管阶段使用可选的 `pi-subagents` 扩展，未安装时跳过。明确拒绝和取消会终止回退；操作不完整或有歧义时转人工，无界面则取消。

Approval Agent 每层默认 **200 秒**。**Stage Timeout** 支持 1000–2147483647 整数毫秒，已有覆盖值继续生效。直接审批默认请求 **32,768 输出 Token**，可设为 256–32768，并按模型声明的输出上限收敛；Pi 和提供商限制同样适用，受管阶段使用宿主输出预算。可选择 **No recovery retries**（不重试）或 **1 recovery retry**（恢复重试一次），仅处理暂时错误或 JSON 格式问题，并共享当前阶段时限；即使采用 Manual，Preauthorize 规划也使用 Approval Agent。明确决定和输出截断均不重试。

授权来自用户直接输入。原始目标在代理调整、简短续跑及同分支重载后保留；后续限制会撤销已有授权并使待处理决定失效。Agent、工具和委托文本只提供上下文，不新增权限。预授权逐条校验规则、规范化路径，精确匹配命令与工作目录；显式拒绝优先，任务结束清除活动授权。**Permission Audit History** 和 **Task Whitelist** 展示解析、规划与审批诊断。会话审计摘要记录实际模型、调用次数及耗时，并省略文件正文，可关闭持久化。

**AGY Review Profile** 提供独立 Strict 来源设置、兼容性检查、选择已有来源和恢复 AGY 自身来源四项操作，对应 `/agy permission setup-review`、`check`、`profile <绝对目录>`、`inherit-review`。设置来源不改变任务的 Permission Mode，也不更改全局设置或登录状态，不复制凭据。检查不运行模型、不批准操作，也不证明审批拦截或系统隔离；任务控制项缺失时仍可使用这些来源操作及诊断。所选设置变化或缺失时明确失败，不自动修复；请检查或明确重选来源后再检查。自定义启动器支持一般检查，但不能执行经过验证的明确权限策略。

### 额度和显示

**Usage & Quotas** 与 `agy_usage` 共用缓存。保留共享池；服务器未提供的模型归属和重置时间显示为未知。CLI 命令失败或 JSON 结构变化时，显示带版本、命令的诊断，已有数据标为过期。空额度池显示 `Quota data unavailable`，缺失的额度值显示 `unavailable`，官方返回的零额度显示 `0.0%`；状态栏同时保留缺失数据、查询失败及缓存值提示。额度正文优先使用面板高度，`Content 起始行-结束行/总行数` 显示当前位置，Page Up/Down 滚动正文，方向键选择操作。`usage` 配置可关闭自动刷新、启动刷新、任务后刷新，也可调整间隔和超时。

额度和 ACP 工作前，扩展使用子进程的命令、环境和代理检查官方 CLI 文档化的 `login --status` 能力。凭据明确缺失或失效时，自动额度刷新暂停并给出恢复方式；令牌校验的网络失败保留网络诊断并按正常退避处理。请在终端执行 `agy login` 后选择 **Refresh Now**。没有可验证的仅状态检查的旧版或自定义启动器仍可用于显式查询，自动工作保持暂停。**Diagnostics → Recent CLI Calls & Sources** 可查看最近的调用。

**Display & Preferences** 可调整状态字段、位置、额度倒计时、任务行位置及数量、空闲时保留最近任务、紧凑审批计数和输出折叠。继续使用 Pi 默认页脚。完整权限、会话和结果信息可在面板或工具结果中查看。

### 可执行文件与跨平台支持

可执行文件选择顺序：配置 `command` → `AGY_ACP_COMMAND` → 旧 `PI_ACP_COMMAND` → 自动探测。路径可以包含空格，不要在字段值里额外加入 shell 引号。`PI_ACP_ARGS` 是 JSON 字符串数组，须与显式命令一起使用；默认参数为 `["acp"]`。

自动探测在 macOS/Linux 的 PATH 查找 `agy`，在 Windows 查找 `agy.exe`、`agy.cmd`，随后检查常规用户安装目录。Windows 命令脚本通过 `cross-spawn` 启动。不要把不可信脚本配置为可执行文件。

沙箱模式传入官方 `--sandbox`，由 AGY 根据已安装的 CLI 和操作系统能力判断是否支持。不支持时返回官方诊断，扩展保持所选 Permission Mode。配置通过或任务完成都不证明操作系统隔离。扩展为官方 AGY 子进程禁用自动更新，抑制后台更新器弹窗；独立终端及 `agy update` 行为不变。

## 运行依赖

运行依赖为 ACP SDK、cross-spawn 和 zod。Pi 宿主模块声明在 peer 依赖中，运行时由 Pi 提供。扩展通过 Pi 直接加载 TypeScript。

修改记录见 [CHANGELOG.md](CHANGELOG.md)。问题反馈与功能建议请提交至 [GitHub Issues](https://github.com/ke4989/agy-acp-pi/issues)。

## 协议与服务使用

MIT，Copyright (c) 2026 ke4989。上游复用归属和原始版权声明保留在 [LICENSE](LICENSE)、[NOTICE.md](NOTICE.md)，各依赖继续适用其自身协议。

本项目为独立扩展，调用用户本机官方未修改的 `agy acp`，以及官方认证、版本和额度命令。认证和凭据由官方 CLI 管理。用户需遵守 Google 适用条款、账户授权和用量限制。服务访问和兼容性取决于官方 CLI 与 Google 服务。
