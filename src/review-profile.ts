import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { applyReviewProfile, assertCliReviewPolicy, canonicalProfileDir, resolveCliReviewProfile, reviewConfigurationError, type CliReviewProfile, type ReviewSelection } from "./cli-permission-policy.ts";
import { isOfficialAgy, type AgentConfig } from "./config.ts";
import { clientDenyRequests, mergedPermissions, readNativePolicy, type NativePolicySettings } from "./native-permissions.ts";
import type { NativePermissionMode, PermissionRule } from "./permission-types.ts";

export function reviewSelectionPath(settingsPath: string): string { return resolve(dirname(settingsPath), "agy-acp/review-selection.json"); }
export function defaultReviewProfileDir(settingsPath: string): string { return resolve(dirname(reviewSelectionPath(settingsPath)), "review-profile"); }
function validateSelection(data: unknown): ReviewSelection {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw reviewConfigurationError("AGY review selection must be an object; use explicit review setup to repair it.");
  const value = data as ReviewSelection;
  if (Object.keys(value).some(key => !["enabled", "profileDir", "managed"].includes(key)) || typeof value.enabled !== "boolean" || value.managed !== undefined && typeof value.managed !== "boolean" || value.enabled && (typeof value.profileDir !== "string" || !isAbsolute(value.profileDir))) throw reviewConfigurationError("The saved AGY Review Profile selection is invalid: it needs enabled (true or false) and an absolute profile directory when enabled. Choose Set Up Isolated Strict Review or Use AGY's Own Profile.");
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
  if (canonical === globalRoot || canonical.startsWith(globalRoot + sep)) throw reviewConfigurationError("Isolated review setup cannot use AGY's global profile folder or a shortcut to it.");
  const settings = resolve(profileDir, "antigravity-cli/settings.json");
  if (existsSync(profileDir)) {
    if (!existsSync(settings)) throw reviewConfigurationError("That folder already exists but has no AGY review settings. Choose an existing compatible profile instead; nothing was overwritten.");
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

export const nativeToolPolicy = (mode: NativePermissionMode): string => mode === "preauth" ? "strict" : mode === "sandbox" ? "proceed-in-sandbox" : mode;
/** Implements an explicit mode in a stable, immutable policy profile; never edits the source/Strict selection. */
export function policyConfig(config: AgentConfig, cwd: string, settingsPath: string, mode: NativePermissionMode, selection: ReviewSelection, deny: readonly PermissionRule[] = [], provision = false): { config: AgentConfig; profile: CliReviewProfile; nativeAsk: string[]; sourceProfile: CliReviewProfile; identity: string } {
  if (!isOfficialAgy(config)) throw reviewConfigurationError("This launcher cannot run a verified Permission Mode. Explicit Permission Modes need the official AGY CLI; the custom launcher was not changed.");
  if (deny.length && mode !== "strict" && mode !== "preauth") throw reviewConfigurationError("Operation restrictions (Deny rules) only work with Strict or Preauthorize. In other Permission Modes AGY can run file operations without asking, so the restrictions could not be enforced. Nothing was started and no Permission Mode was changed. Choose Strict or Preauthorize in /agy > Permission Settings > Permission Mode, or remove the Deny rules.");
  const effective = applyReviewProfile(config, cwd, selection), source = resolveCliReviewProfile(effective, cwd)!;
  if (config.args.some(arg => /^--settings(?:=|$)/.test(arg))) throw reviewConfigurationError("An AGY --settings override prevents checking the selected Permission Mode. Remove that argument from PI_ACP_ARGS; no task was started.");
  const globalPath = resolve(homedir(), ".gemini/antigravity-cli/settings.json");
  // An explicitly selected source must stay present and valid on every compilation; only an inherited CLI location may have no settings file.
  if (source.source === "explicit" && !existsSync(source.settingsPath)) throw reviewConfigurationError(`The selected AGY Review Profile has no settings file: ${source.settingsPath}. Restore it or choose another profile. No task was started and nothing was created or repaired.`);
  const global = readNativePolicy(globalPath), selected = readNativePolicy(source.settingsPath);
  if (selection.managed && selection.enabled && selected.toolPermission !== "strict") throw reviewConfigurationError("The selected managed Strict profile has changed. Check it explicitly; it was not repaired or replaced.");
  const sourceProfile = { ...source, policy: selected.toolPermission };
  const permissions = mergedPermissions(global, selected), nativeAsk = [...(permissions.ask ?? [])];
  permissions.ask = [...new Set([...nativeAsk, ...clientDenyRequests(deny)])];
  const toolPermission = nativeToolPolicy(mode);
  const body: NativePolicySettings = { toolPermission };
  // An explicit restriction from either source is preserved; an affirmative grant requires no conflicting restriction.
  const nonWorkspace = [global.allowNonWorkspaceAccess, selected.allowNonWorkspaceAccess];
  if (nonWorkspace.includes(false)) body.allowNonWorkspaceAccess = false;
  else if (nonWorkspace.includes(true)) body.allowNonWorkspaceAccess = true;
  if (mode === "sandbox" || global.enableTerminalSandbox || selected.enableTerminalSandbox) body.enableTerminalSandbox = true;
  const nonempty = Object.fromEntries(Object.entries(permissions).filter(([, rules]) => rules.length));
  if (Object.keys(nonempty).length) body.permissions = nonempty;
  const digest = (path: string) => existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : null;
  // Client identity survives argument rewriting: source directory, selection provenance and source configuration.
  const identity = createHash("sha256").update(JSON.stringify({ source: canonicalProfileDir(source.profileDir), sourceSettings: digest(source.settingsPath), globalSettings: digest(globalPath), selection: { enabled: selection.enabled, profileDir: selection.profileDir, managed: selection.managed }, mode, deny })).digest("hex");
  // Existing compatible profiles retain their history and any settings we do not copy.
  if (source.source === "explicit" && JSON.stringify(selected) === JSON.stringify(body)) return { config: effective, profile: { ...source, policy: toolPermission }, nativeAsk, sourceProfile, identity };
  const bytes = JSON.stringify(body, null, 2) + "\n", id = createHash("sha256").update(bytes).digest("hex");
  const profileDir = resolve(dirname(reviewSelectionPath(settingsPath)), "policy-profiles", mode + "-" + id);
  const canonical = canonicalProfileDir(profileDir), globalRoot = canonicalProfileDir(resolve(homedir(), ".gemini"));
  if (canonical === globalRoot || canonical.startsWith(globalRoot + sep)) throw reviewConfigurationError("Policy profiles cannot be created inside the global Gemini directory or its aliases.");
  const settings = resolve(profileDir, "antigravity-cli/settings.json");
  if (existsSync(settings)) {
    if (readFileSync(settings, "utf8") !== bytes) throw reviewConfigurationError("The managed policy profile has changed. No task was started and no file was repaired: " + settings);
  } else if (provision) {
    if (existsSync(profileDir)) throw reviewConfigurationError("A policy directory exists without its expected settings. It was not repaired: " + profileDir);
    mkdirSync(dirname(settings), { recursive: true });
    writeFileSync(settings, bytes, { flag: "wx", mode: 0o600 });
  }
  const args: string[] = [];
  for (let index = 0; index < effective.args.length; index++) {
    const arg = effective.args[index]!;
    if (/^--gemini[-_]dir(?:=|$)/.test(arg)) { if (!arg.includes("=")) index++; }
    else args.push(arg);
  }
  return { config: { ...effective, args: [...args, "--gemini-dir", profileDir] }, profile: { profileDir, settingsPath: settings, source: "explicit", policy: toolPermission }, nativeAsk, sourceProfile, identity };
}
