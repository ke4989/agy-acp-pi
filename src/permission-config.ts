import type { AgentConfig } from "./config.ts";
import { MAX_REVIEWER_TIMEOUT_MS, permissionMode, type PermissionMode, type PermissionSettings } from "./permission-types.ts";
import { validateRules } from "./preauthorize.ts";

export function validatePermissionSettings(value: unknown): PermissionSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("permission must be an object");
  const data = value as Record<string, unknown>;
  if (Object.keys(data).some(key => !["mode", "reviewer", "preauthorize", "audit", "deny"].includes(key))) throw new Error("Unknown permission config field");
  if (data.mode !== undefined) permissionMode(String(data.mode));
  if (data.deny !== undefined) validateRules(data.deny);
  if (data.reviewer !== undefined) {
    if (!data.reviewer || typeof data.reviewer !== "object" || Array.isArray(data.reviewer)) throw new Error("reviewer must be an object");
    const reviewer = data.reviewer as Record<string, unknown>;
    if (!["main", "subagent"].includes(String(reviewer.type))) throw new Error("Reviewer type must be main or subagent");
    if (Object.keys(reviewer).some(key => !["type", "provider", "model", "thinkingLevel", "timeoutMs", "maxTokens", "retries"].includes(key))) throw new Error("Unknown reviewer config field");
    for (const key of ["provider", "model"]) if (reviewer[key] !== undefined && (typeof reviewer[key] !== "string" || !reviewer[key].trim())) throw new Error(`Reviewer ${key} must be a string`);
    if (Boolean(reviewer.provider) !== Boolean(reviewer.model)) throw new Error("Reviewer provider/model must be specified together");
    if (reviewer.thinkingLevel !== undefined && !["off", "minimal", "low", "medium", "high", "xhigh"].includes(String(reviewer.thinkingLevel))) throw new Error("Invalid reviewer thinkingLevel");
    if (reviewer.timeoutMs !== undefined && (typeof reviewer.timeoutMs !== "number" || reviewer.timeoutMs < 1000 || reviewer.timeoutMs > MAX_REVIEWER_TIMEOUT_MS || !Number.isInteger(reviewer.timeoutMs))) throw new Error(`Reviewer timeoutMs must be an integer from 1000 to ${MAX_REVIEWER_TIMEOUT_MS}`);
    if (reviewer.maxTokens !== undefined && (typeof reviewer.maxTokens !== "number" || !Number.isInteger(reviewer.maxTokens) || reviewer.maxTokens < 256 || reviewer.maxTokens > 32768)) throw new Error("Reviewer maxTokens must be an integer from 256 to 32768");
    if (reviewer.retries !== undefined && reviewer.retries !== 0 && reviewer.retries !== 1) throw new Error("Reviewer retries must be 0 or 1");
  }
  if (data.preauthorize !== undefined) {
    if (!data.preauthorize || typeof data.preauthorize !== "object" || Array.isArray(data.preauthorize)) throw new Error("preauthorize must be an object");
    const plan = data.preauthorize as Record<string, unknown>;
    if (Object.keys(plan).some(key => !["fallback", "scope"].includes(key)) || plan.fallback !== undefined && !["manual", "agent"].includes(String(plan.fallback)) || plan.scope !== undefined && plan.scope !== "task") throw new Error("preauthorize supports fallback manual/agent and scope task only");
  }
  if (data.audit !== undefined && (!data.audit || typeof data.audit !== "object" || Array.isArray(data.audit) || Object.keys(data.audit).some(key => key !== "enabled") || "enabled" in data.audit && typeof data.audit.enabled !== "boolean")) throw new Error("audit accepts enabled:boolean only");
  return data as PermissionSettings;
}
export function permissionLaunch(config: AgentConfig, mode: PermissionMode): AgentConfig {
  const args = [...config.args];
  if (mode !== "skip" && args.some(arg => arg.startsWith("--dangerously-skip-permissions"))) throw new Error("PI_ACP_ARGS contains skip permissions; explicitly choose skip or remove that flag before using another mode");
  if (mode === "skip" && !args.includes("--dangerously-skip-permissions")) args.push("--dangerously-skip-permissions");
  if (mode === "sandbox") {
    // The official AGY launcher checks the installed CLI and OS sandbox capability.
    if (!args.includes("--sandbox")) args.push("--sandbox");
  }
  return { ...config, args };
}
export function explicitModeAllowed(mode: PermissionMode, humanAuthorization: string): boolean {
  if (mode === "default") return true;
  const terms = { sandbox: "sandbox|沙箱", skip: "skip|跳过(?:权限)?审批|跳过权限", agent: "自动审批|智能审批|agent\\s+approval|由你.*审批", preauth: "预授权|白名单|预先授权|preauth(?:orize)?" }[mode];
  const negation = new RegExp(`(?:\\b(?:not|never|avoid|without)\\b[^\\n.!?;]{0,64}|(?:不要|不允许|禁止|避免|不能|不得)[^\\n。；！？]{0,24})(?:${terms})`, "i");
  if (negation.test(humanAuthorization)) return false;
  if (mode === "skip") return /\b(?:use|choose|select|enable)\s+(?:permission\s+mode\s+)?["']?skip\b|\bpermissionMode["']?\s*[:=]\s*["']?skip\b|(?:使用|选择|开启|启用|采用|设为|改为)\s*(?:agy\s*)?(?:skip|跳过(?:权限)?审批|跳过权限)|(?:请|本次|直接)跳过(?:权限)?审批|跳过(?:权限)?审批(?:直接|执行|完成|运行)/i.test(humanAuthorization);
  return new RegExp(terms, "i").test(humanAuthorization);
}
