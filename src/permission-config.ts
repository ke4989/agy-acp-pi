import type { AgentConfig } from "./config.ts";
import { MAX_REVIEWER_TIMEOUT_MS, permissionMode, type ApprovalMethod, type NativePermissionMode, type PermissionSettings } from "./permission-types.ts";
import { validateRules } from "./preauthorize.ts";

export function validatePermissionSettings(value: unknown): PermissionSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("permission must be an object");
  const data = value as Record<string, unknown>;
  const unknown = Object.keys(data).find(key => !["mode", "approvalMethod", "reviewer", "preauthorize", "audit", "deny"].includes(key));
  if (unknown) throw new Error(`Unknown permission setting: ${unknown}`);
  // Structure only: unsupported mode/method values stay readable so the panel can ask for one explicit re-selection.
  if (data.mode !== undefined && (typeof data.mode !== "string" || !data.mode.trim())) throw new Error("permission.mode must be a nonblank string");
  if (data.approvalMethod !== undefined && typeof data.approvalMethod !== "string") throw new Error("permission.approvalMethod must be a string");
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
    if (Object.keys(plan).some(key => !["fallback", "scope"].includes(key)) || plan.fallback !== undefined && typeof plan.fallback !== "string" || plan.scope !== undefined && plan.scope !== "task") throw new Error("preauthorize supports a legacy fallback string and scope task only");
  }
  if (data.audit !== undefined && (!data.audit || typeof data.audit !== "object" || Array.isArray(data.audit) || Object.keys(data.audit).some(key => key !== "enabled") || "enabled" in data.audit && typeof data.audit.enabled !== "boolean")) throw new Error("audit accepts enabled:boolean only");
  return data as PermissionSettings;
}
export function permissionLaunch(config: AgentConfig, mode: NativePermissionMode, platform = process.platform, osRelease = ""): AgentConfig {
  const args = [...config.args];
  if (args.some(arg => arg.startsWith("--dangerously-skip-permissions"))) throw new Error("Remove the legacy skip-permissions override from PI_ACP_ARGS; select Always Proceed explicitly instead. No permission mode was changed.");
  if (mode === "sandbox") {
    if (!args.includes("--sandbox")) args.push("--sandbox");
  }
  if (mode !== "sandbox" && args.some(arg => /^--sandbox(?:=|$)/.test(arg))) throw new Error("PI_ACP_ARGS requests Sandbox; remove that override before choosing another permission mode.");
  return { ...config, args };
}
type DirectAuthorization = string | readonly string[];

const modeTerms = { "always-proceed": "\\balways[\\s-]+proceed\\b(?:\\s+mode)?|始终执行(?:模式)?|自动执行模式", "request-review": "\\brequest[\\s-]+review\\b(?:\\s+mode)?|请求审查(?:模式)?|请求审批模式", strict: "\\bstrict\\b(?:\\s+mode|模式)?|严格(?:权限)?模式|(?:总是|始终|每次|一律)(?:询问|询问审批)(?:的)?(?:权限)?模式|(?:总是|始终|每次)询问|\\balways[\\s-]+ask\\b(?:\\s+(?:permission\\s+)?mode)?|\\bask[\\s-]+every[\\s-]+time\\b", sandbox: "\\bsandbox\\b|沙箱", preauth: "预授权|白名单|预先授权|\\bpreauth(?:orize)?\\b" };
const methodTerms = { agent: "\\bagent\\s*(?:approval\\b(?:\\s+mode)?|审批(?:模式)?)|automatic\\s+approval\\b|自动审批|智能审批|由你[^。；！？\\n]*审批", manual: "(?:approval\\s+method|审批方式)\\s*(?::|=|为)?\\s*manual|manual\\s+approval|人工审批|手动审批" };
// Legacy wording stays relevant for "latest permission-related input" without authorizing anything.
const legacyTerms = "\\bagent\\b|\\bskip\\b|跳过|默认权限|默认模式|AGY\\s*(?:默认|原)(?:权限)?规则|\\bdefault\\b";
const directiveStart = "(?:^[ \\t]*|[。;；！!，,][ \\t]*)";
const denial = "(?:\\b(?:not|never|avoid|without|cancel|disable|stop|don['’]t|can['’]t|cannot|won['’]t|shouldn['’]t|mustn['’]t|no\\s+longer)\\b|不要|不允许|禁止|避免|不能|不得|取消|撤销|停止|别|不再)";
const modeEnd = "(?=[ \\t]*(?:$|[，。；！？]|[.!?;,](?:\\s|$)|(?:for|to|and|with|then)[ \\t]+|[+＋][ \\t]*|(?:直接|执行|完成|运行|处理|读取|写入)))";
const selectionVerb = directiveStart + "(?:(?:please|for\\s+this\\s+task)\\s+|(?:本次|这次|请|现在|我(?:想|要|希望)(?:你)?))?(?:(?:use|choose|select|enable|set|switch\\s+to)\\s+|(?:使用|选择|开启|启用|采用|指定|切换到?|设为|改为)\\s*)(?:AGY\\s+)?";
const permissionVocabulary = new RegExp(Object.values(modeTerms).join("|") + "|" + methodTerms.agent + "|" + methodTerms.manual + "|" + legacyTerms + "|权限|审批|沿用|继承|\\binherit\\b|permission|approval|(?:saved|current|existing|configured|default)\\s+(?:mode|settings)|" + denial + "[^\\n.,，。]{0,64}(?:\\b(?:agent|manual)\\b|人工|手动)", "i");
export function permissionRelated(text: string): boolean { return permissionVocabulary.test(text); }
export function permissionInput(input: DirectAuthorization): string {
  const text = (typeof input === "string" ? input : [...input].reverse().find(text => permissionVocabulary.test(text)) ?? "").trim();
  // Quoted reports and examples cannot grant a mode or method, even when they contain a directive on another line.
  return /```|(?:AGY|agent|tool|error|log)\s+(?:says?|said|asks?|asked|mentions?|suggests?|reported|replied|returned)\b|\b(?:example|quote|quoted)\s*:|(?:日志|错误|工具|模型|示例|例如|引用)[^\n。；，,]{0,12}[:：]/i.test(text) ? "" : text;
}
function unquotedSelection(text: string): string {
  // A marker preserves adjacency: removing [] from sandbox["enabled"] would invent a valid token ending.
  return text.replace(/\{[\s\S]*\}|\[[\s\S]*\]|"(?:\\.|[^"\\])*"|(?<!\w)'[^']*'|“[^”]*”|‘[^’]*’|`[^`]*`/g, "\uFFFC");
}
function denied(terms: string, text: string): boolean {
  return new RegExp(denial + `[^\\n.!?;，,。；！？]{0,64}(?:${terms})`, "i").test(text);
}
/** Count decoded key tokens, including escaped spellings and nested copies, which are conservatively rejected. */
function keyCount(text: string, fieldName: string): number {
  return [...text.matchAll(/"(?:\\.|[^"\\])*"/g)].filter(token => { try { return JSON.parse(token[0]) === fieldName && /^\s*:/.test(text.slice((token.index ?? 0) + token[0].length)); } catch { return false; } }).length;
}
function literalSelection(fieldName: string, value: string, text: string): boolean {
  if (/^[\[{]/.test(text)) {
    try { const selection = parseSelectionControls(text); const selected = selection[fieldName as keyof typeof selection]; return keyCount(text, fieldName) === 1 && (fieldName === "permissionMode" ? permissionMode(selected, "task") === value : selected === value); }
    catch { return false; }
  }
  const field = `["']?${fieldName}["']?\\s*[:=]\\s*["']?${value}["']?${modeEnd}`;
  return new RegExp(`^\\s*${field}|${selectionVerb}${field}`, "i").test(unquotedSelection(text));
}
/** A policy override needs an affirmative selection of that canonical policy from direct user input. */
export function explicitModeAllowed(mode: NativePermissionMode, input: DirectAuthorization): boolean {
  const text = permissionInput(input);
  if (denied(modeTerms[mode], text)) return false;
  if (literalSelection("permissionMode", mode, text)) return true;
  if (/^[\[{]/.test(text)) return false;
  const selection = unquotedSelection(text);
  const selected = Object.entries(modeTerms).filter(([, terms]) => new RegExp(selectionVerb + `(?:${terms})${modeEnd}`, "i").test(selection));
  return selected.length === 1 && selected[0]![0] === mode;
}
/** An explicit prohibition against the resolved canonical policy. */
export function policyProhibited(mode: NativePermissionMode, input: DirectAuthorization): boolean {
  return denied(modeTerms[mode], permissionInput(input));
}
/** An approval-method override needs an affirmative method selection; policy wording never grants a method. */
export function explicitApprovalMethodAllowed(method: ApprovalMethod, input: DirectAuthorization): boolean {
  const text = permissionInput(input);
  if (denied(method === "agent" ? "agent|自动审批|智能审批|automatic\\s+approval" : "manual|人工|手动", text)) return false;
  if (literalSelection("approvalMethod", method, text)) return true;
  if (/^[\[{]/.test(text)) return false;
  const selection = unquotedSelection(text);
  const combined = selectionVerb + `(?:${Object.values(modeTerms).join("|")})\\s*(?:with\\s+|and\\s+|[+＋]\\s*|并(?:使用)?|加)${method === "manual" ? "(?:manual|人工审批|手动审批)" : "(?:agent|自动审批|智能审批)"}${modeEnd}`;
  if (new RegExp(combined, "i").test(selection)) return true;
  if (method === "agent" && (new RegExp("^(?:使用|沿用|继承|use|keep)[^\\n.!?;。；！？]{0,64}(?:加|并使用|并启用|with|plus)\\s*agent\\s*(?:审批(?:模式)?|approval\\b(?:\\s+mode)?)" + modeEnd, "i").test(selection) || /^(?:本次|请)?(?:权限)?由你(?:自动|智能)?审批/.test(selection))) return true;
  return new RegExp(selectionVerb + `(?:${methodTerms[method]})${modeEnd}`, "i").test(selection);
}
/** Validate JSON selection controls, including command JSON, for duplicate decoded keys. */
export function parseSelectionControls(text: string): { permissionMode?: string; approvalMethod?: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("The JSON arguments are not valid JSON."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The JSON arguments must be a JSON object.");
  const selection = parsed as Record<string, unknown>;
  for (const field of ["permissionMode", "approvalMethod"]) {
    if (keyCount(text, field) > 1) throw new Error(`${field} appears more than once in the JSON arguments; provide it exactly once.`);
    if (selection[field] !== undefined && typeof selection[field] !== "string") throw new Error(`${field} must be a string`);
  }
  return { permissionMode: selection.permissionMode as string | undefined, approvalMethod: selection.approvalMethod as string | undefined };
}
