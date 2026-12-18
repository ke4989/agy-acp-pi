import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { AgentConfig } from "./config.ts";
import { normalize, splitRequest } from "./session-config.ts";
import type { PermissionSettings } from "./permission-types.ts";
import { validatePermissionSettings } from "./permission-config.ts";
import type { UsagePreferences } from "./usage.ts";

export interface UiPreferences { widget?: boolean; status?: boolean; model?: boolean; proxy?: boolean; permission?: boolean; quota?: boolean; resetCountdown?: boolean; elapsed?: boolean; approvalCounts?: boolean; collapseOutput?: boolean; statusPlacement?: "footer" | "aboveEditor"; taskPlacement?: "aboveEditor" | "belowEditor"; taskMaxRows?: number; taskKeepRecent?: boolean; }
export interface Settings { command?: string; inheritPiAcpEnv?: boolean; proxy?: string; model?: string; effort?: string; proxyPort?: number; ui?: UiPreferences; timeoutMs?: number; permission?: PermissionSettings; usage?: UsagePreferences; }
export const DEFAULT_STATUS_PLACEMENT = "footer";
export const DEFAULT_TASK_PLACEMENT = "aboveEditor";
export const DEFAULT_TASK_TIMEOUT_MS = 0;
export const MAX_TASK_TIMEOUT_MS = 2147483647;
export function taskTimeoutMs(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || (value !== 0 && value < 1000) || value > MAX_TASK_TIMEOUT_MS) throw new Error("Task timeoutMs must be 0 (unlimited) or an integer from 1000 to 2147483647 (milliseconds)");
  return value;
}
export function taskTimeoutMinutes(value: string): number {
  const ms = Number(value) * 60000;
  if (!value.trim() || !Number.isFinite(ms) || ms < 0 || (ms > 0 && ms < 1000)) throw new Error("Task minutes must be 0 (unlimited) or at least 1 second");
  return taskTimeoutMs(Math.round(ms));
}
export function taskTimeoutLabel(value: number): string { return value === 0 ? "Unlimited" : value % 60000 === 0 ? `${value / 60000} min` : `${value / 1000} s`; }
export function taskElapsedLabel(durationMs: number, timeoutMs?: number): string {
  return `${Math.floor(durationMs / 1000)}s` + (timeoutMs ? "/" + (timeoutMs % 60000 === 0 ? `${timeoutMs / 60000}m` : `${timeoutMs / 1000}s`) : "");
}
export function port(value: number): number { if (!Number.isInteger(value) || value < 1 || value > 65535) throw new Error("proxyPort must be an integer from 1 to 65535"); return value; }
export function readSettings(path: string): Settings {
  // Only a missing file gets installation defaults; existing configurations still require valid choices.
  if (!existsSync(path)) return { permission: { mode: "preauth", approvalMethod: "agent" } };
  return validateSettings(JSON.parse(readFileSync(path, "utf8")));
}
function validateSettings(input: unknown): Settings {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("agy-acp config must be a JSON object");
  const data = input as Record<string, unknown>;
  for (const key of Object.keys(data)) if (!["command", "inheritPiAcpEnv", "proxy", "model", "effort", "proxyPort", "ui", "timeoutMs", "permission", "usage"].includes(key)) throw new Error(`Unknown agy-acp config field: ${key}`);
  if (data.inheritPiAcpEnv !== undefined && typeof data.inheritPiAcpEnv !== "boolean") throw new Error("inheritPiAcpEnv must be boolean");
  if (data.proxy !== undefined) proxyAddress(data.proxy as string);
  for (const key of ["command", "model", "effort"] as const) if (data[key] !== undefined && (typeof data[key] !== "string" || !data[key].trim())) throw new Error(`${key} must be a nonblank string`);
  if (data.proxyPort !== undefined) port(data.proxyPort as number);
  if (data.timeoutMs !== undefined) taskTimeoutMs(data.timeoutMs);
  if (data.ui !== undefined) {
    if (!data.ui || typeof data.ui !== "object" || Array.isArray(data.ui)) throw new Error("ui must be an object");
    for (const [key, value] of Object.entries(data.ui)) {
      if (["widget", "status", "model", "proxy", "permission", "quota", "resetCountdown", "elapsed", "approvalCounts", "collapseOutput", "taskKeepRecent"].includes(key)) { if (typeof value !== "boolean") throw new Error(`ui.${key} must be boolean`); }
      else if (key === "statusPlacement") { if (value !== "footer" && value !== "aboveEditor") throw new Error("ui.statusPlacement must be footer or aboveEditor"); }
      else if (key === "taskPlacement") { if (value !== "aboveEditor" && value !== "belowEditor") throw new Error("ui.taskPlacement must be aboveEditor or belowEditor"); }
      else if (key === "taskMaxRows") { if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 20) throw new Error("ui.taskMaxRows must be an integer from 1 to 20"); }
      else throw new Error("Unknown ui field: " + key);
    }
  }
  if (data.usage !== undefined) {
    if (!data.usage || typeof data.usage !== "object" || Array.isArray(data.usage)) throw new Error("usage must be an object");
    for (const [key, value] of Object.entries(data.usage)) {
      if (["autoRefresh", "onStartup", "afterTask"].includes(key)) { if (typeof value !== "boolean") throw new Error(`usage.${key} must be boolean`); }
      else if (key === "intervalSeconds" || key === "timeoutMs") { if (typeof value !== "number" || !Number.isInteger(value) || value < (key === "intervalSeconds" ? 30 : 1000)) throw new Error(`Invalid usage.${key}`); }
      else throw new Error("Unknown usage field: " + key);
    }
  }
  return { ...data, ...(data.permission === undefined ? {} : { permission: validatePermissionSettings(data.permission) }) } as Settings;
}
export function saveSettings(path: string, settings: Settings): void {
  validateSettings(settings);
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + "." + randomUUID() + ".tmp";
  writeFileSync(temporary, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, path);
}
export function proxyAddress(value: string): string {
  if (typeof value !== "string") throw new Error("proxy must be a full proxy URL");
  const url = new URL(value);
  if (!["http:", "https:", "socks:", "socks5:", "socks5h:"].includes(url.protocol) || !url.hostname) throw new Error("proxy must use http, https, socks, socks5 or socks5h");
  return url.toString().replace(/\/$/, "");
}
export function inheritedPort(config: AgentConfig): number | undefined {
  const proxy = config.env.HTTPS_PROXY ?? config.env.HTTP_PROXY ?? config.env.ALL_PROXY;
  if (!proxy) return undefined;
  const url = new URL(proxy);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return undefined;
  return port(Number(url.port || (url.protocol === "https:" ? 443 : url.protocol === "http:" ? 80 : 1080)));
}
export function proxyLabel(config: AgentConfig): string {
  const proxy = config.env.HTTPS_PROXY ?? config.env.HTTP_PROXY ?? config.env.ALL_PROXY;
  return proxy ? new URL(proxy).host : "environment / direct";
}
export function withProxy(config: AgentConfig, proxyPort?: number, proxy?: string): AgentConfig {
  if (proxyPort === undefined && proxy === undefined) return config;
  if (proxyPort !== undefined && proxy !== undefined) throw new Error("Choose proxy or proxyPort, not both");
  const address = proxy !== undefined ? proxyAddress(proxy) : `http://127.0.0.1:${port(proxyPort!)}`;
  const env = { ...config.env };
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
    env[name] = address;
    env[name.toLowerCase()] = address;
  }
  env.NO_PROXY = config.env.NO_PROXY ?? process.env.NO_PROXY ?? "localhost,127.0.0.1,::1";
  env.no_proxy = config.env.no_proxy ?? process.env.no_proxy ?? env.NO_PROXY;
  return { ...config, env };
}
export function executionKey(config: AgentConfig, selection: { model?: string; effort?: string }, permissionPolicy?: unknown): string {
  const parsed = splitRequest(selection.model, selection.effort);
  return "sha256:" + createHash("sha256").update(JSON.stringify({ source: config.source, command: config.command, args: config.args, env: Object.entries(config.env).sort(([a], [b]) => a.localeCompare(b)), model: parsed.model && normalize(parsed.model), effort: parsed.effort && normalize(parsed.effort), permissionPolicy })).digest("hex");
}
