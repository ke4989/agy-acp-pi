import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { applyReviewProfile, assertCliReviewPolicy, canonicalProfileDir, reviewConfigurationError, type ReviewSelection } from "./cli-permission-policy.ts";
import type { AgentConfig } from "./config.ts";

export function reviewSelectionPath(settingsPath: string): string { return resolve(dirname(settingsPath), "agy-acp/review-selection.json"); }
export function defaultReviewProfileDir(settingsPath: string): string { return resolve(dirname(reviewSelectionPath(settingsPath)), "review-profile"); }
function validateSelection(data: unknown): ReviewSelection {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw reviewConfigurationError("AGY review selection must be an object; use explicit review setup to repair it.");
  const value = data as ReviewSelection;
  if (Object.keys(value).some(key => !["enabled", "profileDir", "managed"].includes(key)) || typeof value.enabled !== "boolean" || value.managed !== undefined && typeof value.managed !== "boolean" || value.enabled && (typeof value.profileDir !== "string" || !isAbsolute(value.profileDir))) throw reviewConfigurationError("AGY review selection requires enabled:boolean and an absolute profileDir when enabled.");
  return value;
}
export function readReviewSelection(settingsPath: string): ReviewSelection {
  const path = reviewSelectionPath(settingsPath);
  if (!existsSync(path)) return { enabled: false };
  try { return validateSelection(JSON.parse(readFileSync(path, "utf8"))); }
  catch (error) { throw reviewConfigurationError("Cannot read the AGY review selection. Use explicit review setup or restore the inherited profile. No task prompt was sent.", error); }
}
export function saveReviewSelection(settingsPath: string, selection: ReviewSelection): void {
  validateSelection(selection);
  const path = reviewSelectionPath(settingsPath), temporary = path + "." + randomUUID() + ".tmp";
  mkdirSync(dirname(path), { recursive: true });
  try { writeFileSync(temporary, JSON.stringify(selection, null, 2) + "\n", { flag: "wx", mode: 0o600 }); renameSync(temporary, path); }
  finally { if (existsSync(temporary)) unlinkSync(temporary); }
}
/** Only explicit setup calls this provisioner; normal launches are read-only. */
export function provisionStrictReviewProfile(settingsPath: string): ReviewSelection {
  const profileDir = defaultReviewProfileDir(settingsPath);
  const canonical = canonicalProfileDir(profileDir), globalRoot = canonicalProfileDir(resolve(homedir(), ".gemini"));
  if (canonical === globalRoot || canonical.startsWith(globalRoot + sep)) throw reviewConfigurationError("Isolated review setup cannot write into the global Gemini directory or its aliases.");
  const settings = resolve(profileDir, "antigravity-cli/settings.json");
  if (existsSync(profileDir)) {
    if (!existsSync(settings)) throw reviewConfigurationError("The review directory already exists without a review settings file; select an existing compatible profile instead of overwriting unrelated data.");
  } else {
    mkdirSync(dirname(profileDir), { recursive: true });
    mkdirSync(profileDir);
    mkdirSync(dirname(settings));
    writeFileSync(settings, JSON.stringify({ toolPermission: "strict" }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  }
  return { enabled: true, profileDir, managed: true };
}
/** Roll back only a newly created, unchanged settings file and its otherwise empty directories. */
export function discardUnusedReviewProfile(profileDir: string): void {
  const cliDir = resolve(profileDir, "antigravity-cli"), settings = resolve(cliDir, "settings.json");
  if (!existsSync(settings) || lstatSync(profileDir).isSymbolicLink() || lstatSync(cliDir).isSymbolicLink() || lstatSync(settings).isSymbolicLink()) return;
  if (JSON.stringify(readdirSync(profileDir)) !== JSON.stringify(["antigravity-cli"]) || JSON.stringify(readdirSync(cliDir)) !== JSON.stringify(["settings.json"])) return;
  if (readFileSync(settings, "utf8") !== JSON.stringify({ toolPermission: "strict" }, null, 2) + "\n") return;
  unlinkSync(settings); rmdirSync(cliDir); rmdirSync(profileDir);
}
export function reviewedConfig(config: AgentConfig, cwd: string, selection: ReviewSelection) {
  const effective = applyReviewProfile(config, cwd, selection);
  const profile = assertCliReviewPolicy(effective, cwd, selection);
  return { config: effective, profile };
}
