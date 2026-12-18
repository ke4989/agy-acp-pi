import { resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { runAcpTask } from "./acp-runner.ts";
import { isOfficialAgy, resolveAgentConfig, type AgentConfig } from "./config.ts";
import { RuntimeOwner, combineSignals } from "./runtime-owner.ts";
import { SerialQueue } from "./serial-queue.ts";
import { AGY_SESSION_ENTRY_TYPE, createSessionBinding, createSessionReset, resolveSessionBinding } from "./session-binding.ts";
import { DEFAULT_TASK_TIMEOUT_MS, executionKey, inheritedPort, readSettings, saveSettings, taskElapsedLabel, taskTimeoutLabel, taskTimeoutMs, proxyLabel, withProxy, type Settings } from "./settings.ts";
import { explicitApprovalMethodAllowed, explicitModeAllowed, permissionRelated, permissionLaunch, policyProhibited } from "./permission-config.ts";
import { permissionLabel, permissionPreview, resolvePermission, type ApprovalMethod, type NativePermissionMode, type PermissionMode, type ResolvedPermission, type ReviewerSettings } from "./permission-types.ts";
import { PermissionManager } from "./permission-manager.ts";
import { createInference } from "./reviewer.ts";
import { createManagedInference } from "./managed-reviewer.ts";
import { AUTHORIZATION_ENTRY, HumanAuthorization } from "./human-authorization.ts";
import { assertAcpReviewMode, canonicalProfileDir, reviewConfigurationError, type CliReviewProfile, type ReviewSelection } from "./cli-permission-policy.ts";
import { defaultReviewProfileDir, discardUnusedReviewProfile, provisionStrictReviewProfile, readReviewSelection, policyConfig, reviewedConfig, saveReviewSelection } from "./review-profile.ts";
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

export interface DelegateParams { task: string; model?: string; effort?: string; proxyPort?: number; proxy?: string; timeoutMs?: number; newSession?: boolean; permissionMode?: string; approvalMethod?: ApprovalMethod; /** Deprecated; rejected with guidance to use approvalMethod. */ permissionFallback?: string; }
export type State = "Idle" | "Connecting" | "Configuring" | "Planning permissions" | "Running" | "Reviewing permission" | "Waiting for permission" | "Completed" | "Failed" | "Cancelled";
export interface TaskStatus { state: State; task: string; startedAt?: number; durationMs?: number; timeoutMs?: number; configuration?: Configuration; proxyPort?: number; mode?: PermissionMode; approvalMethod?: ApprovalMethod; permissionProblem?: string; error?: string; failureKind?: FailureKind; executionMs?: number; humanWaitMs?: number; deadlineAt?: number; lastProgressAt?: number; noProgressMs?: number; }
export interface DelegateResult { content: Array<{ type: "text"; text: string }>; details: AcpDelegateDetails; isError?: boolean; }
/** One shared fingerprint for evidence and session binding: effective profile, its bytes and the source identity. */
function policyFingerprint(profile?: CliReviewProfile, identity?: string) {
  return profile ? { profile, settings: existsSync(profile.settingsPath) ? readFileSync(profile.settingsPath, "utf8") : undefined, identity } : undefined;
}
export class AgyExecutor {
  readonly owner = new RuntimeOwner();
  readonly queue = new SerialQueue();
  settings: Settings = {};
  status: TaskStatus = { state: "Idle", task: "", proxyPort: undefined };
  permissions?: PermissionManager;
  usage?: UsageService;
  access?: AgentAccess;
  readonly layout = new DisplayLayout();
  sessionOverrides: { proxyPort?: number; proxy?: string } = {};
  lastConfiguration?: Configuration;
  #lastReviewCheck?: { key: string; message: string; sourceOnly: boolean };
  get lastReviewCheck(): string | undefined {
    try {
      this.reloadSettings(); const mode = this.reviewMode(), current = this.#lastReviewCheck;
      if (!current) return undefined;
      const launch = current.sourceOnly ? { ...reviewedConfig(this.childConfig(), this.#ctx?.cwd ?? process.cwd(), readReviewSelection(this.settingsPath)), identity: undefined } : mode ? this.launchConfig(this.childConfig(), mode, this.#ctx?.cwd ?? process.cwd(), true) : undefined;
      return launch && current.key === this.reviewKey(launch.config, launch.profile, launch.identity) ? current.message : undefined;
    }
    catch { return undefined; }
  }
  readonly #reviewChecks = new Set<string>();
  readonly #reviewCallbacks = new Map<string, number>();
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
    const preview = permissionPreview(this.settings.permission);
    this.status = { state: "Idle", task: "", proxyPort: inheritedPort(this.childConfig()), mode: preview.mode, approvalMethod: preview.approvalMethod, permissionProblem: preview.problem };
    try {
      const { mode, approvalMethod } = this.status;
      if (!mode || preview.problem) throw new Error(preview.problem ?? "Permission Mode is not set");
      const { config, profile, identity } = this.launchConfig(this.childConfig(), mode, ctx.cwd, true);
      const key = executionKey(config, { model: this.settings.model, effort: this.settings.effort }, { mode, approvalMethod, deny: this.settings.permission?.deny ?? [], reviewProfile: policyFingerprint(profile, identity) });
      this.session = resolveSessionBinding(ctx.sessionManager.getBranch(), { cwd: ctx.cwd, agentKey: key });
    } catch { this.session = undefined; }
    this.paint();
  }
  save(settings: Settings, ctx: ExtensionContext): void {
    // Apply only fields changed by this action to the latest disk settings.
    const latest = readSettings(this.settingsPath);
    for (const key of new Set([...Object.keys(this.settings), ...Object.keys(settings)]) as Set<keyof Settings>) {
      if (JSON.stringify(this.settings[key]) === JSON.stringify(settings[key])) continue;
      if (key === "permission") {
        const permission = { ...latest.permission };
        for (const field of new Set([...Object.keys(this.settings.permission ?? {}), ...Object.keys(settings.permission ?? {})]) as Set<keyof NonNullable<Settings["permission"]>>) {
          if (JSON.stringify(this.settings.permission?.[field]) === JSON.stringify(settings.permission?.[field])) continue;
          if (settings.permission?.[field] === undefined) delete permission[field];
          else Object.assign(permission, { [field]: settings.permission[field] });
        }
        latest.permission = permission;
      } else if (settings[key] === undefined) delete latest[key];
      else Object.assign(latest, { [key]: settings[key] });
    }
    saveSettings(this.settingsPath, latest);
    if (this.busy) { this.settings = readSettings(this.settingsPath); this.paint(); }
    else {
      const previous = this.status;
      const sameModel = this.settings.model === settings.model && this.settings.effort === settings.effort;
      const matchesConfirmed = previous.configuration?.modelId === settings.model && previous.configuration?.effortId === settings.effort;
      this.refresh(ctx);
      this.status = { ...previous, proxyPort: this.status.proxyPort, mode: this.status.mode, approvalMethod: this.status.approvalMethod, permissionProblem: this.status.permissionProblem, configuration: sameModel || matchesConfirmed ? previous.configuration : undefined };
      this.paint();
    }
    this.onSettingsChanged?.();
  }
  childConfig(proxyPort?: number, proxy?: string) {
    const base = resolveAgentConfig(process.env, this.settings);
    const selection = proxyPort !== undefined || proxy !== undefined ? { proxyPort, proxy } : Object.keys(this.sessionOverrides).length ? this.sessionOverrides : this.settings;
    return withProxy(base, selection.proxyPort, selection.proxy);
  }
  private reviewMode(): NativePermissionMode | undefined {
    return permissionPreview(this.settings.permission).mode;
  }
  /** Explicit profile operations must reflect the saved configuration, not a snapshot from an earlier refresh. */
  reloadSettings(): void { this.settings = readSettings(this.settingsPath); }
  validateTask(params: DelegateParams, ctx: ExtensionContext): void {
    this.reloadSettings();
    const { mode } = resolvePermission(this.settings.permission, params);
    this.launchConfig(this.childConfig(params.proxyPort, params.proxy), mode, ctx.cwd, true);
  }
  private launchConfig(base: AgentConfig, mode: NativePermissionMode, cwd: string, requiresPolicy: boolean, selection?: ReviewSelection, provision = false) {
    if (!requiresPolicy) return { config: base, profile: undefined, sourceProfile: undefined, nativeAsk: [] as string[], identity: undefined };
    return policyConfig(permissionLaunch(base, mode), cwd, this.settingsPath, mode, selection ?? readReviewSelection(this.settingsPath), this.settings.permission?.deny ?? [], provision);
  }
  private reviewKey(config: AgentConfig, profile?: CliReviewProfile, identity?: string): string {
    return executionKey(config, {}, policyFingerprint(profile, identity));
  }
  reviewProfileInfo(): { summary: string; lines: string[] } {
    this.reloadSettings();
    const preview = permissionPreview(this.settings.permission), mode = preview.mode;
    if (!mode || preview.problem) {
      const lines = [redactText(preview.problem ?? "Permission Mode is not set."), "Tasks stay blocked until both are chosen; the settings source can still be inspected and configured."];
      try {
        const { config, profile } = reviewedConfig(this.childConfig(), this.#ctx?.cwd ?? process.cwd(), readReviewSelection(this.settingsPath));
        lines.push(`Source directory: ${profile?.profileDir ?? "custom launcher"}`, `Source policy: ${profile?.policy ?? "not specified"}`, `Source compatibility check: ${this.#reviewChecks.has(this.reviewKey(config, profile)) ? "passed" : "not recorded"}. This selects no task policy and does not prove approvals are intercepted.`);
      } catch (error) { lines.push(redactText(error instanceof Error ? error.message : String(error))); }
      return { summary: "Permission Mode and Approval Method still need a choice · settings source can be inspected", lines };
    }
    try {
      const selection = readReviewSelection(this.settingsPath);
      const source = !isOfficialAgy(this.childConfig()) ? "Custom launcher" : selection.enabled ? selection.managed ? "isolated Strict profile" : "selected AGY profile" : "AGY's own profile";
      try {
        const { config, profile, sourceProfile, identity } = this.launchConfig(this.childConfig(), mode, this.#ctx?.cwd ?? process.cwd(), true);
        const key = this.reviewKey(config, profile, identity), callbacks = this.#reviewCallbacks.get(key) ?? 0;
        const fileExists = profile && existsSync(profile.settingsPath);
        return { summary: permissionLabel(mode) + " · " + source + (profile ? !fileExists ? " · policy settings not prepared" : !profile.policy ? " · policy not specified" : ` · configured (${profile.policy})` : " · external configuration"), lines: [`Settings source: ${source}`, `Source policy: ${sourceProfile && !existsSync(sourceProfile.settingsPath) ? "AGY default (no settings file)" : sourceProfile?.policy ?? "not specified (AGY default)"}`, ...(selection.profileDir ? [`Source directory: ${selection.profileDir}`] : []), ...(profile ? [`Directory: ${profile.profileDir}`, `Settings: ${profile.settingsPath}${fileExists ? "" : " (not present)"}`, `Effective AGY policy: ${profile.policy ?? "not verified"}`] : ["Official CLI profile selection does not apply to this custom launcher."]), `Compatibility check: ${this.#reviewChecks.has(key) ? "passed" : "not recorded"} in this Pi session.`, `Approval requests received: ${callbacks} in this Pi session.`, "A compatibility check runs no model and does not prove that approvals are intercepted."] };
      } catch (error) {
        return { summary: source + " · needs attention", lines: [`Profile: ${source}`, ...(selection.enabled ? [`Selected directory: ${selection.profileDir}`] : []), redactText(error instanceof Error ? error.message : String(error)), "Compatibility checks and approval evidence do not apply until this configuration works."] };
      }
    } catch (error) { return { summary: "Review profile needs attention", lines: [redactText(error instanceof Error ? error.message : String(error))] }; }
  }
  reviewProfileStatus(): string { return this.reviewProfileInfo().summary; }
  async checkReviewProfile(ctx: ExtensionContext, selection?: ReviewSelection, signal?: AbortSignal): Promise<string> {
    if (this.busy) throw reviewConfigurationError("Wait for the current AGY operation to finish, or run /agy cancel, before checking review settings.");
    signal?.throwIfAborted();
    this.reloadSettings();
    const sourceOnly = Boolean(selection || permissionPreview(this.settings.permission).problem);
    const mode = this.reviewMode();
    this.#reviewChecks.clear(); this.#lastReviewCheck = undefined;
    const persisted = JSON.stringify(readReviewSelection(this.settingsPath));
    const permission = JSON.stringify(this.settings.permission);
    const selected = selection ?? readReviewSelection(this.settingsPath);
    const evidence: { key?: string } = {};
    const result = await this.execute({ task: "" }, ctx, signal, undefined, { inspectOnly: true, reviewCheck: true, sourceReview: sourceOnly, reviewSelection: selected, reviewEvidence: evidence });
    if (result.details.cancelled) throw new AcpCancelledError("AGY review check cancelled; selection unchanged.");
    if (result.isError) throw new AcpAdapterError(result.content[0]?.text ?? "AGY review check failed", undefined, { kind: result.details.failureKind ?? "acp_configuration" });
    if (JSON.stringify(readReviewSelection(this.settingsPath)) !== persisted || !selection && JSON.stringify(readSettings(this.settingsPath).permission) !== permission) throw reviewConfigurationError("Review configuration changed during the check. Selection unchanged; check the current configuration again.");
    this.reloadSettings();
    const { config, profile, identity } = sourceOnly ? { ...reviewedConfig(this.childConfig(), ctx.cwd, selected), identity: undefined } : this.launchConfig(this.childConfig(), mode!, ctx.cwd, true, selected);
    const key = this.reviewKey(config, profile, identity);
    if (key !== evidence.key) throw reviewConfigurationError("Review configuration changed during the check. Selection unchanged; check the current configuration again.");
    this.#reviewChecks.add(key);
    const message = `Checked: ${sourceOnly ? "settings source only · " : ""}AGY policy ${profile?.policy ?? "custom launcher"} · ${profile?.profileDir ?? "custom configuration"}. No model was used, and approval interception was not tested.${sourceOnly ? " Permission Mode and Approval Method are unchanged; nothing was selected or saved." : ""}`;
    this.#lastReviewCheck = { key, message, sourceOnly };
    return message;
  }
  async configureReviewProfile(ctx: ExtensionContext, action: "setup" | "select" | "inherit", profileDir?: string, signal?: AbortSignal): Promise<string> {
    if (this.busy) throw reviewConfigurationError("Wait for the current AGY operation to finish, or run /agy cancel, before changing review settings.");
    signal?.throwIfAborted();
    if (action === "inherit") {
      saveReviewSelection(this.settingsPath, { enabled: false }); this.#lastReviewCheck = undefined; this.refresh(ctx);
      return "AGY's own profile is now the settings source. Your Permission Mode still sets its own policy. Isolated profile files and AGY history were kept.";
    }
    if (!isOfficialAgy(this.childConfig())) throw reviewConfigurationError("Isolated review setup works with the official AGY CLI only. The custom launcher was not changed.");
    this.reloadSettings();

    const persisted = JSON.stringify(readReviewSelection(this.settingsPath));
    const created = action === "setup" && !existsSync(defaultReviewProfileDir(this.settingsPath));
    const selection: ReviewSelection = action === "setup" ? provisionStrictReviewProfile(this.settingsPath) : { enabled: true, profileDir, managed: false };
    let message: string;
    try { reviewedConfig(this.childConfig(), ctx.cwd, selection); message = await this.checkReviewProfile(ctx, selection, signal); signal?.throwIfAborted(); if (JSON.stringify(readReviewSelection(this.settingsPath)) !== persisted) throw reviewConfigurationError("Review selection changed during setup; selection was not replaced."); }
    catch (error) {
      let unused = false;
      if (created) { try { const current = readReviewSelection(this.settingsPath); unused = !current.enabled || canonicalProfileDir(current.profileDir!) !== canonicalProfileDir(selection.profileDir!); } catch { /* Unknown ownership: preserve the source. */ } }
      if (created && unused) {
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
    const elapsed = s.startedAt ? taskElapsedLabel(s.executionMs ?? s.durationMs ?? Date.now() - s.startedAt, s.timeoutMs) : undefined;
    const ui = this.settings.ui;
    const snapshot = this.usage?.snapshot;
    const quota = ui?.quota ? quotaSummary(snapshot, config?.appliedModel ?? this.settings.model, ui.resetCountdown) : undefined;
    const active = !["Idle", "Completed", "Failed", "Cancelled"].includes(s.state);
    const stateColor = s.state === "Failed" ? "error" : s.state === "Completed" ? "success" : s.state === "Waiting for permission" ? "warning" : active ? "accent" : "muted";
    const sections = [
      fg("accent", "AGY") + (ui?.status !== false ? " " + fg(stateColor, s.state) : ""),
      ui?.model !== false && (config ? "" : fg("dim", "default ")) + fg("text", text(model)) + (effort ? " " + fg("accent", text(effort)) : ""),
      ui?.proxy !== false && fg("dim", "proxy ") + fg("muted", proxyLabel(this.childConfig())),
      ui?.permission !== false && fg(s.mode === "always-proceed" ? "warning" : "muted", permissionLabel(s.mode) + (s.approvalMethod ? " · " + (s.approvalMethod === "agent" ? "Agent" : "Manual") : " · Approval Method not set")),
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
  async execute(params: DelegateParams, ctx: ExtensionContext, piSignal?: AbortSignal, onUpdate?: (result: PartialToolResult) => void, control: { inspectOnly?: boolean; bind?: boolean; manualAuthorization?: string; serverDefaults?: boolean; userSelectedMode?: boolean; reviewCheck?: boolean; sourceReview?: boolean; reviewSelection?: ReviewSelection; reviewEvidence?: { key?: string } } = {}): Promise<DelegateResult> {
    for (const field of ["model", "effort"] as const) if (params[field] !== undefined && (typeof params[field] !== "string" || !params[field]!.trim())) throw new Error(`${field} must be a nonblank string`);
    if (typeof params.task !== "string") throw new Error("task must be a nonblank string");
    if (params.newSession !== undefined && typeof params.newSession !== "boolean") throw new Error("newSession must be a boolean");
    if (!control.inspectOnly && !params.task.trim()) throw new Error("The AGY task is empty. Describe the work to do.");
    const timeoutOverride = params.timeoutMs === undefined ? undefined : taskTimeoutMs(params.timeoutMs);
    // manualAuthorization is supplied only by the user-entered command/panel, never tool task text.
    if (control.manualAuthorization) this.captureAuthorization(control.manualAuthorization, "command");
    const submittedSelection = this.authorization.directRevision(permissionRelated);
    const record: TaskDetail | undefined = control.inspectOnly ? undefined : { id: this.#nextTaskId++, state: "Queued", task: params.task, requestedModel: params.model ?? this.settings.model, requestedEffort: params.effort ?? this.settings.effort, queuedAt: Date.now() };
    if (record) { this.tasks.push(record); this.#ctx = ctx; this.paint(); }
    try {
    const result = await this.owner.run(invocation => this.queue.run<DelegateResult>(async () => {
      this.#ctx = ctx;
      this.settings = readSettings(this.settingsPath);
      const parsed = splitRequest(params.model ?? (control.serverDefaults ? undefined : this.settings.model), params.effort ?? (params.model || control.serverDefaults ? undefined : this.settings.effort));
      const humanAuthorization = this.authorization.snapshot().text;
      const genericInspection = Boolean(control.inspectOnly && !control.bind && !control.reviewCheck);
      if (params.permissionFallback !== undefined) throw new Error("permissionFallback is no longer supported. Use approvalMethod: \"manual\" or \"agent\". No AGY task was started.");
      const preview = permissionPreview(this.settings.permission);
      let saved: ResolvedPermission | undefined;
      try { saved = resolvePermission(this.settings.permission); } catch { /* An explicit task selection can replace an unsupported saved value. */ }
      let selected: ResolvedPermission | undefined;
      if (control.reviewCheck) selected = control.sourceReview ? undefined : resolvePermission(this.settings.permission);
      else if (genericInspection) selected = saved;
      else selected = resolvePermission(this.settings.permission, params);
      // Inspection never compiles a policy; its placeholders are not used for any approval decision.
      const mode = selected?.mode ?? "strict", approvalMethod = selected?.approvalMethod ?? "manual";
      const direct = this.authorization.directTexts();
      // A policy override needs an affirmative selection and must not contradict an explicit prohibition of the resolved policy.
      if (!genericInspection && !control.reviewCheck && params.permissionMode !== undefined && mode !== saved?.mode && !control.userSelectedMode && !(explicitModeAllowed(mode, direct) && !policyProhibited(mode, direct))) throw new Error(`This task asks for Permission Mode ${permissionLabel(mode)}, but ${saved ? permissionLabel(saved.mode) + " is saved" : "no supported mode is saved"}. Changing the mode needs your own explicit choice: /agy > Permission Settings, /agy permission <mode>, or the task's Permission Mode selector. Omit permissionMode to use the saved mode. Text inside the task cannot change it, and no AGY task was started.`);
      if (!genericInspection && !control.reviewCheck && params.approvalMethod !== undefined && approvalMethod !== saved?.approvalMethod && !control.userSelectedMode && !explicitApprovalMethodAllowed(approvalMethod, direct)) throw new Error(`Changing the Approval Method to ${approvalMethod} needs your own explicit choice: /agy > Permission Settings, /agy permission method <manual|agent>, or the task's Approval Method selector. Omit approvalMethod to use the saved method. Text inside the task cannot change it, and no AGY task was started.`);
      if (record && selected) record.permission = { mode, approvalMethod };
      const initialSelection = submittedSelection;
      const validateAuthorization = () => {
        if (genericInspection || control.reviewCheck || this.authorization.directRevision(permissionRelated) === initialSelection) return;
        const latest = this.authorization.directTexts();
        if (params.permissionMode !== undefined && mode !== saved?.mode && (!explicitModeAllowed(mode, latest) || policyProhibited(mode, latest)) || params.approvalMethod !== undefined && approvalMethod !== saved?.approvalMethod && !explicitApprovalMethodAllowed(approvalMethod, latest)) throw reviewConfigurationError("The permission override was revoked before prompting. No task prompt was sent.");
      };
      validateAuthorization();
      const deny = this.settings.permission?.deny ?? [];
      const base = this.childConfig(params.proxyPort, params.proxy); const proxyPort = inheritedPort(base);
      const requiresReview = !genericInspection;
      const compile = (provision: boolean) => control.sourceReview
        ? { ...reviewedConfig(base, ctx.cwd, control.reviewSelection ?? readReviewSelection(this.settingsPath)), nativeAsk: [] as string[], identity: undefined }
        : requiresReview ? policyConfig(permissionLaunch(base, mode), ctx.cwd, this.settingsPath, mode, control.reviewSelection ?? readReviewSelection(this.settingsPath), provision ? deny : readSettings(this.settingsPath).permission?.deny ?? [], provision)
        : { config: base, profile: undefined, nativeAsk: [] as string[], identity: undefined };
      const { config, profile, nativeAsk, identity } = compile(true);
      const reviewKey = requiresReview ? this.reviewKey(config, profile, identity) : undefined;
      if (control.reviewEvidence) control.reviewEvidence.key = reviewKey;
      // Recompiled without provisioning: source, selection, deny rules and effective bytes must still match the launched identity.
      const policyChanged = () => {
        if (!requiresReview) return false;
        try { const now = compile(false); return this.reviewKey(now.config, now.profile, now.identity) !== reviewKey; }
        catch { return true; }
      };
      const startedAt = Date.now();
      const taskTimeout = timeoutOverride ?? this.settings.timeoutMs ?? DEFAULT_TASK_TIMEOUT_MS;
      this.status = { state: "Connecting", task: params.task, startedAt, timeoutMs: taskTimeout, proxyPort, mode: selected?.mode ?? preview.mode, approvalMethod: selected?.approvalMethod ?? preview.approvalMethod, permissionProblem: !selected ? preview.problem : undefined };
      if (record) Object.assign(record, { state: "Connecting", startedAt, timeoutMs: taskTimeout, requestedModel: parsed.model, requestedEffort: parsed.effort, permission: { mode, approvalMethod } });
      const timeout = new AbortController();
      const deadlineError = new AcpAdapterError(`The AGY task reached its execution limit of ${taskTimeoutLabel(taskTimeout)} (${taskTimeout} ms). Manual approval waits are not counted, and this is the task limit rather than a network timeout. Raise timeoutMs for this call or change /agy > Task Settings, then continue. The task was stopped; check what it finished before resuming.`, undefined, { kind: "task_timeout" });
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
      const manager = new PermissionManager({ mode, approvalMethod, nativeAsk, humanAuthorization, authorization: () => this.authorization.snapshot(), task: params.task, cwd: resolve(ctx.cwd), deny, infer: createInference(ctx, reviewer), managedInfer: reviewer.type === "subagent" ? createManagedInference(this.pi, ctx, reviewer) : undefined, mainInfer: reviewer.type === "subagent" ? createInference(ctx, { ...reviewer, type: "main" }) : undefined, signal: permissionSignal, isCurrent: () => current() && !permissionSignal.aborted, policyGuard: () => policyChanged() ? "The permission policy changed while this approval was pending" : undefined, ui: ctx, onState: setState, onManualWait: waiting => { if (waiting) budget.pause(); else budget.resume(); activity(); updateRuntime(); this.paint(); }, onChange: () => this.paint(), onAudit: entry => { if (invocation.isCurrent() && this.settings.permission?.audit?.enabled !== false) this.pi.appendEntry("agy-acp/permission", entry); } });
      this.permissions = manager;
      if (record) record.counts = manager.counts;
      updateRuntime();
      const interval = setInterval(() => {
        if (!current()) return;
        updateRuntime();
        if (!budget.paused && !warned && Date.now() - lastProgressAt >= 300_000) { warned = true; if (ctx.hasUI) ctx.ui.notify("AGY has reported no progress for 5 minutes. It may still be thinking or running tools, and the task is still active. Check /agy status or run /agy cancel.", "info"); }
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
          if (mode === "preauth" && this.settings.permission?.audit?.enabled !== false) this.pi.appendEntry("agy-acp/permission-plan", { time: new Date().toISOString(), mode, approvalMethod, rules: manager.rules.length, invalidRules: manager.planIssues, error: manager.planError, reviewer, inference: manager.options.infer.lastRun, authorizationMessages: manager.authorization().messageCount });
        }
        // Planning diagnostics stay in Permission History/Whitelist; ordinary fallback does not spam notifications.
        const key = executionKey(config, parsed, { mode, approvalMethod, deny, reviewProfile: policyFingerprint(profile, identity) });
        if (params.newSession && shouldBind) this.reset();
        const binding = shouldBind ? resolveSessionBinding(ctx.sessionManager.getBranch(), { cwd: ctx.cwd, agentKey: key }) : undefined;
        this.session = binding;
        const generation = this.#generation;
        const source = control.inspectOnly ? shouldBind ? "acp:session" : "acp:inspect" : "acp:task";
        call = this.access?.begin(config, config.args, source);
        const task = params.task;
        const result = await runAcpTask({ task, cwd: ctx.cwd, config, signal, model: parsed.model, effort: parsed.effort, inspectOnly: control.inspectOnly, sessionId: binding?.sessionId,
          onSpawn: child => call?.spawned(child.pid), onBeforePrompt: validateAuthorization,
          isCurrent: current, onState: setState, onActivity: activity,
          onConfigured: configuration => { if (requiresReview) { assertAcpReviewMode(config, configuration.options, true); if (policyChanged()) throw reviewConfigurationError("The permission policy changed while the task was running. No other Permission Mode was selected."); } if (current()) { configured = configuration; if (record) record.configuration = configuration; this.lastConfiguration = configuration; this.status.configuration = configuration; this.paint(); } },
          onSessionEstablished: session => { sessionInfo = { state: binding ? "resumed" : "new", id: session.sessionId, resumable: session.resumable, bound: shouldBind && session.resumable && generation === this.#generation && current(), child: "closed" }; if (shouldBind && session.resumable && current() && generation === this.#generation) { this.session = createSessionBinding(session.sessionId, resolve(ctx.cwd), key); if (!binding) this.pi.appendEntry(AGY_SESSION_ENTRY_TYPE, this.session); } },
          onUpdate: partial => { if (current()) onUpdate?.({ ...partial, details: { ...partial.details, ...(configured ? { configuration: configured } : {}), ...(requiresReview && selected ? { permission: { mode, approvalMethod, toolPermission: profile?.policy } } : {}), durationMs: Date.now() - startedAt, timeoutMs: taskTimeout, ...runtime() } }); },
          requestPermission: async request => {
            if (control.inspectOnly) return { outcome: { outcome: "cancelled" } };
            if (policyChanged()) throw reviewConfigurationError("The permission policy changed while this approval was pending.");
            if (reviewKey) this.#reviewCallbacks.set(reviewKey, (this.#reviewCallbacks.get(reviewKey) ?? 0) + 1);
            const response = await manager.request(request);
            // A decision made against the earlier profile is never released after the effective configuration changed.
            if (policyChanged()) throw reviewConfigurationError("The permission policy changed while this approval was pending, so the decision was not sent.");
            return response;
          },
        });
        signal.throwIfAborted();
        this.status.state = control.inspectOnly ? "Idle" : "Completed";
        return { content: [{ type: "text", text: result.text }], details: { ...result.details, ...(requiresReview && selected ? { permission: { mode, approvalMethod, toolPermission: profile?.policy } } : {}), session: sessionInfo, durationMs: Date.now() - startedAt, timeoutMs: taskTimeout, ...runtime() } };
      } catch (error) {
        const cause = signal.aborted ? signal.reason === deadlineError ? deadlineError : isCancellation(signal.reason) ? signal.reason : new AcpCancelledError("Task cancelled by user or Pi") : error;
        callError = cause; this.access?.failed(config, cause);
        const message = redactText(cause instanceof Error ? cause.message : String(cause));
        this.status.failureKind = failureKind(cause, configured ? "agent_error" : "acp_connection");
        this.status.state = isCancellation(cause) ? "Cancelled" : "Failed";
        this.status.error = message;
        return { content: [{ type: "text", text: this.status.state === "Cancelled" ? "AGY delegation cancelled: " + message : "AGY delegation failed: " + message }], details: { agent: config.label, cwd: resolve(ctx.cwd), updates: [], configuration: configured, ...(requiresReview && selected ? { permission: { mode, approvalMethod, ...(configured && profile?.policy ? { toolPermission: profile.policy } : {}) } } : {}), session: sessionInfo, durationMs: Date.now() - startedAt, timeoutMs: taskTimeout, ...runtime(), failureKind: this.status.failureKind, ...(this.status.state === "Cancelled" ? { cancelled: true } : { outcome: "failed" }) }, isError: this.status.state === "Failed" };
      } finally { manager.finish(); budget.dispose(); permissionLifetime.abort(new AcpCancelledError("AGY invocation ended")); call?.finish(callError); clearInterval(interval); updateRuntime(); this.status.durationMs = Date.now() - startedAt; if (record) { record.state = this.status.state; record.error = this.status.error; record.failureKind = this.status.failureKind; record.durationMs = this.status.durationMs; record.finishedAt = Date.now(); } this.paint(); if (!control.inspectOnly && this.settings.usage?.afterTask !== false && !this.owner.stopped) void this.usage?.refresh("after-task"); }
    }, combineSignals(piSignal, invocation.signal)));
    return control.inspectOnly ? result : reportResult(result);
    } catch (error) {
      if (record && !finishedTask(record)) { record.state = isCancellation(error) || piSignal?.aborted ? "Cancelled" : "Failed"; record.finishedAt = Date.now(); record.durationMs = record.startedAt ? Date.now() - record.startedAt : 0; record.failureKind = failureKind(error, "acp_configuration"); record.error = redactText(error instanceof Error ? error.message : String(error)); }
      if (!this.tasks.some(task => task !== record && task.startedAt && !finishedTask(task))) {
        const preview = permissionPreview(this.settings.permission);
        this.status = { state: isCancellation(error) || piSignal?.aborted ? "Cancelled" : "Failed", task: params.task, proxyPort: this.status.proxyPort, mode: record?.permission?.mode ?? preview.mode, approvalMethod: record?.permission?.approvalMethod ?? preview.approvalMethod, permissionProblem: record?.permission ? undefined : preview.problem, error: redactText(error instanceof Error ? error.message : String(error)), failureKind: failureKind(error, "acp_configuration"), durationMs: record?.durationMs ?? 0 };
      }
      if (record?.permission) return reportResult({ content: [{ type: "text", text: "AGY delegation failed: " + record.error }], details: { agent: "AGY", cwd: resolve(ctx.cwd), updates: [], permission: record.permission, failureKind: record.failureKind, durationMs: record.durationMs, ...(record.state === "Cancelled" ? { cancelled: true } : { outcome: "failed" }) }, isError: record.state !== "Cancelled" });
      throw error;
    } finally {
      let recent = 0;
      this.tasks = [...this.tasks].reverse().filter(task => !finishedTask(task) || recent++ < 20).reverse();
      this.paint();
    }
  }
}
