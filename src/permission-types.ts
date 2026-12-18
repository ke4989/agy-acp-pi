export const permissionModes = ["always-proceed", "request-review", "strict", "preauth", "sandbox"] as const;
export type NativePermissionMode = typeof permissionModes[number];
export type PermissionMode = NativePermissionMode;
export type ApprovalMethod = "manual" | "agent";
export interface ResolvedPermission { mode: NativePermissionMode; approvalMethod: ApprovalMethod; }
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
export const MAX_REVIEWER_TIMEOUT_MS = 2147483647;
export interface ReviewerSettings { type: "main" | "subagent"; provider?: string; model?: string; thinkingLevel?: ThinkingLevel; timeoutMs?: number; maxTokens?: number; retries?: number; }
export interface FileRule { kind: "read" | "edit"; path: string; recursive?: boolean; }
export interface CommandRule { kind: "execute"; command: string; cwd: string; }
export interface UrlRule { kind: "fetch"; url: string; }
export type PermissionRule = FileRule | CommandRule | UrlRule;
export interface PermissionSettings { mode?: PermissionMode; approvalMethod?: ApprovalMethod; reviewer?: ReviewerSettings; preauthorize?: { fallback?: ApprovalMethod; scope?: "task" }; audit?: { enabled?: boolean }; deny?: PermissionRule[]; }
export interface ApprovalDecision { decision: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "ask_user"; reason: string; requiresHuman: boolean; }
export interface InferenceDiagnostics { model?: string; thinking?: string; timeoutMs: number; maxTokens?: number; calls: number; durationMs: number; }
export interface ApprovalReviewAttempt { reviewer: "main" | "subagent" | "pi-subagents"; outcome: "decided" | "deferred" | "failed"; decision?: ApprovalDecision["decision"]; reason: string; durationMs?: number; inference?: InferenceDiagnostics; }
export interface PreauthorizationDiagnostic { outcome: "not-applicable" | "matched" | "miss" | "plan-failed" | "invalidated"; rules: number; rejectedRules: number; reason?: string; }
export interface ApprovalDiagnostic { nativeAsk?: boolean; approvalMethod: ApprovalMethod; operationComplete: boolean; parseIssues: string[]; inputKeys: string[]; preauthorization: PreauthorizationDiagnostic; authorization: { messageCount: number; chars: number; revision: number }; manualReason?: string; durationMs: number; }
export interface ApprovalAudit { reviewer?: ApprovalReviewAttempt["reviewer"]; reviewAttempts?: ApprovalReviewAttempt[]; time: string; sessionId: string; tool: string; kind: string; scope: string[]; mode: PermissionMode; source: "user" | "whitelist" | "agent" | "deny" | "cache"; decision: string; reason: string; optionId?: string; requestHash: string; diagnostic?: ApprovalDiagnostic; }
export interface ApprovalCounts { whitelisted: number; autoApproved: number; agentApproved: number; rejected: number; manual: number; }
export interface PermissionPreview { mode?: NativePermissionMode; approvalMethod?: ApprovalMethod; problem?: string; }

const MODES = "Always Proceed (always-proceed), Request Review (request-review), Strict (strict), Preauthorize (preauth) or Sandbox (sandbox)";
const METHODS = "Manual (manual) or Agent (agent)";
const CHOOSE = `Choose a Permission Mode and an Approval Method once: open /agy > Permission Settings, or run /agy permission <always-proceed|request-review|strict|preauth|sandbox> and /agy permission method <manual|agent>. The choice is saved.`;
const describe = (value: unknown) => value === undefined || value === null || value === "" ? "unset" : JSON.stringify(value);
const isUnset = (value: unknown) => value === undefined || value === null || value === "";
/** Only the five canonical policies resolve; preauthorize is a spelling alias. Legacy values require one explicit re-selection. */
export function permissionMode(value: unknown, source: "saved" | "task" | "command" = "saved"): NativePermissionMode {
  const mode = value === "preauthorize" ? "preauth" : value;
  if (typeof mode === "string" && (permissionModes as readonly string[]).includes(mode)) return mode as NativePermissionMode;
  if (source === "task") throw new Error(`permissionMode ${describe(value)} is not a supported policy. Pass ${MODES}, or omit permissionMode to inherit the saved Permission Mode. Legacy default, skip and agent values are not migrated. No AGY task was started.`);
  if (source === "command") throw new Error(`Permission Mode ${describe(value)} is not a supported policy. Use /agy permission <always-proceed|request-review|strict|preauth|sandbox>. Nothing was saved.`);
  if (isUnset(value)) throw new Error(`Permission Mode is not set. ${CHOOSE} No AGY task was started.`);
  throw new Error(`Saved Permission Mode ${describe(value)} is not a supported policy and cannot be migrated without changing permission behavior. ${CHOOSE} No AGY task was started.`);
}
export function permissionLabel(mode: PermissionMode | undefined): string {
  return mode ? { "always-proceed": "Always Proceed", "request-review": "Request Review", strict: "Strict", preauth: "Preauthorize", sandbox: "Sandbox" }[mode] : "Not set — choose a Permission Mode";
}
export function approvalMethod(value: unknown, source: "saved" | "task" | "command" = "saved"): ApprovalMethod {
  if (value === "manual" || value === "agent") return value;
  if (source === "task") throw new Error(`approvalMethod ${describe(value)} is not supported. Pass ${METHODS}, or omit approvalMethod to inherit the saved Approval Method. No AGY task was started.`);
  if (source === "command") throw new Error(`Approval Method ${describe(value)} is not supported. Use /agy permission method <manual|agent>. Nothing was saved.`);
  if (isUnset(value)) throw new Error(`Approval Method is not set. ${CHOOSE} No AGY task was started.`);
  throw new Error(`Saved Approval Method ${describe(value)} is not supported. ${CHOOSE} No AGY task was started.`);
}
/** The legacy preauthorize.fallback stays the saved method for Preauthorize when approvalMethod is absent. */
export function savedApprovalMethod(saved: PermissionSettings = {}): ApprovalMethod | undefined {
  if (saved.approvalMethod !== undefined) return approvalMethod(saved.approvalMethod);
  if ((saved.mode === "preauth" || (saved.mode as string) === "preauthorize") && saved.preauthorize?.fallback !== undefined) return approvalMethod(saved.preauthorize.fallback);
  return undefined;
}
/** Saved configuration resolves to one canonical policy and one independent method; task overrides replace only what they name. Both must be explicit. */
export function resolvePermission(saved: PermissionSettings = {}, task: { permissionMode?: string; approvalMethod?: string } = {}): ResolvedPermission {
  const mode = permissionMode(task.permissionMode ?? saved.mode, task.permissionMode === undefined ? "saved" : "task");
  const method = task.approvalMethod ?? savedApprovalMethod(saved);
  if (method === undefined) throw new Error(`Approval Method is not set. ${CHOOSE} No AGY task was started.`);
  return { mode, approvalMethod: approvalMethod(method, task.approvalMethod === undefined ? "saved" : "task") };
}
/** Read-only view for settings pages: each field stays visible even when the other needs a choice. */
export function permissionPreview(saved: PermissionSettings = {}): PermissionPreview {
  const preview: PermissionPreview = {};
  try { preview.mode = permissionMode(saved.mode); } catch (error) { preview.problem = error instanceof Error ? error.message : String(error); }
  try { preview.approvalMethod = savedApprovalMethod(saved); } catch (error) { preview.problem ??= error instanceof Error ? error.message : String(error); }
  if (!preview.problem && preview.approvalMethod === undefined) preview.problem = `Approval Method is not set. ${CHOOSE} No AGY task was started.`;
  return preview;
}
/** Persist an explicit user choice as canonical fields; the legacy preauthorize fallback is folded into approvalMethod. */
export function permissionChoice(current: PermissionSettings = {}, choice: { mode?: NativePermissionMode; approvalMethod?: ApprovalMethod }): PermissionSettings {
  const { preauthorize: _legacy, ...rest } = current;
  const method = choice.approvalMethod ?? permissionPreview(current).approvalMethod;
  return { ...rest, ...(choice.mode ? { mode: choice.mode } : {}), ...(method ? { approvalMethod: method } : {}) };
}
