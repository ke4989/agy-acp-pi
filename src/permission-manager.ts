import { createHash } from "node:crypto";
import type * as acp from "@agentclientprotocol/sdk";
import { requestPermissionFromPi, type PermissionContext } from "./permissions.ts";
import { formatErrorData } from "./errors.ts";
import { redactText } from "./redact.ts";
import { review, type JsonInference } from "./reviewer.ts";
import { matchesProhibition, matchesRule, operation, planPermissions, type Operation } from "./preauthorize.ts";
import { permissionLabel, type ApprovalAudit, type ApprovalReviewAttempt, type ApprovalCounts, type PermissionFallback, type PermissionMode, type PermissionRule } from "./permission-types.ts";

const cancelled: acp.RequestPermissionResponse = { outcome: { outcome: "cancelled" } };
export interface PermissionManagerOptions {
  mode: PermissionMode; fallback: PermissionFallback; humanAuthorization: string; task: string; cwd: string;
  deny: PermissionRule[]; infer: JsonInference; managedInfer?: JsonInference; mainInfer?: JsonInference; signal: AbortSignal; isCurrent: () => boolean; ui: PermissionContext;
  onState: (state: "Reviewing permission" | "Waiting for permission" | "Planning permissions" | "Running") => void;
  onChange?: () => void;
  onAudit?: (entry: ApprovalAudit) => void;
}
export class PermissionManager {
  readonly history: ApprovalAudit[] = [];
  readonly counts: ApprovalCounts = { whitelisted: 0, autoApproved: 0, agentApproved: 0, rejected: 0, manual: 0 };
  rules: PermissionRule[] = [];
  readonly #cache = new Map<string, "allow_once" | "reject_once">();
  #tail: Promise<unknown> = Promise.resolve();
  constructor(readonly options: PermissionManagerOptions) {}
  get label(): string { return permissionLabel(this.options.mode, this.options.fallback); }
  async prepare(): Promise<void> {
    if (this.options.mode !== "preauth") return;
    this.options.onState("Planning permissions");
    try {
      this.rules = await planPermissions(this.options.infer, { humanAuthorization: this.options.humanAuthorization, delegatedTask: this.options.task, cwd: this.options.cwd, prohibitions: this.options.deny }, this.options.signal);
      this.counts.whitelisted = this.rules.length;
    } catch (error) {
      if (this.options.signal.aborted) throw error;
      // No broad fallback rule: runtime permissions follow the configured fallback.
      this.planError = error instanceof Error ? error.message : String(error);
    }
    this.options.onChange?.();
  }
  planError?: string;
  request(request: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const work = this.#tail.then(() => this.#request(request));
    this.#tail = work.catch(() => {});
    return work;
  }
  async #request(request: acp.RequestPermissionRequest): Promise<acp.RequestPermissionResponse> {
    const options = this.options;
    if (options.signal.aborted || !options.isCurrent()) return cancelled;
    let op: Operation;
    try { op = await operation(request, options.cwd); } catch { op = { kind: request.toolCall.kind ?? "other", paths: [], complete: false }; }
    const hash = createHash("sha256").update(JSON.stringify({ kind: request.toolCall.kind, name: request.toolCall.name, rawInput: request.toolCall.rawInput, paths: op.paths, cwd: op.cwd, url: op.url })).digest("hex");
    let source: ApprovalAudit["source"] = "user", reason = "Manual permission selection", decision: string = "ask_user";
    let response: acp.RequestPermissionResponse | undefined;
    let recorded = false;
    const reviewAttempts: ApprovalReviewAttempt[] = [];
    let reviewer: ApprovalReviewAttempt["reviewer"] | undefined;
    const select = (kind: acp.PermissionOptionKind): acp.RequestPermissionResponse | undefined => { const found = request.options.find(item => item.kind === kind); return found ? { outcome: { outcome: "selected", optionId: found.optionId } } : undefined; };
    try {
      // Explicit user-configured denials always precede cache, planning and model decisions.
      for (const rule of options.deny) {
        const denyRule = rule.kind === "read" ? { ...rule, kind: "edit" as const } : rule;
        if (await matchesProhibition(denyRule, op, options.cwd)) { source = "deny"; reason = "Explicit task/user prohibition"; decision = "reject_once"; response = select("reject_once") ?? cancelled; break; }
      }
      if (!response && op.complete && this.#cache.has(hash)) { source = "cache"; decision = this.#cache.get(hash)!; reason = "Identical operation approved/rejected within this task"; response = select(decision as acp.PermissionOptionKind); }
      if (!response && options.mode === "preauth") for (const rule of this.rules) {
        if (await matchesRule(rule, op, options.cwd, true)) { source = "whitelist"; reason = "Task preauthorization exact match"; decision = "allow_once"; response = select("allow_once"); break; }
      }
      if (!response && (options.mode === "agent" || options.mode === "preauth" && options.fallback === "agent")) {
        options.onState("Reviewing permission");
        source = "agent";
        const stages: Array<{ reviewer: ApprovalReviewAttempt["reviewer"]; infer: JsonInference }> = [
          { reviewer: options.mainInfer ? "subagent" : "main", infer: options.infer },
          ...(options.managedInfer ? [{ reviewer: "pi-subagents" as const, infer: options.managedInfer }] : []),
          ...(options.mainInfer ? [{ reviewer: "main" as const, infer: options.mainInfer }] : []),
        ];
        for (const stage of stages) {
          if (options.signal.aborted || !options.isCurrent()) return cancelled;
          reviewer = stage.reviewer;
          try {
            const judged = await review(stage.infer, {
              humanAuthorization: options.humanAuthorization, delegatedTask: options.task, cwd: options.cwd,
              prohibitions: options.deny, agentRequest: { ...request, toolCall: { ...request.toolCall, rawOutput: undefined } },
              operation: op, history: this.history.slice(-32), previousReviews: [...reviewAttempts],
            }, options.signal);
            if (options.signal.aborted || !options.isCurrent()) return cancelled;
            reason = judged.reason;
            if (!judged.requiresHuman && judged.decision !== "ask_user" && op.complete) {
              // Always scopes stay task-local and exact; use server one-time options.
              decision = judged.decision.startsWith("allow") ? "allow_once" : "reject_once";
              response = select(decision as acp.PermissionOptionKind);
              if (!response && decision === "reject_once") { response = cancelled; reason += "; no one-time reject option, request cancelled"; }
              if (response?.outcome.outcome === "selected" && judged.decision.endsWith("always")) this.#cache.set(hash, decision as "allow_once" | "reject_once");
            }
            if (!response && !op.complete) reason += "; operation details are incomplete";
            else if (!response && !judged.requiresHuman && judged.decision !== "ask_user") reason += "; no matching one-time server option";
            reviewAttempts.push({ reviewer, outcome: response ? "decided" : "deferred", decision: judged.decision, reason: redactText(reason).slice(0, 600) });
          } catch (error) {
            if (options.signal.aborted || !options.isCurrent()) return cancelled;
            reason = "Reviewer fallback: " + (error instanceof Error ? error.message : String(error));
            reviewAttempts.push({ reviewer, outcome: "failed", reason: redactText(reason).slice(0, 600) });
          }
          if (response) break;
        }
      }
      if (options.signal.aborted || !options.isCurrent()) return cancelled;
      if (!response) { source = "user"; options.onState("Waiting for permission"); this.counts.manual++; response = await requestPermissionFromPi(request, options.ui, options.signal, options.isCurrent); }
      if (options.signal.aborted || !options.isCurrent()) response = cancelled;
      const outcome = response.outcome;
      const selected = outcome.outcome === "selected" ? request.options.find(item => item.optionId === outcome.optionId) : undefined;
      decision = selected?.kind ?? "cancelled";
      if (selected?.kind.startsWith("allow")) { if (source === "whitelist" || source === "cache") this.counts.autoApproved++; if (source === "agent") this.counts.agentApproved++; }
      if (selected?.kind.startsWith("reject")) this.counts.rejected++;
      const scope = [...op.paths, ...(op.command ? ["command sha256:" + createHash("sha256").update(op.command).digest("hex")] : []), ...(op.url ? [new URL(op.url).origin] : [])];
      this.history.push({ time: new Date().toISOString(), sessionId: request.sessionId, tool: request.toolCall.name ?? request.toolCall.toolCallId, kind: op.kind, scope, mode: options.mode, source, ...(reviewAttempts.length ? { reviewer, reviewAttempts } : {}), decision, reason: formatErrorData(redactText(reason)), ...(selected ? { optionId: selected.optionId } : {}), requestHash: hash });
      recorded = true;
      options.onAudit?.(this.history[this.history.length - 1]!);
      options.onChange?.();
      return response;
    } finally {
      if (!recorded && (options.signal.aborted || !options.isCurrent())) {
        const entry: ApprovalAudit = { time: new Date().toISOString(), sessionId: request.sessionId, tool: request.toolCall.name ?? request.toolCall.toolCallId, kind: op.kind, scope: op.paths, mode: options.mode, source, ...(reviewer ? { reviewer, reviewAttempts } : {}), decision: "cancelled", reason: "Task cancelled while permission was pending", requestHash: hash };
        this.history.push(entry); options.onAudit?.(entry); options.onChange?.();
      }
      if (!options.signal.aborted && options.isCurrent()) options.onState("Running");
    }
  }
  finish(): void { this.#cache.clear(); }
  dispose(): void { this.finish(); this.rules = []; }
}
