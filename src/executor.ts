import { resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { runAcpTask } from "./acp-runner.ts";
import { resolveAgentConfig } from "./config.ts";
import { RuntimeOwner, combineSignals } from "./runtime-owner.ts";
import { SerialQueue } from "./serial-queue.ts";
import { AGY_SESSION_ENTRY_TYPE, createSessionBinding, createSessionReset, resolveSessionBinding } from "./session-binding.ts";
import { executionKey, inheritedPort, proxyLabel, readSettings, saveSettings, withProxy, type Settings } from "./settings.ts";
import { explicitModeAllowed, permissionLaunch } from "./permission-config.ts";
import { permissionLabel, permissionMode, type PermissionFallback, type PermissionMode } from "./permission-types.ts";
import { PermissionManager } from "./permission-manager.ts";
import { createInference } from "./reviewer.ts";
import { AcpCancelledError, isCancellation } from "./errors.ts";
import { normalizedText } from "./tool-renderer.ts";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { redactText } from "./redact.ts";
import { splitRequest, type Configuration } from "./session-config.ts";
import { countdown, quotaGroup, type UsageService } from "./usage.ts";
import type { AcpSessionBinding } from "./session-binding.ts";
import { reportResult, type SessionDetails } from "./delegate-result.ts";
import { finishedTask, taskLines, visibleTasks, type TaskDetail } from "./task-details.ts";
import type { AcpDelegateDetails, PartialToolResult } from "./update-collector.ts";

export interface DelegateParams { task: string; model?: string; effort?: string; proxyPort?: number; proxy?: string; newSession?: boolean; permissionMode?: string; permissionFallback?: PermissionFallback; }
export type State = "Idle" | "Connecting" | "Configuring" | "Planning permissions" | "Running" | "Reviewing permission" | "Waiting for permission" | "Completed" | "Failed" | "Cancelled";
export interface TaskStatus { state: State; task: string; startedAt?: number; durationMs?: number; configuration?: Configuration; proxyPort?: number; mode: PermissionMode; fallback: PermissionFallback; error?: string; }
export interface DelegateResult { content: Array<{ type: "text"; text: string }>; details: AcpDelegateDetails; isError?: boolean; }
export class AgyExecutor {
  readonly owner = new RuntimeOwner();
  readonly queue = new SerialQueue();
  settings: Settings = {};
  status: TaskStatus = { state: "Idle", task: "", proxyPort: undefined, mode: "default", fallback: "manual" };
  permissions?: PermissionManager;
  usage?: UsageService;
  sessionOverrides: { proxyPort?: number; proxy?: string } = {};
  lastConfiguration?: Configuration;
  session?: AcpSessionBinding;
  onSettingsChanged?: () => void;
  humanAuthorization = "";
  tasks: TaskDetail[] = [];
  #nextTaskId = 1;
  clearTasks(): void { this.tasks = []; }
  #generation = 0;
  #ctx?: ExtensionContext;
  constructor(readonly pi: ExtensionAPI, readonly settingsPath: string) {}
  get busy(): boolean { return this.owner.activeCount > 0; }
  refresh(ctx: ExtensionContext): void {
    this.#ctx = ctx;
    this.settings = readSettings(this.settingsPath);
    this.status = { state: "Idle", task: "", proxyPort: inheritedPort(this.childConfig()), mode: this.settings.permission?.mode ?? "default", fallback: this.settings.permission?.preauthorize?.fallback ?? "manual" };
    try {
      const { mode, fallback } = this.status;
      const config = permissionLaunch(this.childConfig(), mode);
      const key = executionKey(config, { model: this.settings.model, effort: this.settings.effort }, { mode, fallback, deny: this.settings.permission?.deny ?? [] });
      this.session = resolveSessionBinding(ctx.sessionManager.getBranch(), { cwd: ctx.cwd, agentKey: key });
    } catch { this.session = undefined; }
    this.paint();
  }
  save(settings: Settings, ctx: ExtensionContext): void {
    saveSettings(this.settingsPath, settings);
    if (this.busy) { this.settings = readSettings(this.settingsPath); this.paint(); }
    else {
      const previous = this.status;
      const sameModel = this.settings.model === settings.model && this.settings.effort === settings.effort;
      const matchesConfirmed = previous.configuration?.modelId === settings.model && previous.configuration?.effortId === settings.effort;
      this.refresh(ctx);
      this.status = { ...previous, proxyPort: this.status.proxyPort, mode: this.status.mode, fallback: this.status.fallback, configuration: sameModel || matchesConfirmed ? previous.configuration : undefined };
      this.paint();
    }
    this.onSettingsChanged?.();
  }
  childConfig(proxyPort?: number, proxy?: string) {
    const base = resolveAgentConfig(process.env, this.settings);
    const selection = proxyPort !== undefined || proxy !== undefined ? { proxyPort, proxy } : Object.keys(this.sessionOverrides).length ? this.sessionOverrides : this.settings;
    return withProxy(base, selection.proxyPort, selection.proxy);
  }
  reset(): void { this.#generation++; this.session = undefined; this.pi.appendEntry(AGY_SESSION_ENTRY_TYPE, createSessionReset()); }
  cancel(): Promise<void> { return this.owner.cancel(); }
  async shutdown(): Promise<void> { await this.owner.shutdown(); if (this.#ctx?.hasUI) { this.#ctx.ui.setWidget("agy-acp/status-above", undefined); this.#ctx.ui.setWidget("agy-acp/task", undefined); this.#ctx.ui.setStatus("agy-acp/status", undefined); } }
  paint(): void {
    const ctx = this.#ctx; if (!ctx?.hasUI) return;
    const s = this.status, config = s.configuration;
    const fg = ctx.ui.theme.fg.bind(ctx.ui.theme);
    const text = (value: string) => normalizedText(value).replace(/\n/g, " ");
    const model = config ? config.appliedModel : this.settings.model ?? "AGY server";
    const effort = config ? config.appliedEffort : this.settings.effort;
    const elapsed = s.startedAt ? Math.floor((s.durationMs ?? Date.now() - s.startedAt) / 1000) + "s" : undefined;
    const ui = this.settings.ui;
    const group = quotaGroup(this.usage?.snapshot.data, config?.appliedModel ?? this.settings.model);
    const quota = ui?.quota ? group?.buckets.map(bucket => `${bucket.window}:${bucket.remainingFraction === undefined ? "?" : Math.round(bucket.remainingFraction * 100) + "%"}${ui.resetCountdown && bucket.resetAt ? "↻" + countdown(bucket.resetAt) : ""}`).join(" ") : undefined;
    const active = !["Idle", "Completed", "Failed", "Cancelled"].includes(s.state);
    const stateColor = s.state === "Failed" ? "error" : s.state === "Completed" ? "success" : s.state === "Waiting for permission" ? "warning" : active ? "accent" : "muted";
    const sections = [
      fg("accent", "AGY") + (ui?.status !== false ? " " + fg(stateColor, s.state) : ""),
      ui?.model !== false && (config ? "" : fg("dim", "default ")) + fg("text", text(model)) + (effort ? " " + fg("accent", text(effort)) : ""),
      ui?.proxy !== false && fg("dim", "proxy ") + fg("muted", proxyLabel(this.childConfig())),
      ui?.permission !== false && fg(s.mode === "skip" ? "warning" : "muted", permissionLabel(s.mode, s.fallback)),
      ui?.elapsed !== false && elapsed && fg("dim", (active ? "" : "last ") + elapsed),
      quota && fg(this.usage?.snapshot.stale ? "dim" : "muted", (this.usage?.snapshot.stale ? "cached " : "") + quota),
    ].filter(Boolean) as string[];
    const status = sections.join(fg("dim", "\u2002│\u2002"));
    if (ui?.statusPlacement === "aboveEditor") {
      ctx.ui.setStatus("agy-acp/status", undefined);
      ctx.ui.setWidget("agy-acp/status-above", () => ({ render: width => [truncateToWidth(status, width)], invalidate() {} }), { placement: "aboveEditor" });
    } else {
      ctx.ui.setWidget("agy-acp/status-above", undefined);
      ctx.ui.setStatus("agy-acp/status", truncateToWidth(status, Math.max(1, process.stdout.columns ?? 120)));
    }
    if (ui?.widget !== false && visibleTasks(this.tasks, ui ?? {}).length) {
      ctx.ui.setWidget("agy-acp/task", (tui, theme) => ({
        render: width => taskLines(this.tasks, this.settings.ui ?? {}, width, theme, Math.min(this.settings.ui?.taskMaxRows ?? 3, Math.max(1, tui.terminal.rows - 8))),
        invalidate() {},
      }), { placement: ui?.taskPlacement ?? "belowEditor" });
    } else ctx.ui.setWidget("agy-acp/task", undefined);
  }
  async execute(params: DelegateParams, ctx: ExtensionContext, piSignal?: AbortSignal, onUpdate?: (result: PartialToolResult) => void, control: { inspectOnly?: boolean; bind?: boolean; manualAuthorization?: string; serverDefaults?: boolean; userSelectedMode?: boolean } = {}): Promise<DelegateResult> {
    if (!control.inspectOnly && !params.task.trim()) throw new Error("AGY task must not be blank");
    const humanAuthorization = control.manualAuthorization ?? this.humanAuthorization;
    const record: TaskDetail | undefined = control.inspectOnly ? undefined : { id: this.#nextTaskId++, state: "Queued", task: params.task, requestedModel: params.model ?? this.settings.model, requestedEffort: params.effort ?? this.settings.effort, queuedAt: Date.now() };
    if (record) { this.tasks.push(record); this.#ctx = ctx; this.paint(); }
    try {
    const result = await this.owner.run(invocation => this.queue.run<DelegateResult>(async () => {
      this.#ctx = ctx;
      this.settings = readSettings(this.settingsPath);
      const parsed = splitRequest(params.model ?? (control.serverDefaults ? undefined : this.settings.model), params.effort ?? (params.model || control.serverDefaults ? undefined : this.settings.effort));
      const mode = permissionMode(params.permissionMode ?? this.settings.permission?.mode ?? "default");
      if (params.permissionMode && mode !== (this.settings.permission?.mode ?? "default") && !control.userSelectedMode && !explicitModeAllowed(mode, humanAuthorization)) throw new Error(`Permission mode ${mode} requires explicit user selection; do not broaden permission mode automatically`);
      const fallback = params.permissionFallback ?? this.settings.permission?.preauthorize?.fallback ?? "manual";
      if (!["manual", "agent"].includes(fallback)) throw new Error("permissionFallback must be manual or agent");
      if (params.permissionFallback === "agent" && fallback !== this.settings.permission?.preauthorize?.fallback && !control.userSelectedMode && !explicitModeAllowed("agent", humanAuthorization)) throw new Error("Agent permission fallback requires explicit user authorization");
      const child = this.childConfig(params.proxyPort, params.proxy);
      const proxyPort = inheritedPort(child);
      const config = permissionLaunch(child, mode);
      const startedAt = Date.now();
      this.status = { state: "Connecting", task: params.task, startedAt, proxyPort, mode, fallback };
      if (record) Object.assign(record, { state: "Connecting", startedAt, requestedModel: parsed.model, requestedEffort: parsed.effort });
      const taskTimeout = this.settings.timeoutMs ?? 600000;
      const timeout = new AbortController(); const timeoutTimer = setTimeout(() => timeout.abort(new Error("AGY task timed out")), taskTimeout);
      const signal = combineSignals(piSignal, invocation.signal, timeout.signal);
      const current = () => invocation.isCurrent() && !signal.aborted;
      const setState = (state: State) => { if (current()) { this.status.state = state; if (record) record.state = state; this.paint(); } };
      const manager = new PermissionManager({ mode, fallback, humanAuthorization, task: params.task, cwd: resolve(ctx.cwd), deny: this.settings.permission?.deny ?? [], infer: createInference(ctx, this.settings.permission?.reviewer ?? { type: "main", thinkingLevel: "low" }), signal, isCurrent: current, ui: ctx, onState: setState, onChange: () => this.paint(), onAudit: entry => { if (invocation.isCurrent() && this.settings.permission?.audit?.enabled !== false) this.pi.appendEntry("agy-acp/permission", entry); } });
      this.permissions = manager;
      if (record) record.counts = manager.counts;
      const interval = setInterval(() => { if (current()) this.paint(); }, 1000); interval.unref();
      const shouldBind = control.bind ?? !control.inspectOnly;
      let configured: Configuration | undefined;
      let sessionInfo: SessionDetails = { state: "not-established", resumable: false, bound: false, child: "closed" };
      try {
        this.paint();
        if (!control.inspectOnly) await manager.prepare();
        if (manager.planError && ctx.hasUI) ctx.ui.notify("AGY preauthorization unavailable: " + manager.planError + "; runtime permission fallback: " + fallback, "warning");
        const key = executionKey(config, parsed, { mode, fallback, deny: this.settings.permission?.deny ?? [] });
        if (params.newSession && shouldBind) this.reset();
        const binding = shouldBind ? resolveSessionBinding(ctx.sessionManager.getBranch(), { cwd: ctx.cwd, agentKey: key }) : undefined;
        this.session = binding;
        const generation = this.#generation;
        const result = await runAcpTask({ task: params.task, cwd: ctx.cwd, config, signal, model: parsed.model, effort: parsed.effort, inspectOnly: control.inspectOnly, sessionId: binding?.sessionId,
          isCurrent: current, onState: setState,
          onConfigured: configuration => { if (current()) { configured = configuration; if (record) record.configuration = configuration; this.lastConfiguration = configuration; this.status.configuration = configuration; this.paint(); } },
          onSessionEstablished: session => { sessionInfo = { state: binding ? "resumed" : "new", id: session.sessionId, resumable: session.resumable, bound: shouldBind && session.resumable && generation === this.#generation && current(), child: "closed" }; if (shouldBind && session.resumable && current() && generation === this.#generation) { this.session = createSessionBinding(session.sessionId, resolve(ctx.cwd), key); if (!binding) this.pi.appendEntry(AGY_SESSION_ENTRY_TYPE, this.session); } },
          onUpdate: partial => { if (current()) onUpdate?.({ ...partial, details: { ...partial.details, ...(configured ? { configuration: configured } : {}), durationMs: Date.now() - startedAt } }); },
          requestPermission: request => manager.request(request),
        });
        this.status.state = control.inspectOnly ? "Idle" : "Completed";
        return { content: [{ type: "text", text: result.text }], details: { ...result.details, session: sessionInfo, durationMs: Date.now() - startedAt } };
      } catch (error) {
        const wasCancelled = isCancellation(error) || signal.aborted;
        const message = timeout.signal.aborted ? `AGY timed out after ${taskTimeout}ms` : redactText(error instanceof Error ? error.message : String(error));
        this.status.state = wasCancelled && !timeout.signal.aborted ? "Cancelled" : "Failed";
        this.status.error = message;
        return { content: [{ type: "text", text: this.status.state === "Cancelled" ? "AGY delegation cancelled." : "AGY delegation failed: " + message }], details: { agent: config.label, cwd: resolve(ctx.cwd), updates: [], configuration: configured, session: sessionInfo, durationMs: Date.now() - startedAt, ...(this.status.state === "Cancelled" ? { cancelled: true } : { outcome: "failed" }) }, isError: this.status.state === "Failed" };
      } finally { clearTimeout(timeoutTimer); clearInterval(interval); this.status.durationMs = Date.now() - startedAt; if (record) { record.state = this.status.state; record.durationMs = this.status.durationMs; record.finishedAt = Date.now(); } this.paint(); manager.finish(); if (!control.inspectOnly && this.settings.usage?.afterTask !== false) void this.usage?.refresh(); }
    }, combineSignals(piSignal, invocation.signal)));
    return control.inspectOnly ? result : reportResult(result);
    } catch (error) {
      if (record && !finishedTask(record)) { record.state = isCancellation(error) || piSignal?.aborted ? "Cancelled" : "Failed"; record.finishedAt = Date.now(); record.durationMs = record.startedAt ? Date.now() - record.startedAt : 0; }
      throw error;
    } finally {
      let recent = 0;
      this.tasks = [...this.tasks].reverse().filter(task => !finishedTask(task) || recent++ < 20).reverse();
      this.paint();
    }
  }
}
