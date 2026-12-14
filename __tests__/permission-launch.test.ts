import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { permissionLaunch } from "../src/permission-config.ts";
import { assertAcpReviewMode, assertCliReviewPolicy } from "../src/cli-permission-policy.ts";
import { resolveAgentConfig } from "../src/config.ts";
import { saveSettings } from "../src/settings.ts";

function profile(settings: unknown) {
  const root = mkdtempSync(join(tmpdir(), "agy-cli-policy-")); mkdirSync(join(root, "antigravity-cli"));
  const path = join(root, "antigravity-cli/settings.json"); writeFileSync(path, JSON.stringify(settings));
  const config = resolveAgentConfig({ PI_ACP_COMMAND: "agy", PI_ACP_ARGS: JSON.stringify(["acp", "--gemini-dir", root]) });
  return { root, path, config };
}
describe("official ACP policy compatibility", () => {
  it.each([{ toolPermission: "always-proceed" }, { toolPermission: "proceed-in-sandbox" }, { toolPermission: "future-policy" }])("blocks a policy that bypasses ACP review without changing files: %j", settings => {
    const h = profile(settings), before = readFileSync(h.path, "utf8");
    expect(() => assertCliReviewPolicy(h.config, h.root)).toThrow("bypasses ACP review"); expect(readFileSync(h.path, "utf8")).toBe(before);
  });
  it.each([{ toolPermission: "strict", agentMode: "auto" }, { toolPermission: "request-review", agentMode: "" }, {}, { toolPermission: "request-review", agentMode: "auto" }, { toolPermission: "request-review", agentMode: "accept-edits" }])("preserves compatible profiles: %j", settings => {
    const h = profile(settings); expect(() => assertCliReviewPolicy(h.config, h.root)).not.toThrow(); expect(h.config.args[0]).toBe("acp");
  });
  it("accepts documented equals/underscore profile syntax", () => {
    const h = profile({ toolPermission: "strict" }); expect(() => assertCliReviewPolicy({ ...h.config, args: ["acp", `--gemini_dir=${h.root}`] }, h.root)).not.toThrow();
  });
  it("refuses a relative Gemini directory instead of guessing the CLI's base", () => {
    const h = profile({ toolPermission: "strict" }); expect(() => assertCliReviewPolicy({ ...h.config, args: ["acp", "--gemini-dir", ".gemini"] }, h.root)).toThrow("absolute --gemini-dir");
  });
  it.each(["auto", "accept-edits", "future-mode"])("refuses an actual automatic/unknown ACP mode: %s", currentValue => {
    const h = profile({ toolPermission: "strict" }); expect(() => assertAcpReviewMode(h.config, [{ category: "mode", currentValue }])).toThrow("ACP session mode bypasses review");
  });
  it("uses live mode metadata and preserves custom-launcher compatibility", () => {
    const h = profile({ toolPermission: "request-review", agentMode: "auto" });
    for (const currentValue of ["default", "plan"]) expect(() => assertAcpReviewMode(h.config, [{ category: "mode", currentValue }])).not.toThrow();
    expect(() => assertAcpReviewMode({ ...h.config, command: "custom-launcher", source: "environment" }, [{ category: "mode", currentValue: "auto" }])).not.toThrow();
  });
  it("does not trust the root CLI --settings flag to hide an unsafe ACP policy", () => {
    const h = profile({ toolPermission: "always-proceed" });
    expect(() => assertCliReviewPolicy({ ...h.config, args: ["--settings", '{"toolPermission":"strict"}', ...h.config.args] }, h.root)).toThrow("root --settings does not apply");
  });
  it("refuses unverifiable app-data overrides rather than guessing the active settings path", () => {
    const h = profile({ toolPermission: "strict" }); expect(() => assertCliReviewPolicy({ ...h.config, args: [...h.config.args, "--app-data-dir", "other"] }, h.root)).toThrow("Cannot verify");
  });
  it("leaves arbitrary custom launchers untouched", () => {
    const h = profile({ toolPermission: "always-proceed" }); const config = { ...h.config, command: "node" };
    expect(() => assertCliReviewPolicy(config, h.root)).not.toThrow(); expect(permissionLaunch(config, "preauth").args).toEqual(config.args);
  });
  it("validates every settings write before touching an existing file", () => {
    const path = join(mkdtempSync(join(tmpdir(), "agy-config-save-")), "settings.json"); saveSettings(path, { permission: { reviewer: { type: "main", maxTokens: 4096 } } });
    const before = readFileSync(path, "utf8");
    for (const maxTokens of [NaN, 100, 99999]) { expect(() => saveSettings(path, { permission: { reviewer: { type: "main", maxTokens } } })).toThrow("maxTokens"); expect(readFileSync(path, "utf8")).toBe(before); }
  });
});
