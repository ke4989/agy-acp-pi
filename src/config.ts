import { statSync, accessSync, constants } from "node:fs";
import { win32, posix, basename } from "node:path";

export const ENV_COMMAND = "PI_ACP_COMMAND";
export const ENV_ARGS = "PI_ACP_ARGS";
export const ENV_ENV = "PI_ACP_ENV";
export const ENV_LABEL = "PI_ACP_LABEL";

export interface AgentConfig {
  readonly label: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly source: "agy-default" | "environment" | "configuration";
}
export interface LaunchSettings { command?: string; inheritPiAcpEnv?: boolean; }
function parseStringArray(value: string | undefined, name: string): string[] | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error(name + " must be a JSON array of strings"); }
  if (!Array.isArray(parsed) || parsed.some(item => typeof item !== "string")) throw new Error(name + " must be a JSON array of strings");
  return parsed;
}
function parseStringMap(value: string | undefined, name: string): Record<string, string> | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error(name + " must be a JSON object with string values"); }
  if (parsed === null || Array.isArray(parsed) || typeof parsed !== "object") throw new Error(name + " must be a JSON object with string values");
  const entries = Object.entries(parsed);
  if (entries.some(([, item]) => typeof item !== "string")) throw new Error(name + " must be a JSON object with string values");
  return Object.fromEntries(entries) as Record<string, string>;
}
export function findAgentCommand(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, available: (path: string) => boolean = path => {
  try { accessSync(path, platform === "win32" ? constants.F_OK : constants.X_OK); return statSync(path).isFile(); } catch { return false; }
}): string {
  const paths = platform === "win32" ? win32 : posix;
  const names = platform === "win32" ? ["agy.exe", "agy.cmd", "agy"] : ["agy"];
  const pathValue = env.PATH ?? env.Path ?? "";
  const directories = pathValue.split(platform === "win32" ? ";" : ":").filter(Boolean);
  if (platform === "win32" && env.LOCALAPPDATA) directories.push(paths.join(env.LOCALAPPDATA, "agy", "bin"));
  if (env.HOME) directories.push(paths.join(env.HOME, ".local", "bin"));
  for (const directory of directories) for (const name of names) {
    const candidate = paths.resolve(directory.replace(/^"|"$/g, ""), name);
    if (available(candidate)) return candidate;
  }
  return platform === "win32" ? "agy.exe" : "agy";
}
export function resolveAgentConfig(env: NodeJS.ProcessEnv = process.env, settings: LaunchSettings = {}): AgentConfig {
  const command = settings.command?.trim() || env.AGY_ACP_COMMAND?.trim() || env[ENV_COMMAND]?.trim();
  const args = parseStringArray(env[ENV_ARGS], ENV_ARGS);
  const inherit = settings.inheritPiAcpEnv ?? env.AGY_ACP_INHERIT_PI_ACP_ENV === "1";
  const childEnv = inherit ? parseStringMap(env[ENV_ENV], ENV_ENV) : undefined;
  const label = env[ENV_LABEL]?.trim();
  if (command) return { label: label || "AGY", command, args: args ?? ["acp"], env: childEnv ?? {}, source: settings.command ? "configuration" : "environment" };
  if (args) throw new Error(ENV_ARGS + " requires an explicit AGY command");
  return { label: label || "AGY", command: findAgentCommand(env), args: ["acp"], env: childEnv ?? {}, source: "agy-default" };
}
export function isOfficialAgy(config: AgentConfig): boolean { return config.source === "agy-default" || /^agy(?:\.exe|\.cmd|\.bat)?$/i.test(basename(config.command)); }
export function agentEnvironment(config: AgentConfig): NodeJS.ProcessEnv {
  return { ...process.env, ...config.env, ...(isOfficialAgy(config) ? { AGY_CLI_DISABLE_AUTO_UPDATE: "true" } : {}) };
}
export function formatConfigStatus(config: AgentConfig): string {
  return "AGY agent (" + config.source + "): " + [config.command, ...config.args].join(" ");
}
