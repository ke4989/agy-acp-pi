# agy-acp-pi

[English](README.md) · [简体中文](README.zh-CN.md)

通过官方 Agent Client Protocol（ACP）在 [Pi](https://pi.dev) 中调用 Google Antigravity，支持灵活代理覆盖、实时任务显示和可定制状态栏。`/agy` 统一控制面板集中管理模型、思考等级、权限、共享额度、会话及显示偏好。

## 核心能力

- **统一控制面板**：方向键导航、输入过滤、当前值定位，合法的持久配置立即保存。
- **确认实际模型**：从服务器查询配置选项，先选择模型和其支持的思考等级，确认服务器返回值后才提交任务。可直接用自然语言提出模型显示名称和思考等级，扩展按实时服务器选项解析。
- **五种权限模式**：官方默认审批、操作系统沙箱、显式跳过审批、独立子代理审批，以及带手动或模型审批的任务级预授权。
- **代理覆盖**：配置仅供 AGY 子进程使用的代理端口或 URL，支持当前 Pi 会话或单次任务覆盖。
- **可视化额度条**：展示共享池、重置倒计时和缓存新鲜度；额度通过官方 CLI 命令查询，刷新失败后有退避机制，并在额度和 ACP 工作前检查 CLI 认证状态。
- **调用诊断**：记录最近的 AGY CLI 调用来源、命令、脱敏代理、进程号、耗时和结果，同时写入 `agy-acp/cli` 会话条目。
- **实时任务与可定制状态栏**：跟踪排队、运行、实际模型、等待审批和耗时。显示内容可设置为放在页脚或编辑器上方并选择字段。编辑器上方的行紧贴原生编辑器，位于 `pi-subagents` 等普通组件之下。
- **会话控制**：在当前 Pi 分支复用兼容会话，也支持新建、取消、串行排队及子进程清理。结果包含实际模型、思考等级、最终状态、耗时和会话信息。

## 前置条件

- Node.js **22.19.0 或更高版本**，以及兼容的 Pi。
- 用户自行安装、认证的官方未修改 `agy` CLI。1.5.21 提供旧版官方额度命令，1.5.22 起采用 `usage --json`。可用模型和沙箱能力由本机 CLI 及操作系统决定。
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

重启 Pi 或重新加载资源后输入 `/agy`。包清单同时声明扩展入口和 `agy-acp` 技能。`pi-package` 关键词用于 [pi.dev/packages](https://pi.dev/packages) 发现；发布和索引收录是不同步骤。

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

让主助手使用 AGY 时，提供目标、允许读写的路径、禁止事项和交付标准。`agy_delegate` 支持 `task`、`model`、`effort`、`newSession`、`proxyPort` 或 `proxy`、`permissionMode`、`permissionFallback`。模型显示名称、ID 或明确简写以及思考等级都会按实时服务器选项解析，并在任务开始前确认，无需提供模型 ID。`agy_usage` 支持可选的 `refresh`、`model` 参数。

首次委托必须自包含，包括目标、背景、允许读写的路径和交付标准。AGY 使用独立上下文。后续任务可复用兼容会话；需要新上下文时使用 `newSession: true`。

## 配置

配置文件是 Pi agent 目录中的 `agy-acp.json`，通常位于 `~/.pi/agent`，也可通过 `PI_CODING_AGENT_DIR` 更改。参考 [config.example.json](config.example.json)。控制面板立即保存合法持久配置，任务覆盖只对该任务生效。

示例与默认行为一致：不覆盖模型和思考等级、不注入代理、`inheritPiAcpEnv: false`、默认权限、手动预授权后备、低思考等级审批、任务超时 10 分钟、额度每 5 分钟刷新、状态放在页脚、编辑器下方最多 3 条任务、折叠长输出、`approvalCounts: false`。未设置的 `model`、`effort`、`command`、`proxy`、`proxyPort` 不出现在示例中。`permission.deny` 可包含显式拒绝规则。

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

### 可执行文件与跨平台支持

可执行文件选择顺序：配置 `command` → `AGY_ACP_COMMAND` → 旧 `PI_ACP_COMMAND` → 自动探测。路径可以包含空格，不要在字段值里额外加入 shell 引号。`PI_ACP_ARGS` 是 JSON 字符串数组，须与显式命令一起使用；默认参数为 `["acp"]`。

自动探测在 macOS/Linux 的 PATH 查找 `agy`，在 Windows 查找 `agy.exe`、`agy.cmd`，随后检查常规用户安装目录。Windows 命令脚本通过 `cross-spawn` 启动。不要把不可信脚本配置为可执行文件。

沙箱模式传入官方 `--sandbox`，由 AGY 根据已安装的 CLI 和操作系统能力判断是否支持。不支持时返回官方诊断，扩展保持所选权限模式。

### 权限治理

| 模式 | 行为 |
| --- | --- |
| `default` | 使用官方规则，需要时手动审批。 |
| `sandbox` | 请求官方操作系统沙箱，由 AGY 验证支持情况。 |
| `skip` | 仅在显式选择后使用官方 `--dangerously-skip-permissions`。 |
| `agent` | 无工具的独立模型推理检查权限请求；未决时依次升级到受管 `pi-subagents` 代理和当前 Pi 模型，最后转手动审批。 |
| `preauth` / `preauthorize` | ACP 客户端任务级预授权；范围外操作采用 `manual` 或 `agent` 后备。 |

在 **Permission Settings** 选择模式及审批模型，或使用 `/agy permission <mode>`。审批推理通过 Pi 模型注册表运行，可能独立消耗所选提供商额度。选择 Subagent 审批模型时，每个模型阶段都在无工具的全新上下文中运行：已配置的 Subagent 提供商/模型，然后是临时 `pi-subagents` 代理（需要可选的 `pi-subagents` 扩展，未安装时跳过该阶段），最后是当前 Pi 模型。阶段失败、超时、返回不完整的操作信息或要求人工时进入下一阶段；有效拒绝和任务取消立即终止，信息不完整的操作不会自动批准。预授权是内存中的客户端策略，不是系统沙箱；冻结规范化路径，精确匹配命令和工作目录，显式拒绝规则优先。审计摘要保存在 Pi 会话的命名空间条目，并记录每个审批阶段，可关闭持久化。

没有可用界面时，需要手动审批的请求会取消。模型、网络或沙箱错误发生后，保持所选权限模式。

### 额度和显示

**Usage & Quotas** 与 `agy_usage` 共用缓存。保留共享池；服务器未提供的模型归属和重置时间显示为未知。CLI 命令失败或 JSON 结构变化时，显示带版本、命令的诊断，已有数据标为过期。空额度池显示 `Quota data unavailable`，缺失的额度值显示 `unavailable`，官方返回的零额度显示 `0.0%`；状态栏同时保留缺失数据、查询失败及缓存值提示。额度正文优先使用面板高度，`Content 起始行-结束行/总行数` 显示当前位置，Page Up/Down 滚动正文，方向键选择操作。`usage` 配置可关闭自动刷新、启动刷新、任务后刷新，也可调整间隔和超时。

额度和 ACP 工作前，扩展使用子进程的命令、环境和代理检查官方 CLI 文档化的 `login --status` 能力。凭据明确缺失或失效时，自动额度刷新暂停并给出恢复方式；令牌校验的网络失败保留网络诊断并按正常退避处理。请在终端执行 `agy login` 后选择 **Refresh Now**。没有可验证的仅状态检查的旧版或自定义启动器仍可用于显式查询，自动工作保持暂停。**Diagnostics → Recent CLI Calls & Sources** 可查看最近的调用。

**Display & Preferences** 可调整状态字段、位置、额度倒计时、任务行位置及数量、空闲时保留最近任务、紧凑审批计数和输出折叠。继续使用 Pi 默认页脚。完整权限、会话和结果信息可在面板或工具结果中查看。

## 运行依赖

运行依赖为 ACP SDK、cross-spawn 和 zod。Pi 宿主模块声明在 peer 依赖中，运行时由 Pi 提供。扩展通过 Pi 直接加载 TypeScript。

版本历史见 [CHANGELOG.md](CHANGELOG.md)。问题反馈与功能建议请提交至 [GitHub Issues](https://github.com/ke4989/agy-acp-pi/issues)。

## 协议与服务使用

MIT，Copyright (c) 2026 ke4989。上游复用归属和原始版权声明保留在 [LICENSE](LICENSE)、[NOTICE.md](NOTICE.md)，各依赖继续适用其自身协议。

本项目为独立扩展，调用用户本机官方未修改的 `agy acp`，以及官方认证、版本和额度命令。认证和凭据由官方 CLI 管理。用户需遵守 Google 适用条款、账户授权和用量限制。服务访问和兼容性取决于官方 CLI 与 Google 服务。
