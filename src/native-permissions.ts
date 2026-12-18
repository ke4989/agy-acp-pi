import { existsSync, readFileSync } from "node:fs";
import { canonicalPath, type Operation } from "./preauthorize.ts";
import type { PermissionRule } from "./permission-types.ts";
import { AcpAdapterError } from "./errors.ts";

export interface NativePermissions { allow?: string[]; ask?: string[]; deny?: string[]; }
export interface NativePolicySettings { toolPermission?: string; permissions?: NativePermissions; allowNonWorkspaceAccess?: boolean; enableTerminalSandbox?: boolean; }
/** Project only permission-related settings. Credentials, hooks and arbitrary settings are never copied. */
export function readNativePolicy(path: string): NativePolicySettings {
  if (!existsSync(path)) return {};
  try {
    const data = JSON.parse(readFileSync(path, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Settings must be an object");
    const result: NativePolicySettings = {};
    if (data.toolPermission !== undefined) { if (typeof data.toolPermission !== "string") throw new Error("toolPermission must be a string"); result.toolPermission = data.toolPermission; }
    for (const key of ["allowNonWorkspaceAccess", "enableTerminalSandbox"] as const) if (data[key] !== undefined) { if (typeof data[key] !== "boolean") throw new Error(`${key} must be boolean`); result[key] = data[key]; }
    if (data.permissions !== undefined) {
      if (!data.permissions || typeof data.permissions !== "object" || Array.isArray(data.permissions) || Object.keys(data.permissions).some(key => !["allow", "ask", "deny"].includes(key))) throw new Error("Invalid native permission lists");
      result.permissions = {};
      for (const key of ["allow", "ask", "deny"] as const) if (data.permissions[key] !== undefined) {
        if (!Array.isArray(data.permissions[key]) || data.permissions[key].some((rule: unknown) => typeof rule !== "string")) throw new Error("Native permission rules must be strings");
        result.permissions[key] = data.permissions[key];
      }
    }
    return result;
  } catch { throw new AcpAdapterError(`Could not read AGY's permission settings: ${path}. No task was started.`, undefined, { kind: "acp_configuration" }); }
}
export function mergedPermissions(...sources: NativePolicySettings[]): NativePermissions {
  return Object.fromEntries((["allow", "ask", "deny"] as const).map(key => [key, [...new Set(sources.flatMap(source => source.permissions?.[key] ?? []))]]));
}
/** Native categories that produce a callback for each operation kind. File prohibitions cover reads and edits because native writes also read. */
const opCategories: Record<string, string[]> = { read: ["read_file(*)"], edit: ["write_file(*)"], execute: ["command(*)", "unsandboxed(*)"], fetch: ["read_url(*)", "execute_url(*)", "download_url(*)"] };
/** Native auto-allow must not bypass exact client Deny rules. Ask only the affected categories. */
export function clientDenyRequests(rules: readonly PermissionRule[]): string[] {
  const kinds = new Set(rules.flatMap(rule => rule.kind === "read" || rule.kind === "edit" ? ["read", "edit"] : [rule.kind]));
  return [...new Set([...(rules.length ? ["mcp(*)"] : []), ...[...kinds].flatMap(kind => opCategories[kind] ?? [])])];
}
/** Explicit native Ask outranks client whitelists/caches. Unverifiable matching is reviewed conservatively. */
export async function matchesNativeAsk(rules: readonly string[], op: Operation, cwd: string): Promise<boolean> {
  for (const rule of rules) {
    const parsed = /^(\w+)\(([\s\S]*)\)$/.exec(rule);
    if (!parsed) return true;
    const action = parsed[1]!, target = parsed[2]!;
    if (action === "read_file" || action === "write_file") {
      // A write rule also governs reads of the same target, so both operations are treated as covered.
      if (op.kind !== "read" && op.kind !== "edit") continue;
      if (target === "*" || target.includes("*")) return true;
      try {
        const path = normalizeNativePath(await canonicalPath(target, cwd)).replace(/\/$/, "");
        if (op.paths.some(value => { const file = normalizeNativePath(value); return file === path || file.startsWith(path + "/"); })) return true;
      } catch { return true; }
    } else if (action === "command" || action === "unsandboxed") {
      if (op.kind !== "execute") continue;
      // Plain targets are prefixes and regex semantics are engine-specific, so both stay conservative.
      if (target === "*" || target.startsWith("regex:") || !op.command) return true;
      if (op.command.toLowerCase().startsWith(target.toLowerCase())) return true;
    } else if (action === "read_url" || action === "execute_url" || action === "download_url") {
      if (op.kind !== "fetch") continue;
      if (!op.url || target === "*" || /[:/*]/.test(target)) return true;
      try {
        const hostname = new URL(op.url).hostname.toLowerCase(), host = target.toLowerCase();
        if (hostname === host || hostname.endsWith("." + host)) return true;
      } catch { return true; }
    } else return true;
  }
  return false;
}
function normalizeNativePath(path: string): string {
  return process.platform === "win32" ? path.replace(/^[a-z]:/i, "").replaceAll("\\", "/").toLowerCase() : path;
}
