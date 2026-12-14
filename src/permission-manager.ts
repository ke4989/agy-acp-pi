import { createHash } from "node:crypto";
import type * as acp from "@agentclientprotocol/sdk";
import { requestPermissionFromPi, type PermissionContext } from "./permissions.ts";
import { formatErrorData } from "./errors.ts";
import { redactText } from "./redact.ts";
import { review, type JsonInference } from "./reviewer.ts";
import { matchesProhibition, matchesRule, operation, planPermissions, type Operation } from "./preauthorize.ts";
import type { AuthorizationSnapshot } from "./human-authorization.ts";
import { permissionLabel, type ApprovalAudit, type ApprovalDiagnostic, type ApprovalReviewAttempt, type ApprovalCounts, type PermissionFallback, type PermissionMode, type PermissionRule } from "./permission-types.ts";

const cancelled: acp.RequestPermissionResponse = { outcome: { outcome: "cancelled" } };
export interface PermissionManagerOptions {
  mode: PermissionMode; fallback: PermissionFallback; humanAuthorization: string; authorization?: () => AuthorizationSnapshot; task: string; cwd: string;
  deny: PermissionRule[]; infer: JsonInference; managedInfer?: JsonInference; mainInfer?: JsonInference; signal: AbortSignal; isCurrent: () => boolean; ui: PermissionContext;
  onState: (state: "Reviewing permission" | "Waiting for permission" | "Planning permissions" | "Running") => void;
  onChange?: () => void;
  onManualWait?: (waiting: boolean) => void;
  onAudit?: (entry: ApprovalAudit) => void;
}
export class PermissionManager {
  readonly history: ApprovalAudit[] = [];
  readonly counts: ApprovalCounts = { whitelisted: 0, autoApproved: 0, agentApproved: 0, rejected: 0, manual: 0 };
  rules: PermissionRule[] = [];
  plannedRules: PermissionRule[] = [];
  planError?: string;
  readonly planIssues: string[] = [];
  readonly #cache = new Map<string, "allow_once" | "reject_once">();
  #authorizationRevision?: number;
  #finished = false;
  #tail: Promise<unknown> = Promise.resolve();
  constructor(readonly options: PermissionManagerOptions) {}
  get label(): string { return permissionLabel(this.options.mode, this.options.fallback); }
  authorization(): AuthorizationSnapshot {
    return this.options.authorization?.() ?? { text: this.options.humanAuthorization, revision: 0, messageCount: this.options.humanAuthorization.trim() ? 1 : 0 };
  }
  async prepare(): Promise<void> {
    if (this.options.mode !== "preauth") return;
    this.options.onState("Planning permissions");
    const authorization = this.authorization(); this.#authorizationRevision = authorization.revision;
    this.rules = []; this.planIssues.length = 0; this.planError = undefined;
    try {
      if (!authorization.text.trim()) throw new Error("No direct user authorization is available");
      this.rules = await planPermissions(this.options.infer, { humanAuthorization: authorization.text, delegatedTask: this.options.task, cwd: this.options.cwd, prohibitions: this.options.deny }, this.options.signal, reason => this.planIssues.push(redactText(reason)));
      if (this.authorization().revision !== authorization.revision) { this.rules = []; this.planError = "User authorization changed during planning"; }
      else if (!this.rules.length && this.planIssues.length) this.planError = this.planIssues.join("; ");
      this.counts.whitelisted = this.rules.length;
    } catch (error) {
      if (this.options.signal.aborted) throw error;
      this.planError = redactText(error instanceof Error ? error.message : String(error));
    }
    this.plannedRules = this.rules.map(rule => ({ ...rule }));
    this.options.onChange?.();
  }
  request(request: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const work = this.#tail.then(() => this.#request(request));
    this.#tail = work.catch(() => {});
    return work;
  }
  async #request(request: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const options = this.options, startedAt = Date.now();
    if (this.#finished || options.signal.aborted || !options.isCurrent()) return cancelled;
    const authorization = this.authorization();
    const invalidated = this.#authorizationRevision !== undefined && this.#authorizationRevision !== authorization.revision;
    if (invalidated) { this.rules = []; this.#cache.clear(); this.counts.whitelisted = 0; this.planError = "User authorization changed; previous task grants invalidated"; }
    this.#authorizationRevision = authorization.revision;
    const current = () => !options.signal.aborted && options.isCurrent() && this.authorization().revision === authorization.revision;
    let op: Operation;
    try { op = await operation(request, options.cwd); }
    catch (error) { op = { kind: request.toolCall.kind ?? "other", paths: [], complete: false, issues: [redactText(error instanceof Error ? error.message : String(error))] }; }
    const hash = createHash("sha256").update(JSON.stringify({ kind: request.toolCall.kind, name: request.toolCall.name, rawInput: request.toolCall.rawInput, paths: op.paths, cwd: op.cwd, url: op.url })).digest("hex");
    const diagnostic: ApprovalDiagnostic = {
      fallback: options.fallback, operationComplete: op.complete, parseIssues: op.issues ?? [],
      inputKeys: request.toolCall.rawInput && typeof request.toolCall.rawInput === "object" ? Object.keys(request.toolCall.rawInput) : [],
      preauthorization: { outcome: options.mode !== "preauth" ? "not-applicable" : invalidated ? "invalidated" : this.planError ? "plan-failed" : "miss", rules: this.rules.length, rejectedRules: this.planIssues.length, ...(this.planError ? { reason: this.planError } : {}) },
      authorization: { messageCount: authorization.messageCount, chars: authorization.text.length, revision: authorization.revision }, durationMs: 0,
    };
    let source: ApprovalAudit["source"] = "user", reason = "Manual permission selection", decision = "ask_user";
    let response: acp.RequestPermissionResponse | undefined;
    let recorded = false;
    const reviewAttempts: ApprovalReviewAttempt[] = [];
    let reviewer: ApprovalReviewAttempt["reviewer"] | undefined;
    const select = (kind: acp.PermissionOptionKind): acp.RequestPermissionResponse | undefined => { const found = request.options.find(item => item.kind === kind); return found ? { outcome: { outcome: "selected", optionId: found.optionId } } : undefined; };
    const record = () => {
      diagnostic.durationMs = Date.now() - startedAt;
      const outcome = response?.outcome;
      const selected = outcome?.outcome === "selected" ? request.options.find(item => item.optionId === outcome.optionId) : undefined;
      decision = selected?.kind ?? (source === "deny" || decision === "reject_once" ? "reject_once" : "cancelled");
      if (selected?.kind.startsWith("allow")) { if (source === "whitelist" || source === "cache") this.counts.autoApproved++; if (source === "agent") this.counts.agentApproved++; }
      if (decision.startsWith("reject")) this.counts.rejected++;
      const scope = [...op.paths, ...(op.command ? ["command sha256:" + createHash("sha256").update(op.command).digest("hex")] : []), ...(op.url ? [new URL(op.url).origin] : [])];
      const entry: ApprovalAudit = { time: new Date().toISOString(), sessionId: request.sessionId, tool: request.toolCall.name ?? request.toolCall.toolCallId, kind: op.kind, scope, mode: options.mode, source, ...(reviewAttempts.length ? { reviewer, reviewAttempts } : {}), decision, reason: formatErrorData(redactText(reason)), ...(selected ? { optionId: selected.optionId } : {}), requestHash: hash, diagnostic };
      this.history.push(entry); recorded = true; options.onAudit?.(entry); options.onChange?.();
    };
    try {
      // Explicit denials precede all grants, including recognizable targets in incomplete payloads.
      for (const rule of options.deny) {
        const denyRule = rule.kind === "read" ? { ...rule, kind: "edit" as const } : rule;
        if (await matchesProhibition(denyRule, op, options.cwd)) { source = "deny"; reason = "Explicit task/user prohibition"; response = select("reject_once") ?? cancelled; break; }
      }
      if (!response && op.complete && this.#cache.has(hash)) { source = "cache"; decision = this.#cache.get(hash)!; reason = "Identical operation approved/rejected within this task"; response = select(decision as acp.PermissionOptionKind) ?? (decision === "reject_once" ? cancelled : undefined); }
      if (!response && options.mode === "preauth" && authorization.text.trim()) for (const rule of this.rules) {
        if (await matchesRule(rule, op, options.cwd, true)) { source = "whitelist"; reason = "Task preauthorization exact match"; diagnostic.preauthorization.outcome = "matched"; response = select("allow_once"); break; }
      }
      if (!response && !op.complete) reason = "Operation cannot be evaluated completely: " + (op.issues?.join("; ") || "missing operation arguments");
      else if (!response && !authorization.text.trim()) reason = "No direct user authorization is available; task descriptions cannot supply it";
      else if (!response && (options.mode === "agent" || options.mode === "preauth" && options.fallback === "agent")) {
        options.onState("Reviewing permission"); source = "agent";
        const stages: Array<{ reviewer: ApprovalReviewAttempt["reviewer"]; infer: JsonInference }> = [
          { reviewer: options.mainInfer ? "subagent" : "main", infer: options.infer },
          ...(options.managedInfer ? [{ reviewer: "pi-subagents" as const, infer: options.managedInfer }] : []),
          ...(options.mainInfer ? [{ reviewer: "main" as const, infer: options.mainInfer }] : []),
        ];
        for (const stage of stages) {
          if (!current()) break;
          reviewer = stage.reviewer; const reviewStarted = Date.now();
          let optionUnavailable = false;
          try {
            const judged = await review(stage.infer, {
              humanAuthorization: authorization.text, delegatedTask: options.task, cwd: options.cwd,
              prohibitions: options.deny, agentRequest: { ...request, toolCall: { ...request.toolCall, rawOutput: undefined, content: undefined } },
              operation: { ...op, exactInput: undefined }, history: this.history.slice(-32), previousReviews: [...reviewAttempts],
            }, options.signal);
            if (!current()) break;
            reason = judged.reason;
            if (!judged.requiresHuman && judged.decision !== "ask_user") {
              decision = judged.decision.startsWith("allow") ? "allow_once" : "reject_once";
              response = select(decision as acp.PermissionOptionKind);
              if (!response && decision === "reject_once") { response = cancelled; reason += "; no one-time reject option, request cancelled"; }
              if (!response) { optionUnavailable = true; reason += "; server provides no matching one-time allow option"; }
              if (response?.outcome.outcome === "selected" && judged.decision.endsWith("always")) this.#cache.set(hash, decision as "allow_once" | "reject_once");
            }
            reviewAttempts.push({ reviewer, outcome: response ? "decided" : "deferred", decision: judged.decision, reason: redactText(reason).slice(0, 600), durationMs: Date.now() - reviewStarted, ...(stage.infer.lastRun ? { inference: { ...stage.infer.lastRun } } : {}) });
          } catch (error) {
            if (!current()) break;
            reason = "Reviewer fallback: " + (error instanceof Error ? error.message : String(error));
            reviewAttempts.push({ reviewer, outcome: "failed", reason: redactText(reason).slice(0, 600), durationMs: Date.now() - reviewStarted, ...(stage.infer.lastRun ? { inference: { ...stage.infer.lastRun } } : {}) });
          }
          if (response || optionUnavailable) break;
        }
      } else if (!response && op.complete && authorization.text.trim()) reason = options.mode === "preauth" ? "No task preauthorization rule matched; configured fallback is manual" : "Selected permission mode requires manual approval";
      if (!current()) { reason = options.signal.aborted || !options.isCurrent() ? "Task cancelled while permission was pending" : "User authorization changed while permission was pending"; response = cancelled; }
      if (!response) {
        source = "user"; diagnostic.manualReason = reason; options.onState("Waiting for permission"); this.counts.manual++;
        if (options.ui.hasUI) options.onManualWait?.(true);
        try {
          response = await requestPermissionFromPi(request, options.ui, options.signal, current, [
            `Policy: ${this.label} · fallback ${options.fallback}`,
            "Automatic approval: " + redactText(reason).slice(0, 300),
            ...(reviewAttempts.length ? ["Review stages: " + reviewAttempts.map(attempt => `${attempt.reviewer} ${attempt.outcome}`).join(" → ")] : []),
            "Details: /agy permission history",
          ]);
        } finally { if (options.ui.hasUI) options.onManualWait?.(false); }
      }
      if (!current()) { response = cancelled; reason = "Task cancelled or user authorization changed while permission was pending"; }
      record(); return response;
    } finally {
      if (!recorded && !current()) { response = cancelled; reason = "Task cancelled or user authorization changed while permission was pending"; record(); }
      if (!options.signal.aborted && options.isCurrent()) options.onState("Running");
    }
  }
  finish(): void { this.#finished = true; this.#cache.clear(); this.rules = []; }
  dispose(): void { this.finish(); }
}
