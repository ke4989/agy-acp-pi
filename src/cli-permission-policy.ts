import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { isOfficialAgy, type AgentConfig } from "./config.ts";

/** ACP 1.5.30 ignores the root CLI's --settings override; inspect the actual CLI profile. */
export function assertCliReviewPolicy(config: AgentConfig, cwd: string): void {
  if (!isOfficialAgy(config)) return;
  let root = resolve(homedir(), ".gemini");
  for (let index = 0; index < config.args.length; index++) {
    const arg = config.args[index]!;
    if (/^--(?:app[-_]data[-_]dir|cli_dir_name)(?:=|$)/.test(arg)) throw new Error("Cannot verify ACP review policy with custom app-data/cli directory flags; use an explicit --gemini-dir profile for Agent/Preauthorize");
    if (/^--gemini[-_]dir(?:=|$)/.test(arg)) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : config.args[++index];
      if (!value?.trim()) throw new Error("--gemini-dir requires a directory");
      if (!isAbsolute(value)) throw new Error("Agent/Preauthorize requires an absolute --gemini-dir so the active CLI policy can be verified");
      root = resolve(cwd, value);
    }
  }
  const path = resolve(root, "antigravity-cli/settings.json");
  if (!existsSync(path)) return;
  const data: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Official AGY CLI settings must be an object");
  const settings = data as { toolPermission?: string };
  if (settings.toolPermission !== undefined && !["request-review", "strict"].includes(settings.toolPermission)) {
    throw new Error("AGY CLI policy bypasses ACP review (" + settings.toolPermission + "). Agent/Preauthorize requires Tool Permission: Request Review or Strict. Configure the official CLI or supply an absolute --gemini-dir review profile; root --settings does not apply to ACP 1.5.30. No task started; user settings unchanged.");
  }
}

/** ACP 1.5.30 does not inherit the profile's agentMode; validate the advertised live mode. */
export function assertAcpReviewMode(config: AgentConfig, options: readonly { category?: string | null; currentValue?: unknown }[]): void {
  if (!isOfficialAgy(config)) return;
  const mode = options.find(option => option.category === "mode");
  if (mode && !["default", "plan"].includes(String(mode.currentValue))) throw new Error("ACP session mode bypasses review (" + String(mode.currentValue) + "). Start a default session with /agy new before Agent/Preauthorize; no task prompt was sent.");
}
