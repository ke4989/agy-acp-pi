import { VERSION, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createConnection } from "node:net";
import { PanelMenu, type MenuItem } from "./panel-menu.ts";
import { available, selector, values, type Configuration } from "./session-config.ts";
import { MAX_REVIEWER_TIMEOUT_MS, permissionLabel, permissionModes, type ReviewerSettings } from "./permission-types.ts";
import { permissionHistory, permissionHistoryLines } from "./permission-diagnostics.ts";
import { reviewerTimeout, reviewerTokens } from "./reviewer.ts";
import { DEFAULT_TASK_TIMEOUT_MS, inheritedPort, port, proxyAddress, proxyLabel, taskTimeoutLabel, taskTimeoutMinutes, type Settings, type UiPreferences } from "./settings.ts";
import { AgyExecutor, type DelegateParams } from "./executor.ts";
import { type UsageService } from "./usage.ts";
import { PACKAGE_VERSION } from "./version.ts";
import { runCli } from "./cli.ts";
import { quotaLines } from "./quota-view.ts";
import { normalizedText } from "./tool-renderer.ts";

const action = (id: string, label: string, description?: string, disabled = false): MenuItem => ({ id, label, description, disabled });
const permissionDescriptions = { default: "Use AGY rules; show actual permission choices when asked.", sandbox: "Request the official OS sandbox; AGY checks actual platform capability and reports unsupported environments.", skip: "Explicitly skip AGY permission prompts using its official flag.", agent: "Subagent review escalates through pi-subagents and Main before manual approval.", preauth: "Generate a task-only ACP client whitelist; uncovered requests follow fallback." };
export function testProxy(proxyPort: number | undefined, timeout = 2000): Promise<string> {
  if (proxyPort === undefined) return Promise.reject(new Error("No explicit loopback proxy port. Use Test AGY Access for environment or remote proxies."));
  return new Promise((resolve, reject) => { const socket = createConnection({ host: "127.0.0.1", port: proxyPort }); socket.setTimeout(timeout); socket.once("connect", () => { socket.destroy(); resolve("Local proxy port accepts TCP connections. Use 'Test AGY Access' to check AGY reachability."); }); socket.once("timeout", () => { socket.destroy(); reject(new Error("Proxy connection timed out")); }); socket.once("error", error => { socket.destroy(); reject(error); }); });
}
export class ControlPanel {
  #active = false;
  #stopped = false;
  #close?: () => void;
  #abort = new AbortController();
  readonly #selection = new Map<string, string>();
  constructor(readonly executor: AgyExecutor, readonly usage: UsageService, readonly submit: (params: DelegateParams, ctx: ExtensionContext) => void) {}
  close(): void { this.#stopped = true; this.#abort.abort(); this.#close?.(); }
  async menu(ctx: ExtensionContext, title: string, summary: () => string[], items: () => MenuItem[], currentId?: string, body?: (width: number, theme: Theme) => string[]): Promise<string | undefined> {
    if (this.#stopped) return undefined;
    if (ctx.mode !== "tui") return ctx.ui.select(title + "\n" + [...summary(), ...(body?.(Math.max(20, (process.stdout.columns ?? 100) - 6), ctx.ui.theme) ?? []).map(line => normalizedText(line))].join("\n"), items().filter(item => !item.disabled).map(item => item.id), { signal: this.#abort.signal });
    const result = await ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
      this.#close = () => done(undefined);
      const component = new PanelMenu(title, summary, items, theme, keys, () => tui.terminal.rows, () => tui.requestRender(), done, currentId ?? this.#selection.get(title), body ? width => body(width, theme) : undefined);
      const timer = setInterval(() => tui.requestRender(), 1000); timer.unref();
      return { render: width => component.render(width), handleInput: data => component.handleInput(data), invalidate: () => component.invalidate(), dispose: () => { clearInterval(timer); this.#close = undefined; } };
    }, { overlay: true, overlayOptions: { anchor: "center", width: "88%", maxHeight: "90%", margin: 0 } });
    if (result) this.#selection.set(title, result);
    return result;
  }
  async choose(ctx: ExtensionContext, title: string, items: MenuItem[], currentId?: string): Promise<string | undefined> {
    const choices = items.map(item => ({ ...item, current: item.id === currentId }));
    if (ctx.mode !== "tui") {
      choices.sort((a, b) => Number(b.current) - Number(a.current));
      const labels = choices.map(item => (item.current ? "✓ " : "") + item.label + (item.description ? " — " + item.description : ""));
      const selected = await ctx.ui.select(title, labels, { signal: this.#abort.signal });
      return selected === undefined ? undefined : choices[labels.indexOf(selected)]?.id;
    }
    const selected = await this.menu(ctx, title, () => ["Enter selects · ✓ Current value."], () => [...choices, action("back", "Back")], currentId);
    return selected === "back" ? undefined : selected;
  }
  async info(ctx: ExtensionContext, title: string, lines: string[]): Promise<void> {
    await this.menu(ctx, title, () => [], () => [...lines.flatMap(text => wrapTextWithAnsi(normalizedText(text), Math.max(16, Math.floor((process.stdout.columns ?? 100) * 0.88) - 6))).map((label, index) => action("line:" + index, label)), action("back", "Back")]);
  }
  async save(ctx: ExtensionContext, settings: Settings): Promise<void> {
    this.executor.save(settings, ctx); this.usage.schedule();
    ctx.ui.notify(this.executor.busy ? "Saved. Task settings apply to the next task; display preferences update now." : "Saved.", "info");
  }
  async open(ctx: ExtensionContext, page?: string): Promise<void> {
    if (!ctx.hasUI) throw new Error("The AGY control panel requires TUI or RPC UI; use /agy status or /agy help here.");
    if (this.#active) { ctx.ui.notify("AGY control panel is already open", "info"); return; }
    this.#active = true; this.#stopped = false; this.#abort = new AbortController();
    try {
      if (page === "usage") { await this.usagePage(ctx); return; }
      if (page === "model") { await this.modelPage(ctx); return; }
      if (page === "timeout") { await this.taskSettingsPage(ctx); return; }
      if (page === "permission") { await this.permissionPage(ctx); return; }
      if (page === "reviewer") { await this.reviewerPage(ctx); return; }
      while (!this.#stopped) {
        const selected = await this.menu(ctx, "Antigravity Control Panel", () => {
          const e = this.executor, s = e.status;
          return [`Status: ${s.state} · short-lived ACP child per operation`, `Default: ${e.settings.model ?? "AGY server default"} · ${e.settings.effort ?? "server effort"}`, `Task time limit: ${taskTimeoutLabel(e.settings.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS)} · execution limit`, `Actual last confirmed: ${e.lastConfiguration ? e.lastConfiguration.appliedModel + " " + e.lastConfiguration.appliedEffort : "not queried"}`, `Proxy: ${proxyLabel(e.childConfig())} · ${permissionLabel(e.settings.permission?.mode ?? "default", e.settings.permission?.preauthorize?.fallback)}`, `Quota: ${this.usage.snapshot.loading ? "refreshing" : this.usage.snapshot.data ? "available" + (this.usage.snapshot.stale ? " (cached)" : "") : "unknown"}`];
        }, () => [action("model", "Model & Thinking"), action("timeout", "Task Settings"), action("proxy", "Proxy Settings"), action("permission", "Permission Settings"), action("usage", "Usage & Quotas"), action("session", "Session Management"), action("display", "Display & Preferences"), action("diagnostics", "Diagnostics"), action("run", "Run a Task"), action("close", "Close")]);
        if (!selected || selected === "close") break;
        try { if (selected === "model") await this.modelPage(ctx); else if (selected === "timeout") await this.taskSettingsPage(ctx); else if (selected === "proxy") await this.proxyPage(ctx); else if (selected === "permission") await this.permissionPage(ctx); else if (selected === "usage") await this.usagePage(ctx); else if (selected === "session") await this.sessionPage(ctx); else if (selected === "display") await this.displayPage(ctx); else if (selected === "diagnostics") await this.diagnosticsPage(ctx); else if (selected === "run") { const task = await this.runPage(ctx); if (task) { this.submit(task, ctx); break; } } }
        catch (error) { if (!this.#stopped) ctx.ui.notify(error instanceof Error ? error.message : String(error), "error"); }
      }
    } finally { this.#active = false; }
  }
  async inspect(ctx: ExtensionContext, model?: string, effort?: string): Promise<Configuration> {
    if (this.executor.busy) throw new Error("AGY task is active. Model queries can run after it finishes or is cancelled.");
    const result = await this.executor.execute({ task: "", model, effort }, ctx, this.#abort.signal, undefined, { inspectOnly: true, serverDefaults: true });
    if (result.isError || result.details.cancelled || !result.details.configuration) throw new Error(result.content[0]?.text ?? "AGY model query failed");
    return result.details.configuration;
  }
  async modelPage(ctx: ExtensionContext): Promise<void> {
    while (!this.#stopped) {
      const selected = await this.menu(ctx, "Model & Thinking", () => [`Default: ${this.executor.settings.model ?? "AGY default"} · ${this.executor.settings.effort ?? "AGY default"}`, `Last actual: ${this.executor.lastConfiguration?.appliedModel ?? "unknown"} ${this.executor.lastConfiguration?.appliedEffort ?? ""}`], () => [action("choose", "Choose Model & Thinking", "Query real ACP options; each confirmed selection saves immediately.", this.executor.busy), action("refresh", "Refresh Available Models", undefined, this.executor.busy), action("default", "Restore AGY Server Defaults"), action("back", "Back")]);
      if (!selected || selected === "back") return;
      if (selected === "default") { const { model: _model, effort: _effort, ...rest } = this.executor.settings; await this.save(ctx, rest); this.executor.reset(); continue; }
      ctx.ui.notify("Querying AGY model configuration…", "info"); const initial = await this.inspect(ctx);
      if (selected === "refresh") { await this.info(ctx, "Available AGY Models", [...(selector(initial.options, "model") ? values(selector(initial.options, "model")!).map(item => `${item.name} [${item.value}]`) : ["No model selector"]), "Current model effort options: " + available(initial.options, "effort")]); continue; }
      const option = selector(initial.options, "model"); if (!option) throw new Error("AGY did not expose a model selector");
      const models = values(option);
      const chosen = await this.choose(ctx, "AGY model", models.map(item => action(item.value, item.name, item.value)), this.executor.settings.model ?? initial.modelId); if (!chosen) continue;
      const model = models.find(item => item.value === chosen)!;
      const updated = await this.inspect(ctx, model.value, model.value === this.executor.settings.model ? this.executor.settings.effort : undefined);
      await this.save(ctx, { ...this.executor.settings, model: updated.modelId, effort: updated.effortId }); this.executor.reset();
      const thought = selector(updated.options, "effort");
      if (thought) {
        const effort = await this.choose(ctx, "Thinking for " + model.name, values(thought).map(item => action(item.value, item.name)), updated.effortId);
        if (effort) { const checked = await this.inspect(ctx, model.value, effort); await this.save(ctx, { ...this.executor.settings, model: checked.modelId, effort: checked.effortId }); this.executor.reset(); }
      }
    }
  }
  async taskSettingsPage(ctx: ExtensionContext): Promise<void> {
    while (!this.#stopped) {
      const e = this.executor;
      const selected = await this.menu(ctx, "Task Settings", () => [`Default execution limit: ${taskTimeoutLabel(e.settings.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS)}`, ...(e.status.timeoutMs === undefined ? [] : [`Active / last task limit: ${taskTimeoutLabel(e.status.timeoutMs)}`]), "Default: Unlimited. Custom limits count connection, model review, thinking and tools; manual human approval and queue waits are excluded.", "Changes affect future tasks. CLI, ACP setup and reviewer deadlines stay independent."], () => [action("unlimited", "Unlimited"), action("limit", "Custom Minutes"), action("default", "Restore Default (Unlimited)"), action("back", "Back")]);
      if (!selected || selected === "back") return;
      const { timeoutMs: _timeout, ...settings } = e.settings;
      if (selected === "default") { await this.save(ctx, settings); continue; }
      if (selected === "unlimited") { await this.save(ctx, { ...settings, timeoutMs: 0 }); continue; }
      const value = await ctx.ui.input("Execution minutes (0 = unlimited; blank = unlimited default)", e.settings.timeoutMs === undefined ? "" : String(e.settings.timeoutMs / 60000), { signal: this.#abort.signal });
      if (value === undefined) continue;
      await this.save(ctx, { ...settings, ...(value.trim() ? { timeoutMs: taskTimeoutMinutes(value) } : {}) });
    }
  }
  async proxyPage(ctx: ExtensionContext): Promise<void> {
    while (!this.#stopped) {
      const e = this.executor; const selected = await this.menu(ctx, "Proxy Settings", () => [`Effective: ${proxyLabel(e.childConfig())}`, `PI_ACP_ENV inheritance: ${e.settings.inheritPiAcpEnv ?? (process.env.AGY_ACP_INHERIT_PI_ACP_ENV === "1") ? "enabled" : "disabled"}`, "Default: inherit the parent process environment.", "Changes affect future AGY children only."], () => [action("default", "Set Persistent Local Port"), action("url", "Set Persistent Proxy URL"), action("session", "Set Pi Session Port or URL"), action("clear", "Clear Pi Session Override"), action("inherit", "Clear Proxy / Inherit Environment"), action("env", "Toggle PI_ACP_ENV Inheritance"), action("test", "Test Local Proxy TCP Connection"), action("agy", "Test AGY Access (No Inference)", undefined, e.busy), action("back", "Back")]);
      if (!selected || selected === "back") return;
      if (["default", "url", "session"].includes(selected)) {
        const text = await ctx.ui.input("AGY proxy: local port or full URL", "", { signal: this.#abort.signal }); if (text === undefined) continue;
        const selection = /^\d+$/.test(text.trim()) ? { proxyPort: port(Number(text)) } : { proxy: proxyAddress(text.trim()) };
        if (selected === "session") { e.sessionOverrides = selection; e.paint(); }
        else { const { proxyPort: _port, proxy: _proxy, ...settings } = e.settings; await this.save(ctx, { ...settings, ...selection }); }
      }
      else if (selected === "clear") { e.sessionOverrides = {}; e.paint(); }
      else if (selected === "inherit") { const { proxyPort: _port, proxy: _proxy, ...settings } = e.settings; e.sessionOverrides = {}; await this.save(ctx, { ...settings, inheritPiAcpEnv: false }); }
      else if (selected === "env") await this.save(ctx, { ...e.settings, inheritPiAcpEnv: !(e.settings.inheritPiAcpEnv ?? (process.env.AGY_ACP_INHERIT_PI_ACP_ENV === "1")) });
      else if (selected === "test") { ctx.ui.notify("Testing proxy TCP connection…", "info"); const config = e.childConfig(); ctx.ui.notify(await testProxy(inheritedPort(config)), "info"); }
      else if (selected === "agy") { await this.inspect(ctx); ctx.ui.notify("AGY initialize and session/new succeeded. Use 'Simple Model Inference Test' to verify inference.", "info"); }
    }
  }
  async permissionPage(ctx: ExtensionContext): Promise<void> {
    while (!this.#stopped) {
      const permission = this.executor.settings.permission ?? {};
      const selected = await this.menu(ctx, "Permission Settings", () => [`Mode: ${permissionLabel(permission.mode ?? "default", permission.preauthorize?.fallback)}`, `Reviewer: ${permission.reviewer?.type ?? "main"} · independent inference, no tools`, "Preauthorize: ACP client task whitelist, current task only.", permission.reviewer?.type === "subagent" ? "Fallback: Subagent → pi-subagents → Main → manual." : "Fallback: Main → manual.", "No UI: unresolved requests are cancelled.", this.executor.reviewProfileStatus(), this.executor.lastReviewCheck ?? "Review compatibility has not been checked."], () => [action("check-review", "Check ACP Review Compatibility", undefined, this.executor.busy), action("setup-review", "Set Up Isolated Strict Review", "Creates a separate Strict profile; normal AGY settings and authentication are preserved.", this.executor.busy), action("select-review", "Select Existing Review Profile", undefined, this.executor.busy), action("inherit-review", "Restore Inherited CLI Profile", "Keeps isolated profile files and history.", this.executor.busy), action("mode", "Permission Mode"), action("reviewer", "Approval Agent"), action("fallback", "Outside Whitelist: " + (permission.preauthorize?.fallback ?? "manual")), action("whitelist", "View Current / Recent Task Whitelist"), action("history", "View Permission Audit History"), action("audit", "Persist Audit: " + (permission.audit?.enabled !== false ? "On" : "Off")), action("back", "Back")]);
      if (!selected || selected === "back") return;
      if (selected === "check-review") await this.info(ctx, "ACP Review Compatibility", [await this.executor.checkReviewProfile(ctx, undefined, this.#abort.signal)]);
      else if (selected === "setup-review") await this.info(ctx, "Isolated Strict Review", [await this.executor.configureReviewProfile(ctx, "setup", undefined, this.#abort.signal)]);
      else if (selected === "select-review") { const path = await ctx.ui.input("Absolute Gemini directory for ACP review", "", { signal: this.#abort.signal }); if (path !== undefined) await this.info(ctx, "Review Profile", [await this.executor.configureReviewProfile(ctx, "select", path, this.#abort.signal)]); }
      else if (selected === "inherit-review") await this.info(ctx, "Review Profile", [await this.executor.configureReviewProfile(ctx, "inherit")]);
      else if (selected === "mode") { const mode = await this.choose(ctx, "AGY permission mode", permissionModes.map(mode => action(mode, permissionLabel(mode), permissionDescriptions[mode])), permission.mode ?? "default"); if (mode) await this.save(ctx, { ...this.executor.settings, permission: { ...permission, mode: mode as typeof permissionModes[number] } }); }
      else if (selected === "reviewer") await this.reviewerPage(ctx);
      else if (selected === "fallback") { const fallback = await this.choose(ctx, "Outside task whitelist", [action("manual", "Manual approval"), action("agent", "Agent approval")], permission.preauthorize?.fallback ?? "manual"); if (fallback) await this.save(ctx, { ...this.executor.settings, permission: { ...permission, preauthorize: { scope: "task", fallback: fallback as "manual" | "agent" } } }); }
      else if (selected === "audit") await this.save(ctx, { ...this.executor.settings, permission: { ...permission, audit: { enabled: permission.audit?.enabled === false } } });
      else if (selected === "whitelist") await this.info(ctx, "ACP Client Task Whitelist", ["Scope: this task only. The next task plans a new whitelist.", ...(this.executor.permissions?.planError ? ["Plan: " + this.executor.permissions.planError] : []), ...(this.executor.permissions?.planIssues ?? []), ...(this.executor.permissions?.plannedRules.map(rule => JSON.stringify(rule)) ?? ["No task plan"])]);
      else if (selected === "history") await this.info(ctx, "Permission Audit", permissionHistoryLines(permissionHistory(ctx.sessionManager.getBranch(), this.executor.permissions?.history)));
    }
  }
  async reviewerPage(ctx: ExtensionContext): Promise<void> {
    while (!this.#stopped) {
      const reviewer: ReviewerSettings = this.executor.settings.permission?.reviewer ?? { type: "main", thinkingLevel: "low" };
      const selected = await this.menu(ctx, "Approval Agent", () => [`Type: ${reviewer.type} · ${reviewer.type === "main" ? "current Pi model" : `${reviewer.provider ?? "current provider"}/${reviewer.model ?? "current model"}`}`, `Thinking: ${reviewer.thinkingLevel ?? "low"} · timeout ${reviewerTimeout(reviewer)}ms${reviewer.timeoutMs === undefined ? " (default)" : ""}`, `Direct output request: ${reviewerTokens(reviewer)} tokens · ${reviewer.retries ?? 1} recovery retry`, "Changes save immediately. Each stage has a total deadline; all contexts have no tools. Pi applies model/provider output limits; managed output uses the host budget.", ...(reviewer.type === "subagent" && !(reviewer.provider && reviewer.model) ? ["Select Provider & Model to activate Subagent review; until then Main review is used."] : []), reviewer.type === "subagent" ? "Fallback: Subagent → pi-subagents → Main → manual." : "Fallback: Main → manual.", "No UI: unresolved requests are cancelled."], () => [action("type", "Reviewer Type"), action("provider", "Provider & Model"), action("thinking", "Thinking Level"), action("timeout", "Stage Timeout (ms; default 200 seconds)"), action("tokens", "Direct Output Token Limit"), action("retries", "Direct Recovery Retries"), action("back", "Back")]);
      if (!selected || selected === "back") return;
      let updated: ReviewerSettings = { ...reviewer };
      if (selected === "type") { const type = await this.choose(ctx, "Reviewer type", [action("main", "Main · current Pi model"), action("subagent", "Subagent · separate model")], reviewer.type); if (!type) continue; updated.type = type as "main" | "subagent"; }
      else if (selected === "provider") {
        const models = ctx.modelRegistry.getAvailable();
        const providers = [...new Set(models.map(item => item.provider))];
        const provider = await this.choose(ctx, "Reviewer provider", providers.map(value => action(value, value)), reviewer.type === "main" ? ctx.model?.provider : reviewer.provider ?? ctx.model?.provider); if (!provider) continue;
        const choices = models.filter(item => item.provider === provider);
        const model = await this.choose(ctx, "Reviewer model", choices.map(item => action(item.id, item.id, item.name)), reviewer.type === "subagent" && reviewer.provider === provider ? reviewer.model : ctx.model?.provider === provider ? ctx.model.id : undefined); if (!model) continue;
        updated = { ...reviewer, type: "subagent", provider, model };
      }
      else if (selected === "thinking") { const level = await this.choose(ctx, "Reviewer thinking", ["off", "minimal", "low", "medium", "high", "xhigh"].map(value => action(value, value)), reviewer.thinkingLevel ?? "low"); if (!level) continue; updated.thinkingLevel = level as ReviewerSettings["thinkingLevel"]; }
      else if (selected === "timeout") { const value = await ctx.ui.input(`Approval timeout: 1000–${MAX_REVIEWER_TIMEOUT_MS}ms; blank = 200 seconds`, reviewer.timeoutMs === undefined ? "" : String(reviewer.timeoutMs), { signal: this.#abort.signal }); if (value === undefined) continue; if (!value.trim()) delete updated.timeoutMs; else { const timeout = Number(value); if (!Number.isInteger(timeout) || timeout < 1000 || timeout > MAX_REVIEWER_TIMEOUT_MS) throw new Error("Invalid reviewer timeout"); updated.timeoutMs = timeout; } }
      else if (selected === "tokens") { const value = await ctx.ui.input("Direct output tokens: 256–32768; blank = 32768 (model limits apply)", reviewer.maxTokens === undefined ? "" : String(reviewer.maxTokens), { signal: this.#abort.signal }); if (value === undefined) continue; if (!value.trim()) delete updated.maxTokens; else { const tokens = Number(value); if (!Number.isInteger(tokens) || tokens < 256 || tokens > 32768) throw new Error("Invalid reviewer token limit"); updated.maxTokens = tokens; } }
      else if (selected === "retries") { const value = await this.choose(ctx, "Direct recovery retries (shared deadline)", [action("0", "No retry"), action("1", "One transient/format retry")], String(reviewer.retries ?? 1)); if (value === undefined) continue; updated.retries = Number(value); }
      await this.save(ctx, { ...this.executor.settings, permission: { ...this.executor.settings.permission, reviewer: updated } });
    }
  }
  async usagePage(ctx: ExtensionContext): Promise<void> {
    if (!this.usage.snapshot.data && !this.usage.snapshot.loading && !this.usage.snapshot.backgroundPaused) void this.usage.refresh();
    while (!this.#stopped) {
      const selected = await this.menu(ctx, "Usage & Quotas", () => [], () => [action("refresh", this.usage.snapshot.loading ? "Refreshing…" : "Refresh Now"), action("details", "All Model Membership"), action("auto", "Auto Refresh: " + (this.executor.settings.usage?.autoRefresh !== false ? "On" : "Off")), action("interval", `Refresh Interval: ${this.executor.settings.usage?.intervalSeconds ?? 300}s`), action("startup", "Query on Startup: " + (this.executor.settings.usage?.onStartup !== false ? "On" : "Off")), action("after", "Refresh after Task: " + (this.executor.settings.usage?.afterTask !== false ? "On" : "Off")), action("status", "Quota in Status: " + (this.executor.settings.ui?.quota ? "On" : "Off")), action("back", "Back")], undefined, (width, theme) => quotaLines(this.usage.snapshot, width, theme));
      if (!selected || selected === "back") return;
      const e = this.executor;
      if (selected === "refresh") void this.usage.refresh();
      else if (selected === "details") await this.menu(ctx, "Official AGY Quotas", () => [], () => [action("back", "Back")], undefined, (width, theme) => quotaLines(this.usage.snapshot, width, theme, true));
      else if (selected === "status") await this.save(ctx, { ...e.settings, ui: { ...e.settings.ui, quota: !e.settings.ui?.quota } });
      else if (selected === "interval") { const value = await ctx.ui.input("Quota refresh seconds (>=30)", String(e.settings.usage?.intervalSeconds ?? 300), { signal: this.#abort.signal }); if (value !== undefined) { const seconds = Number(value); if (!Number.isInteger(seconds) || seconds < 30) throw new Error("Refresh interval must be >=30 seconds"); await this.save(ctx, { ...e.settings, usage: { ...e.settings.usage, intervalSeconds: seconds } }); } }
      else { const key = { auto: "autoRefresh", startup: "onStartup", after: "afterTask" }[selected] as "autoRefresh" | "onStartup" | "afterTask"; if (key) await this.save(ctx, { ...e.settings, usage: { ...e.settings.usage, [key]: e.settings.usage?.[key] === false } }); }
    }
  }
  async sessionPage(ctx: ExtensionContext): Promise<void> {
    while (!this.#stopped) {
      const e = this.executor; const selected = await this.menu(ctx, "Session Management", () => [`State: ${e.status.state} · child is closed between operations`, `Bound ACP ID: ${e.session?.sessionId ?? "none"}`, `Actual: ${e.lastConfiguration?.appliedModel ?? "unknown"} ${e.lastConfiguration?.appliedEffort ?? ""}`, `Last task: ${e.status.task.slice(0, 90) || "none"}`], () => [action("new", "Create New AGY Session", "Does not delete AGY history.", e.busy), action("resume", "Resume Bound Branch Session", "Explicit resume; no silent replacement if it fails.", e.busy || !e.session), action("cancel", "Cancel Active & Queued Work"), action("reset", "Disconnect / Reset Branch Binding", "Future tasks get a new context; remote history is retained."), action("last", "View Recent Task Status"), action("back", "Back")]);
      if (!selected || selected === "back") return;
      if (selected === "cancel") e.cancel();
      else if (selected === "last") await this.info(ctx, "Last AGY Task", JSON.stringify(e.status, null, 2).split("\n"));
      else if (selected === "reset") { if (await ctx.ui.confirm("Reset AGY collaboration", "Cancel active work and forget this branch binding? AGY history is retained.", { signal: this.#abort.signal })) { e.cancel(); e.reset(); } }
      else { if (selected === "new" && !await ctx.ui.confirm("New AGY session", "Start a fresh context? The previous conversation remains in AGY history.", { signal: this.#abort.signal })) continue; const result = await e.execute({ task: "", newSession: selected === "new" }, ctx, this.#abort.signal, undefined, { inspectOnly: true, bind: true }); ctx.ui.notify(result.content[0]?.text ?? "", result.isError ? "error" : "info"); }
    }
  }
  async displayPage(ctx: ExtensionContext): Promise<void> {
    const fields: [keyof UiPreferences, string, boolean][] = [["status", "Running State", true], ["model", "Model & Thinking", true], ["proxy", "Proxy Port", true], ["permission", "Permission Mode", true], ["quota", "Current Model Quota", false], ["resetCountdown", "Quota Reset Countdown", false], ["elapsed", "Task Elapsed Time", true], ["approvalCounts", "Compact Approval Counts", false], ["widget", "Current Task Details", true], ["taskKeepRecent", "Keep Recent Tasks When Idle", false], ["collapseOutput", "Collapse Long Output", true]];
    while (!this.#stopped) {
      const ui = this.executor.settings.ui ?? {};
      const selected = await this.menu(ctx, "Display & Preferences", () => ["Changes save immediately.", "Task rows: running → queued → recent; hidden when idle unless Keep Recent is on."], () => [...fields.map(([key, label, defaultValue]) => action(key, `${label}: ${(ui[key] ?? defaultValue) ? "On" : "Off"}`)), action("statusPlacement", "Status Position: " + (ui.statusPlacement ?? "footer")), action("placement", "Task Details Position: " + (ui.taskPlacement ?? "belowEditor")), action("rows", "Maximum Task Rows: " + (ui.taskMaxRows ?? 3)), action("reset", "Restore Display Defaults"), action("back", "Back")]);
      if (!selected || selected === "back") return;
      if (selected === "statusPlacement") { const placement = await this.choose(ctx, "Status position", [action("footer", "Bottom · native Pi footer"), action("aboveEditor", "Above the input editor's top border")], ui.statusPlacement ?? "footer"); if (placement) await this.save(ctx, { ...this.executor.settings, ui: { ...ui, statusPlacement: placement as "footer" | "aboveEditor" } }); continue; }
      if (selected === "placement") { const placement = await this.choose(ctx, "Task details position", [action("aboveEditor", "Above the input editor"), action("belowEditor", "Below the editor · lowest native widget anchor")], ui.taskPlacement ?? "belowEditor"); if (placement) await this.save(ctx, { ...this.executor.settings, ui: { ...ui, taskPlacement: placement as "aboveEditor" | "belowEditor" } }); continue; }
      if (selected === "rows") { const value = await ctx.ui.input("Maximum task rows (1–20)", String(ui.taskMaxRows ?? 3), { signal: this.#abort.signal }); if (value !== undefined) { const rows = Number(value); if (!Number.isInteger(rows) || rows < 1 || rows > 20) throw new Error("Task rows must be an integer from 1 to 20"); await this.save(ctx, { ...this.executor.settings, ui: { ...ui, taskMaxRows: rows } }); } continue; }
      if (selected === "reset") { await this.save(ctx, { ...this.executor.settings, ui: {} }); continue; }
      const field = fields.find(([key]) => key === selected);
      if (field) await this.save(ctx, { ...this.executor.settings, ui: { ...ui, [field[0]]: !(ui[field[0]] ?? field[2]) } });
    }
  }
  async diagnosticsPage(ctx: ExtensionContext): Promise<void> {
    const require = createRequire(import.meta.url); const sdkPath = require.resolve("@agentclientprotocol/sdk"); const sdk = JSON.parse(readFileSync(join(dirname(sdkPath), "../package.json"), "utf8")) as { version: string };
    while (!this.#stopped) {
      const selected = await this.menu(ctx, "Diagnostics", () => [`Pi ${VERSION} · ACP SDK ${sdk.version} · agy-acp ${PACKAGE_VERSION}`, `AGY ${this.usage.version ?? "not yet queried"} · ${this.executor.childConfig().command}`, `State: ${this.executor.status.state} · last error: ${this.executor.status.error?.split("\n")[0] ?? "none"}`, `Quota error: ${this.usage.snapshot.error?.split("\n")[0] ?? "none"}`, `Background quota: ${this.usage.snapshot.backgroundPaused ? "paused · " + this.usage.snapshot.pauseReason : "interval refresh " + (this.executor.settings.usage?.autoRefresh === false ? "off" : "on")}`, "Authentication: login --status is checked before official usage/ACP work; sign in explicitly in a terminal."], () => [action("paths", "Configuration & Audit Locations"), action("version", "Refresh AGY Version"), action("calls", "Recent CLI Calls & Sources"), action("proxy", "Test Proxy"), action("connect", "Test ACP Session (No Inference)", undefined, this.executor.busy), action("infer", "Simple Model Inference Test (Uses Quota)", undefined, this.executor.busy), action("back", "Back")]);
      if (!selected || selected === "back") return;
      if (selected === "paths") await this.info(ctx, "AGY Paths", ["Config: " + this.executor.settingsPath, "Audit: Pi session custom entries agy-acp/permission", "Session log: " + (ctx.sessionManager.getSessionFile() ?? "ephemeral"), "AGY executable: " + this.executor.childConfig().command]);
      else if (selected === "calls") await this.info(ctx, "Recent AGY Calls", ["Audit: Pi session custom entries agy-acp/cli", ...JSON.stringify(this.executor.access?.calls ?? [], null, 2).split("\n")]);
      else if (selected === "version") { const config = this.executor.childConfig(); this.usage.version = (await (this.executor.access ? this.executor.access.run(config, ["--version"], "diagnostics:version", this.#abort.signal) : runCli(config, ["--version"], this.#abort.signal))).stdout.trim(); }
      else if (selected === "proxy") ctx.ui.notify(await testProxy(inheritedPort(this.executor.childConfig())), "info");
      else if (selected === "connect") { await this.inspect(ctx); ctx.ui.notify("ACP initialize + session/new + close succeeded", "info"); }
      else if (selected === "infer" && await ctx.ui.confirm("Use model quota", "Ask AGY to return AGY_ACP_OK without tools or file changes?", { signal: this.#abort.signal })) { this.submit({ task: "Return exactly AGY_ACP_OK. Do not use tools or change any files.", newSession: true }, ctx); return; }
    }
  }
  async runPage(ctx: ExtensionContext): Promise<DelegateParams | undefined> {
    const task = await ctx.ui.editor("Task for AGY", ""); if (!task?.trim()) return undefined;
    const params: DelegateParams = { task };
    while (!this.#stopped) {
      const selected = await this.menu(ctx, "Run a Task", () => [task.replace(/\n/g, " ").slice(0, 140), `Execution limit: ${taskTimeoutLabel(params.timeoutMs ?? this.executor.settings.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS)} · manual human approval excluded`, "Overrides below apply to this task only; 0 = unlimited, blank inherits the default."], () => [action("model", "Model: " + (params.model ?? "use default")), action("effort", "Thinking: " + (params.effort ?? "use default")), action("proxy", "Proxy: " + (params.proxyPort ?? (params.proxy ? "custom URL" : "use default/session"))), action("permission", "Permission: " + (params.permissionMode ?? "use default")), action("timeout", "Execution Limit: " + (params.timeoutMs === undefined ? "use default" : taskTimeoutLabel(params.timeoutMs))), action("new", "New Session: " + (params.newSession ? "Yes" : "No")), action("run", "Submit Task"), action("cancel", "Cancel")]);
      if (!selected || selected === "cancel") return undefined;
      if (selected === "run") return params;
      if (selected === "new") params.newSession = !params.newSession;
      else if (selected === "timeout") { const value = await ctx.ui.input("Execution minutes (0 = unlimited; blank = inherit default)", params.timeoutMs === undefined ? "" : String(params.timeoutMs / 60000), { signal: this.#abort.signal }); if (value === undefined) continue; if (value.trim()) params.timeoutMs = taskTimeoutMinutes(value); else delete params.timeoutMs; }
      else if (selected === "permission") { const mode = await this.choose(ctx, "Task permission override", [action("inherit", "Use default"), ...permissionModes.map(mode => action(mode, permissionLabel(mode), permissionDescriptions[mode]))], params.permissionMode ?? "inherit"); if (mode === "inherit") delete params.permissionMode; else if (mode) params.permissionMode = mode; }
      else if (selected === "proxy") { const value = await ctx.ui.input("Task proxy port or full URL (blank clears override)", "", { signal: this.#abort.signal }); if (value !== undefined) { delete params.proxyPort; delete params.proxy; if (value.trim()) { if (/^\d+$/.test(value.trim())) params.proxyPort = port(Number(value)); else params.proxy = proxyAddress(value.trim()); } } }
      else { const config = await this.inspect(ctx, params.model ?? this.executor.settings.model, params.effort ?? (params.model ? undefined : this.executor.settings.effort)); const option = selector(config.options, selected === "model" ? "model" : "effort"); if (!option) throw new Error("Server did not expose this selector"); const options = values(option); const chosen = await this.choose(ctx, selected, options.map(item => action(item.value, item.name, item.value)), selected === "model" ? params.model ?? this.executor.settings.model ?? config.modelId : params.effort ?? (params.model ? config.effortId : this.executor.settings.effort ?? config.effortId)); if (chosen) { params[selected as "model" | "effort"] = chosen; if (selected === "model") delete params.effort; } }
    }
    return undefined;
  }
}
