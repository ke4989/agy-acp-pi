import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve, basename } from "node:path";
import { isOfficialAgy, type AgentConfig } from "./config.ts";
import { AcpAdapterError } from "./errors.ts";

export interface ReviewSelection { enabled: boolean; profileDir?: string; managed?: boolean; }
export interface CliReviewProfile { profileDir: string; settingsPath: string; source: "explicit" | "inherited"; policy?: string; }
export function reviewConfigurationError(message: string, cause?: unknown): AcpAdapterError {
  return new AcpAdapterError(message, undefined, { kind: "acp_configuration", ...(cause instanceof Error ? { cause } : {}) });
}
/** Resolve existing ancestors as well as junctions when the final directory is not yet present. */
export function canonicalProfileDir(path: string): string {
  const full = resolve(path);
  const parent = dirname(full);
  const canonical = existsSync(full) ? realpathSync(full) : parent === full ? full : resolve(canonicalProfileDir(parent), basename(full));
  return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}
export function resolveCliReviewProfile(config: AgentConfig, cwd: string): CliReviewProfile | undefined {
  if (!isOfficialAgy(config)) return undefined;
  let selected: string | undefined;
  for (let index = 0; index < config.args.length; index++) {
    const arg = config.args[index]!;
    if (/^--(?:app[-_]data[-_]dir|cli_dir_name)(?:=|$)/.test(arg)) throw reviewConfigurationError("Cannot verify ACP review policy with custom app-data/CLI directory flags; use an explicit --gemini-dir profile. No task prompt was sent.");
    if (/^--gemini[-_]dir(?:=|$)/.test(arg)) {
      if (selected !== undefined) throw reviewConfigurationError("Duplicate --gemini-dir arguments cannot establish a single ACP review profile. No task prompt was sent.");
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : config.args[++index];
      if (!value?.trim() || value.startsWith("--")) throw reviewConfigurationError("--gemini-dir requires a directory. No task prompt was sent.");
      if (!isAbsolute(value)) throw reviewConfigurationError("Agent/Preauthorize requires an absolute --gemini-dir so the active CLI policy can be verified. No task prompt was sent.");
      selected = resolve(cwd, value);
    }
  }
  const profileDir = selected ?? resolve(homedir(), ".gemini");
  return { profileDir, settingsPath: resolve(profileDir, "antigravity-cli/settings.json"), source: selected ? "explicit" : "inherited" };
}
export function applyReviewProfile(config: AgentConfig, cwd: string, selection: ReviewSelection): AgentConfig {
  if (!isOfficialAgy(config) || !selection.enabled) return config;
  if (!selection.profileDir || !isAbsolute(selection.profileDir)) throw reviewConfigurationError("The selected AGY review profile requires an absolute directory. No task prompt was sent.");
  const existing = resolveCliReviewProfile(config, cwd)!;
  if (existing.source === "explicit") {
    if (canonicalProfileDir(existing.profileDir) !== canonicalProfileDir(selection.profileDir)) throw reviewConfigurationError("The explicit --gemini-dir conflicts with the selected extension review profile. Remove the conflict or restore the inherited selection. No task prompt was sent.");
    return config;
  }
  return { ...config, args: [...config.args, "--gemini-dir", selection.profileDir] };
}
/** Check the actual selected profile; root --settings alone is not evidence of ACP enforcement. */
export function assertCliReviewPolicy(config: AgentConfig, cwd: string, selection?: ReviewSelection): CliReviewProfile | undefined {
  const profile = resolveCliReviewProfile(config, cwd);
  if (!profile) return undefined;
  if (existsSync(profile.settingsPath)) {
    try {
      const data: unknown = JSON.parse(readFileSync(profile.settingsPath, "utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Settings must be an object");
      const policy = (data as { toolPermission?: unknown }).toolPermission;
      if (policy !== undefined && typeof policy !== "string") throw new Error("Tool permission must be a string");
      profile.policy = policy as string | undefined;
    } catch (error) { throw reviewConfigurationError("Cannot read a valid tool-permission policy from the selected AGY profile. No task prompt was sent.", error); }
  }
  if (profile.policy !== undefined && !["request-review", "strict"].includes(profile.policy)) {
    throw reviewConfigurationError("AGY CLI policy bypasses ACP review (" + profile.policy + "). Agent/Preauthorize requires Tool Permission: Request Review or Strict. Use /agy permission setup-review for an isolated Strict profile without changing normal AGY settings. No task prompt was sent.");
  }
  if (selection?.enabled && (!profile.policy || selection.managed && profile.policy !== "strict")) throw reviewConfigurationError("The selected AGY review profile is missing its required tool-review policy. Check the profile or run explicit review setup. No profile was changed automatically; no task prompt was sent.");
  if (config.args.some(arg => /^--settings(?:=|$)/.test(arg))) throw reviewConfigurationError("Cannot verify ACP review enforcement from root --settings. Remove that override and use the selected CLI review profile. No task prompt was sent.");
  return profile;
}
/** Profile agentMode is not proof of the live session's review behavior. */
export function assertAcpReviewMode(config: AgentConfig, options: readonly { category?: string | null; currentValue?: unknown }[], requireMode = false): void {
  if (!isOfficialAgy(config)) return;
  const mode = options.find(option => option.category === "mode");
  if (!mode && requireMode) throw reviewConfigurationError("AGY did not report a live ACP mode for the review compatibility check; review readiness was not confirmed.");
  if (mode && !["default", "plan"].includes(String(mode.currentValue))) throw reviewConfigurationError("ACP session mode bypasses review (" + String(mode.currentValue) + "). Check the review profile and use /agy new for a fresh session. The current configuration cannot be used for reviewed work.");
}
