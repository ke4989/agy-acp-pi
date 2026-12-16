import { resolve } from "node:path";
import { existsSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { runAcpTask } from "./acp-runner.ts";
import { isOfficialAgy, resolveAgentConfig, type AgentConfig } from "./config.ts";
import { RuntimeOwner, combineSignals } from "./runtime-owner.ts";
import { SerialQueue } from "./serial-queue.ts";
import { AGY_SESSION_ENTRY_TYPE, createSessionBinding, createSessionReset, resolveSessionBinding } from "./session-binding.ts";
import { DEFAULT_TASK_TIMEOUT_MS, executionKey, inheritedPort, readSettings, saveSettings, taskTimeoutLabel, taskTimeoutMs, proxyLabel, withProxy, type Settings } from "./settings.ts";
import { explicitModeAllowed, permissionLaunch } from "./permission-config.ts";
import { permissionLabel, permissionMode, type PermissionFallback, type PermissionMode, type ReviewerSettings } from "./permission-types.ts";
import { PermissionManager } from "./permission-manager.ts";
import { createInference } from "./reviewer.ts";
import { createManagedInference } from "./managed-reviewer.ts";
import { AUTHORIZATION_ENTRY, HumanAuthorization } from "./human-authorization.ts";
import { assertAcpReviewMode, reviewConfigurationError, type ReviewSelection } from "./cli-permission-policy.ts";
import { defaultReviewProfileDir, discardUnusedReviewProfile, provisionStrictReviewProfile, readReviewSelection, reviewedConfig, saveReviewSelection } from "./review-profile.ts";
import { AcpAdapterError, AcpCancelledError, isCancellation, failureKind, type FailureKind } from "./errors.ts";
import { TaskBudget } from "./task-budget.ts";
import { normalizedText } from "./tool-renderer.ts";
import { DisplayLayout } from "./display-layout.ts";
import type { AgentAccess } from "./agent-access.ts";
import { redactText } from "./redact.ts";
import { splitRequest, type Configuration } from "./session-config.ts";
import type { UsageService } from "./usage.ts";
import { quotaSummary } from "./quota-view.ts";
import type { AcpSessionBinding } from "./session-binding.ts";
import { reportResult, type SessionDetails } from "./delegate-result.ts";
import { finishedTask, taskLines, visibleTasks, type TaskDetail } from "./task-details.ts";
import type { AcpDelegateDetails, PartialToolResult } from "./update-collector.ts";

export interface DelegateParams { task: string; model?: string; effort?: string; proxyPort?: number; proxy?: string; timeoutMs?: number; newSession?: boolean; permissionMode?: string; permissionFallback?: PermissionFallback; }
export type State = "Idle" | "Connecting" | "Configuring" | "Planning permissions" | "Running" | "Reviewing permission" | "Waiting for permission" | "Completed" | "Failed" | "Cancelled";
export interface TaskStatus { state: State; task: string; startedAt?: number; durationMs?: number; timeoutMs?: number; configuration?: Configuration; proxyPort?: number; mode: PermissionMode; fallback: PermissionFallback; error?: string; failureKind?: FailureKind; executionMs?: number; humanWaitMs?: number; deadlineAt?: number; lastProgressAt?: number; noProgressMs?: number; }
export interface DelegateResult { content: Array<{ type: "text"; text: string }>; details: AcpDelegateDetails; isError?: boolean; }
export class AgyExecutor {
  readonly owner = new RuntimeOwner();
  readonly queue = new SerialQueue();
  settings: Settings = {};
  status: TaskStatus = { state: "Idle", task: "", proxyPort: undefined, mode: "default", fallback: "manual" };
  permissions?: PermissionManager;
  usage?: UsageService;
  access?: AgentAccess;
  readonly layout = new DisplayLayout();
  sessionOverrides: { proxyPort?: number; proxy?: string } = {};
  lastConfiguration?: Configuration;
  lastReviewCheck?: string;
  session?: AcpSessionBinding;
  onSettingsChanged?: () => void;
  readonly authorization = new HumanAuthorization();
  captureAuthorization(text: string, source: string): void {
    const input = this.authorization.capture(text, source);
    if (input) this.pi.appendEntry(AUTHORIZATION_ENTRY, { event: "input", ...input });
  }
  clearAuthorization(): void { this.authorization.clear(); this.pi.appendEntry(AUTHORIZATION_ENTRY, { event: "reset" }); }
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
      const { config, profile } = this.launchConfig(this.childConfig(), mode, ctx.cwd, mode === "agent" || mode === "preauth");
      const key = executionKey(config, { model: this.settings.model, effort: this.settings.effort }, { mode, fallback, deny: this.settings.permission?.deny ?? [], reviewProfile: profile });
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
  private launchConfig(base: AgentConfig, mode: PermissionMode, cwd: string, requiresReview: boolean, selection?: ReviewSelection) {
    const config = permissionLaunch(base, mode);
    return requiresReview ? reviewedConfig(config, cwd, isOfficialAgy(config) ? selection ?? readReviewSelection(this.settingsPath) : { enabled: false }) : { config, profile: undefined };
  }
  reviewProfileStatus(): string {
    try { const selection = readReviewSelection(this.settingsPath); return selection.enabled ? `${selection.managed ? "Isolated Strict" : "Selected profile"}: ${selection.profileDir}` : "Inherited CLI profile"; }
    catch (error) { return redactText(error instanceof Error ? error.message : String(error)); }
  }
  async checkReviewProfile(ctx: ExtensionContext, selection?: ReviewSelection, signal?: AbortSignal): Promise<string> {
    if (this.busy) throw reviewConfigurationError("Wait for the active AGY operation before checking review configuration.");
    signal?.throwIfAborted();
    const selected = selection ?? readReviewSelection(this.settingsPath);
    const result = await this.execute({ task: "" }, ctx, signal, undefined, { inspectOnly: true, reviewCheck: true, reviewSelection: selected });
    if (result.details.cancelled) throw new AcpCancelledError("AGY review check cancelled; selection unchanged.");
    if (result.isError) throw new AcpAdapterError(result.content[0]?.text ?? "AGY review check failed", undefined, { kind: result.details.failureKind ?? "acp_configuration" });
    const { profile } = this.launchConfig(this.childConfig(), "agent", ctx.cwd, true, selected);
    this.lastReviewCheck = `Configuration checked: ${profile?.policy ?? "custom launcher"} · ${profile?.profileDir ?? "custom configuration"}. No model prompt was sent; live permission interception was not tested.`;
    return this.lastReviewCheck;
  }
  async configureReviewProfile(ctx: ExtensionContext, action: "setup" | "select" | "inherit", profileDir?: string, signal?: AbortSignal): Promise<string> {
    if (this.busy) throw reviewConfigurationError("Wait for the active AGY operation before changing review configuration.");
    signal?.throwIfAborted();
    if (action === "inherit") {
      saveReviewSelection(this.settingsPath, { enabled: false }); this.lastReviewCheck = undefined; this.refresh(ctx);
      return "Restored the inherited CLI profile. Isolated profile files and AGY history were preserved.";
    }
    if (!isOfficialAgy(this.childConfig())) throw reviewConfigurationError("Isolated review setup supports the official AGY CLI only; custom launchers were not changed.");
    const created = action === "setup" && !existsSync(defaultReviewProfileDir(this.settingsPath));
    const selection: ReviewSelection = action === "setup" ? provisionStrictReviewProfile(this.settingsPath) : { enabled: true, profileDir, managed: false };
    let message: string;
    try { message = await this.checkReviewProfile(ctx, selection, signal); signal?.throwIfAborted(); }
    catch (error) {
      if (created) {
        try { discardUnusedReviewProfile(selection.profileDir!); }
        catch (cleanupError) { throw new AcpAdapterError(`${error instanceof Error ? error.message : String(error)}; unused review profile cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`, undefined, { kind: failureKind(error, "acp_configuration"), cause: error }); }
      }
      throw error;
    }
    saveReviewSelection(this.settingsPath, selection);
    if (!this.busy) this.refresh(ctx);
    return `Review profile selected: ${selection.profileDir}\n${message}`;
  }
  reset(): void { this.#generation++; this.session = undefined; this.pi.appendEntry(AGY_SESSION_ENTRY_TYPE, createSessionReset()); }
  cancel(): Promise<void> { return this.owner.cancel(); }
  async shutdown(): Promise<void> { await this.owner.shutdown(); this.layout.dispose(); }
  statusText(): string {
    const ctx = this.#ctx; if (!ctx?.hasUI) return "";
    const s = this.status, config = s.configuration;
    const fg = ctx.ui.theme.fg.bind(ctx.ui.theme);
    const text = (value: string) => normalizedText(value).replace(/\n/g, " ");
    const model = config ? config.appliedModel : this.settings.model ?? "AGY server";
    const effort = config ? config.appliedEffort : this.settings.effort;
    const elapsed = s.startedAt ? Math.floor((s.executionMs ?? s.durationMs ?? Date.now() - s.startedAt) / 1000) + "s" + (s.timeoutMs === undefined ? "" : "/" + taskTimeoutLabel(s.timeoutMs)) : undefined;
    const ui = this.settings.ui;
    const snapshot = this.usage?.snapshot;
    const quota = ui?.quota ? quotaSummary(snapshot, config?.appliedModel ?? this.settings.model, ui.resetCountdown) : undefined;
    const active = !["Idle", "Completed", "Failed", "Cancelled"].includes(s.state);
    const stateColor = s.state === "Failed" ? "error" : s.state === "Completed" ? "success" : s.state === "Waiting for permission" ? "warning" : active ? "accent" : "muted";
    const sections = [
      fg("accent", "AGY") + (ui?.status !== false ? " " + fg(stateColor, s.state) : ""),
      ui?.model !== false && (config ? "" : fg("dim", "default ")) + fg("text", text(model)) + (effort ? " " + fg("accent", text(effort)) : ""),
      ui?.proxy !== false && fg("dim", "proxy ") + fg("muted", proxyLabel(this.childConfig())),
      ui?.permission !== false && fg(s.mode === "skip" ? "warning" : "muted", permissionLabel(s.mode, s.fallback)),
      ui?.elapsed !== false && elapsed && fg("dim", (active ? "" : "last ") + elapsed),
      quota && fg(snapshot?.error ? "warning" : snapshot?.stale ? "dim" : "muted", quota),
    ].filter(Boolean) as string[];
    if (this.usage?.snapshot.backgroundPaused) sections.push(fg("warning", "quota paused"));
    return sections.join(fg("dim", "\u2002│\u2002"));
  }
  paint(): void {
    const ctx = this.#ctx; if (!ctx?.hasUI || this.owner.stopped) return;
    this.layout.paint(ctx, this.settings.ui ?? {}, visibleTasks(this.tasks, this.settings.ui ?? {}).length > 0, () => this.statusText(), (width, maxRows) => taskLines(this.tasks, this.settings.ui ?? {}, width, ctx.ui.theme, maxRows));
  }
  async execute(params: DelegateParams, ctx: ExtensionContext, piSignal?: AbortSignal, onUpdate?: (result: PartialToolResult) => void, control: { inspectOnly?: boolean; bind?: boolean; manualAuthorization?: string; serverDefaults?: boolean; userSelectedMode?: boolean; reviewCheck?: boolean; reviewSelection?: ReviewSelection } = {}): Promise<DelegateResult> {
    if (!control.inspectOnly && !params.task.trim()) throw new Error("AGY task must not be blank");
    const timeoutOverride = params.timeoutMs === undefined ? undefined : taskTimeoutMs(params.timeoutMs);
    // manualAuthorization is supplied only by the user-entered command/panel, never tool task text.
    if (control.manualAuthorization) this.captureAuthorization(control.manualAuthorization, "command");
    const record: TaskDetail | undefined = control.inspectOnly ? undefined : { id: this.#nextTaskId++, state: "Queued", task: params.task, requestedModel: params.model ?? this.settings.model, requestedEffort: params.effort ?? this.settings.effort, queuedAt: Date.now() };
    if (record) { this.tasks.push(record); this.#ctx = ctx; this.paint(); }
    try {
    const result = await this.owner.run(invocation => this.queue.run<DelegateResult>(async () => {
      this.#ctx = ctx;
      this.settings = readSettings(this.settingsPath);
      const parsed = splitRequest(params.model ?? (control.serverDefaults ? undefined : this.settings.model), params.effort ?? (params.model || control.serverDefaults ? undefined : this.settings.effort));
      const humanAuthorization = this.authorization.snapshot().text;
      const mode = permissionMode(params.permissionMode ?? this.settings.permission?.mode ?? "default");
      if (params.permissionMode && mode !== (this.settings.permission?.mode ?? "default") && !control.userSelectedMode && !explicitModeAllowed(mode, humanAuthorization)) throw new Error(`Permission mode ${mode} requires explicit user selection; do not broaden permission mode automatically`);
      const fallback = params.permissionFallback ?? this.settings.permission?.preauthorize?.fallback ?? "manual";
      if (!["manual", "agent"].includes(fallback)) throw new Error("permissionFallback must be manual or agent");
      if (params.permissionFallback === "agent" && fallback !== this.settings.permission?.preauthorize?.fallback && !control.userSelectedMode && !explicitModeAllowed("agent", humanAuthorization)) throw new Error("Agent permission fallback requires explicit user authorization");
      const child = this.childConfig(params.proxyPort, params.proxy);
      const proxyPort = inheritedPort(child);
      const requiresReview = Boolean(control.reviewCheck || (mode === "agent" || mode === "preauth") && (!control.inspectOnly || control.bind));
      const { config, profile } = this.launchConfig(child, control.reviewCheck ? "agent" : mode, ctx.cwd, requiresReview, control.reviewSelection);
      const startedAt = Date.now();
      const taskTimeout = timeoutOverride ?? this.settings.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
      this.status = { state: "Connecting", task: params.task, startedAt, timeoutMs: taskTimeout, proxyPort, mode, fallback };
      if (record) Object.assign(record, { state: "Connecting", startedAt, timeoutMs: taskTimeout, requestedModel: parsed.model, requestedEffort: parsed.effort });
      const timeout = new AbortController();
      const deadlineError = new AcpAdapterError(`AGY task exceeded its execution time limit of ${taskTimeoutLabel(taskTimeout)} (${taskTimeout} ms), excluding manual human approval waits. This is the task deadline, not a network timeout. Increase timeoutMs for this call or change /agy > Task Settings before continuing. The task was stopped; check completed work before resuming.`, undefined, { kind: "task_timeout" });
      const budget = new TaskBudget(taskTimeout, () => timeout.abort(deadlineError));
      let lastProgressAt = startedAt, warned = false;
      const activity = () => { lastProgressAt = Date.now(); warned = false; };
      const runtime = () => ({ executionMs: Math.round(budget.executionMs), humanWaitMs: Math.round(budget.humanWaitMs), deadlineAt: budget.deadlineAt, lastProgressAt, noProgressMs: Date.now() - lastProgressAt });
      const updateRuntime = () => { Object.assign(this.status, runtime()); if (record) Object.assign(record, runtime()); };
      const signal = combineSignals(piSignal, invocation.signal, timeout.signal);
      const current = () => invocation.isCurrent() && !signal.aborted;
      const setState = (state: State) => { if (current()) { activity(); this.status.state = state; if (record) record.state = state; updateRuntime(); this.paint(); } };
      const permissionLifetime = new AbortController();
      const permissionSignal = combineSignals(signal, permissionLifetime.signal);
      const reviewer: ReviewerSettings = this.settings.permission?.reviewer ?? { type: "main", thinkingLevel: "low" };
      const manager = new PermissionManager({ mode, fallback, humanAuthorization, authorization: () => this.authorization.snapshot(), task: params.task, cwd: resolve(ctx.cwd), deny: this.settings.permission?.deny ?? [], infer: createInference(ctx, reviewer), managedInfer: reviewer.type === "subagent" ? createManagedInference(this.pi, ctx, reviewer) : undefined, mainInfer: reviewer.type === "subagent" ? createInference(ctx, { ...reviewer, type: "main" }) : undefined, signal: permissionSignal, isCurrent: () => current() && !permissionSignal.aborted, ui: ctx, onState: setState, onManualWait: waiting => { if (waiting) budget.pause(); else budget.resume(); activity(); updateRuntime(); this.paint(); }, onChange: () => this.paint(), onAudit: entry => { if (invocation.isCurrent() && this.settings.permission?.audit?.enabled !== false) this.pi.appendEntry("agy-acp/permission", entry); } });
      this.permissions = manager;
      if (record) record.counts = manager.counts;
      updateRuntime();
      const interval = setInterval(() => {
        if (!current()) return;
        updateRuntime();
        if (!budget.paused && !warned && Date.now() - lastProgressAt >= 300_000) { warned = true; if (ctx.hasUI) ctx.ui.notify("AGY has sent no progress updates for 5 minutes. Thinking or tools may still be running; the task remains active. Inspect /agy status or use /agy cancel.", "info"); }
        this.paint();
      }, 1000); interval.unref();
      const shouldBind = control.bind ?? !control.inspectOnly;
      let configured: Configuration | undefined;
      let call: ReturnType<AgentAccess["begin"]> | undefined;
      let callError: unknown;
      let sessionInfo: SessionDetails = { state: "not-established", resumable: false, bound: false, child: "closed" };
      try {
        this.paint();
        await this.access?.ensure(config, control.inspectOnly ? "acp:inspect" : "acp:task", signal);
        if (!control.inspectOnly) {
          await manager.prepare();
          if (mode === "preauth" && this.settings.permission?.audit?.enabled !== false) this.pi.appendEntry("agy-acp/permission-plan", { time: new Date().toISOString(), mode, fallback, rules: manager.rules.length, invalidRules: manager.planIssues, error: manager.planError, reviewer, inference: manager.options.infer.lastRun, authorizationMessages: manager.authorization().messageCount });
        }
        // Planning diagnostics stay in Permission History/Whitelist; ordinary fallback does not spam notifications.
        const key = executionKey(config, parsed, { mode, fallback, deny: this.settings.permission?.deny ?? [], reviewProfile: profile });
        if (params.newSession && shouldBind) this.reset();
        const binding = shouldBind ? resolveSessionBinding(ctx.sessionManager.getBranch(), { cwd: ctx.cwd, agentKey: key }) : undefined;
        this.session = binding;
        const generation = this.#generation;
        const source = control.inspectOnly ? shouldBind ? "acp:session" : "acp:inspect" : "acp:task";
        call = this.access?.begin(config, config.args, source);
        const task = control.inspectOnly || taskTimeout === 0 ? params.task : `Client runtime budget: ${taskTimeoutLabel(taskTimeout)} (${taskTimeout} ms), deadline (UTC): ${new Date(budget.deadlineAt!).toISOString()}. Includes connection, planning, model review, thinking and tools; manual human approval pauses it and extends the deadline. Output does not renew it. Complete verification or report partial work before expiry. This budget grants no additional permissions.\n\nTask:\n${params.task}`;
        const result = await runAcpTask({ task, cwd: ctx.cwd, config, signal, model: parsed.model, effort: parsed.effort, inspectOnly: control.inspectOnly, sessionId: binding?.sessionId,
          onSpawn: child => call?.spawned(child.pid),
          isCurrent: current, onState: setState, onActivity: activity,
          onConfigured: configuration => { if (requiresReview) assertAcpReviewMode(config, configuration.options, control.reviewCheck); if (current()) { configured = configuration; if (record) record.configuration = configuration; this.lastConfiguration = configuration; this.status.configuration = configuration; this.paint(); } },
          onSessionEstablished: session => { sessionInfo = { state: binding ? "resumed" : "new", id: session.sessionId, resumable: session.resumable, bound: shouldBind && session.resumable && generation === this.#generation && current(), child: "closed" }; if (shouldBind && session.resumable && current() && generation === this.#generation) { this.session = createSessionBinding(session.sessionId, resolve(ctx.cwd), key); if (!binding) this.pi.appendEntry(AGY_SESSION_ENTRY_TYPE, this.session); } },
          onUpdate: partial => { if (current()) onUpdate?.({ ...partial, details: { ...partial.details, ...(configured ? { configuration: configured } : {}), durationMs: Date.now() - startedAt, timeoutMs: taskTimeout, ...runtime() } }); },
          requestPermission: async request => control.inspectOnly ? { outcome: { outcome: "cancelled" } } : manager.request(request),
        });
        signal.throwIfAborted();
        this.status.state = control.inspectOnly ? "Idle" : "Completed";
        return { content: [{ type: "text", text: result.text }], details: { ...result.details, session: sessionInfo, durationMs: Date.now() - startedAt, timeoutMs: taskTimeout, ...runtime() } };
      } catch (error) {
        const cause = signal.aborted ? signal.reason === deadlineError ? deadlineError : isCancellation(signal.reason) ? signal.reason : new AcpCancelledError("Task cancelled by user or Pi") : error;
        callError = cause; this.access?.failed(config, cause);
        const message = redactText(cause instanceof Error ? cause.message : String(cause));
        this.status.failureKind = failureKind(cause, configured ? "agent_error" : "acp_connection");
        this.status.state = isCancellation(cause) ? "Cancelled" : "Failed";
        this.status.error = message;
        return { content: [{ type: "text", text: this.status.state === "Cancelled" ? "AGY delegation cancelled: " + message : "AGY delegation failed: " + message }], details: { agent: config.label, cwd: resolve(ctx.cwd), updates: [], configuration: configured, session: sessionInfo, durationMs: Date.now() - startedAt, timeoutMs: taskTimeout, ...runtime(), failureKind: this.status.failureKind, ...(this.status.state === "Cancelled" ? { cancelled: true } : { outcome: "failed" }) }, isError: this.status.state === "Failed" };
      } finally { manager.finish(); budget.dispose(); permissionLifetime.abort(new AcpCancelledError("AGY invocation ended")); call?.finish(callError); clearInterval(interval); updateRuntime(); this.status.durationMs = Date.now() - startedAt; if (record) { record.state = this.status.state; record.error = this.status.error; record.failureKind = this.status.failureKind; record.durationMs = this.status.durationMs; record.finishedAt = Date.now(); } this.paint(); if (!control.inspectOnly && this.settings.usage?.afterTask !== false && !this.owner.stopped) void this.usage?.refresh("after-task"); }
    }, combineSignals(piSignal, invocation.signal)));
    return control.inspectOnly ? result : reportResult(result);
    } catch (error) {
      if (record && !finishedTask(record)) { record.state = isCancellation(error) || piSignal?.aborted ? "Cancelled" : "Failed"; record.finishedAt = Date.now(); record.durationMs = record.startedAt ? Date.now() - record.startedAt : 0; record.failureKind = failureKind(error, "acp_configuration"); record.error = redactText(error instanceof Error ? error.message : String(error)); }
      if (!this.tasks.some(task => task !== record && task.startedAt && !finishedTask(task))) this.status = { state: isCancellation(error) || piSignal?.aborted ? "Cancelled" : "Failed", task: params.task, proxyPort: this.status.proxyPort, mode: this.settings.permission?.mode ?? "default", fallback: this.settings.permission?.preauthorize?.fallback ?? "manual", error: redactText(error instanceof Error ? error.message : String(error)), failureKind: failureKind(error, "acp_configuration"), durationMs: record?.durationMs ?? 0 };
      throw error;
    } finally {
      let recent = 0;
      this.tasks = [...this.tasks].reverse().filter(task => !finishedTask(task) || recent++ < 20).reverse();
      this.paint();
    }
  }
}
