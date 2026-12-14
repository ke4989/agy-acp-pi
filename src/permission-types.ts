export const permissionModes = ["default", "sandbox", "skip", "agent", "preauth"] as const;
export type PermissionMode = typeof permissionModes[number];
export type PermissionFallback = "manual" | "agent";
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
export const MAX_REVIEWER_TIMEOUT_MS = 2147483647;
export interface ReviewerSettings { type: "main" | "subagent"; provider?: string; model?: string; thinkingLevel?: ThinkingLevel; timeoutMs?: number; maxTokens?: number; retries?: number; }
export interface FileRule { kind: "read" | "edit"; path: string; recursive?: boolean; }
export interface CommandRule { kind: "execute"; command: string; cwd: string; }
export interface UrlRule { kind: "fetch"; url: string; }
export type PermissionRule = FileRule | CommandRule | UrlRule;
export interface PermissionSettings { mode?: PermissionMode; reviewer?: ReviewerSettings; preauthorize?: { fallback?: PermissionFallback; scope?: "task" }; audit?: { enabled?: boolean }; deny?: PermissionRule[]; }
export interface ApprovalDecision { decision: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "ask_user"; reason: string; requiresHuman: boolean; }
export interface InferenceDiagnostics { model?: string; thinking?: string; timeoutMs: number; maxTokens?: number; calls: number; durationMs: number; }
export interface ApprovalReviewAttempt { reviewer: "main" | "subagent" | "pi-subagents"; outcome: "decided" | "deferred" | "failed"; decision?: ApprovalDecision["decision"]; reason: string; durationMs?: number; inference?: InferenceDiagnostics; }
export interface PreauthorizationDiagnostic { outcome: "not-applicable" | "matched" | "miss" | "plan-failed" | "invalidated"; rules: number; rejectedRules: number; reason?: string; }
export interface ApprovalDiagnostic { fallback: PermissionFallback; operationComplete: boolean; parseIssues: string[]; inputKeys: string[]; preauthorization: PreauthorizationDiagnostic; authorization: { messageCount: number; chars: number; revision: number }; manualReason?: string; durationMs: number; }
export interface ApprovalAudit { reviewer?: ApprovalReviewAttempt["reviewer"]; reviewAttempts?: ApprovalReviewAttempt[]; time: string; sessionId: string; tool: string; kind: string; scope: string[]; mode: PermissionMode; source: "user" | "whitelist" | "agent" | "deny" | "cache"; decision: string; reason: string; optionId?: string; requestHash: string; diagnostic?: ApprovalDiagnostic; }
export interface ApprovalCounts { whitelisted: number; autoApproved: number; agentApproved: number; rejected: number; manual: number; }
export function permissionMode(value: string): PermissionMode {
  const mode = value === "preauthorize" ? "preauth" : value;
  if (!permissionModes.includes(mode as PermissionMode)) throw new Error(`Unknown permission mode: ${value}. Available: ${permissionModes.join(", ")}`);
  return mode as PermissionMode;
}
export function permissionLabel(mode: PermissionMode, fallback: PermissionFallback = "manual"): string {
  return { default: "Default", sandbox: "Sandbox", skip: "Skip Permissions", agent: "Agent Approval", preauth: fallback === "agent" ? "Preauthorize + Agent" : "Preauthorize" }[mode];
}
