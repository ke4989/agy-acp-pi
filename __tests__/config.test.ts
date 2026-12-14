import { describe, expect, it } from "vitest";
import { resolveAgentConfig, ENV_ARGS, ENV_COMMAND, ENV_ENV, formatConfigStatus } from "../src/config.ts";
import { executionKey, inheritedPort, withProxy } from "../src/settings.ts";
import { permissionLaunch, explicitModeAllowed, validatePermissionSettings } from "../src/permission-config.ts";
import { permissionMode } from "../src/permission-types.ts";

describe("AGY launch configuration", () => {
  it("starts official agy acp by default without a shell helper or codex dependency", () => { const config = resolveAgentConfig({}); expect(config.args).toEqual(["acp"]); expect(config.command).toMatch(/agy(?:\.exe)?$/); expect(formatConfigStatus(config)).not.toContain("codex"); });
  it("inherits PI_ACP configuration without mutating process env", () => {
    const env = { PI_ACP_COMMAND: "agy.exe", PI_ACP_ARGS: '["acp"]', PI_ACP_ENV: '{"HTTPS_PROXY":"http://127.0.0.1:7899","NO_PROXY":"localhost"}' };
    const before = JSON.stringify(process.env); const base = resolveAgentConfig(env, { inheritPiAcpEnv: true });
    expect(inheritedPort(base)).toBe(7899);
    expect(withProxy(base, 7890).env).toMatchObject({ HTTP_PROXY: "http://127.0.0.1:7890", HTTPS_PROXY: "http://127.0.0.1:7890", ALL_PROXY: "http://127.0.0.1:7890", NO_PROXY: "localhost", https_proxy: "http://127.0.0.1:7890" });
    expect(JSON.stringify(process.env)).toBe(before); expect(base.env.HTTPS_PROXY).toContain("7899");
  });
  it.each([[{ [ENV_ARGS]: '["-m"]' }, "requires"], [{ [ENV_COMMAND]: "agy", [ENV_ARGS]: "not-json" }, "array"], [{ [ENV_COMMAND]: "agy", AGY_ACP_INHERIT_PI_ACP_ENV: "1", [ENV_ENV]: "[]" }, "object"], [{ [ENV_COMMAND]: "agy", AGY_ACP_INHERIT_PI_ACP_ENV: "1", [ENV_ENV]: '{"KEY":1}' }, "string"]])("rejects malformed config", (env, message) => expect(() => resolveAgentConfig(env)).toThrow(message));
  it("injects no proxy by default and rejects invalid port", () => { const config = resolveAgentConfig({}); expect(inheritedPort(config)).toBeUndefined(); expect(withProxy(config)).toBe(config); expect(() => withProxy(config, 0)).toThrow(); });
  it("identifies model, effort, proxy, environment and mode changes without recording secrets", () => { const config = resolveAgentConfig({}); const key = executionKey(config, { model: "neon", effort: "high" }); expect(executionKey(config, { model: "NEON HIGH" })).toBe(key); expect(executionKey(withProxy(config, 7890), { model: "neon", effort: "high" })).not.toBe(key); expect(executionKey(config, { model: "neon", effort: "xhigh" })).not.toBe(key); expect(executionKey({ ...config, env: { SECRET_TOKEN: "secret" } }, {})).not.toContain("secret"); });
});
describe("permission launch and validation", () => {
  it.each(["default", "sandbox", "skip", "agent", "preauth", "preauthorize"])("recognizes %s", value => expect(permissionMode(value)).toBe(value === "preauthorize" ? "preauth" : value));
  it("uses official skip only for explicit skip mode", () => { const config = resolveAgentConfig({}); expect(permissionLaunch(config, "skip").args).toContain("--dangerously-skip-permissions"); for (const mode of ["default", "agent", "preauth"] as const) expect(permissionLaunch(config, mode).args).not.toContain("--dangerously-skip-permissions"); expect(() => permissionLaunch({ ...config, args: ["acp", "--dangerously-skip-permissions"] }, "agent")).toThrow("explicitly choose skip"); });
  it("passes sandbox capability checks to the official CLI without permission substitution", () => { const config = permissionLaunch(resolveAgentConfig({}), "sandbox"); expect(config.args).toContain("--sandbox"); expect(config.args).not.toContain("--dangerously-skip-permissions"); });
  it("requires direct human selection for widened modes", () => { expect(explicitModeAllowed("skip", "use AGY to test code")).toBe(false); expect(explicitModeAllowed("skip", "使用 agy 跳过审批")).toBe(true); expect(explicitModeAllowed("agent", "权限由你自动审批")).toBe(true); });
  it.each([{ mode: "invalid" }, { reviewer: { type: "shell" } }, { reviewer: { type: "subagent", provider: "missing" } }, { preauthorize: { scope: "global" } }, { audit: { enabled: "yes" } }])("rejects invalid permission settings", input => expect(() => validatePermissionSettings(input)).toThrow());
});
