import { describe, expect, it, vi } from "vitest";
import { AgentAccess, AuthenticationCheckUnavailableError, AuthenticationRequiredError, authenticationFailure } from "../src/agent-access.ts";
import type { AgentConfig } from "../src/config.ts";
import { redactText } from "../src/redact.ts";
const config: AgentConfig = { label: "AGY", command: "agy", args: ["acp"], env: { HTTPS_PROXY: "http://127.0.0.1:7899" }, source: "agy-default" };
const ok = (stdout = "", stderr = "") => ({ stdout, stderr });
describe("noninteractive authentication gate", () => {
  it("discovers status support from stderr help, uses the identical launch environment and never invokes login without status/help", async () => {
    const cli = vi.fn().mockResolvedValueOnce(ok("", "--status Check authentication")).mockResolvedValue(ok("Signed in"));
    const access = new AgentAccess(vi.fn(), cli);
    await access.ensure(config, "usage:startup"); await access.ensure(config, "acp:task");
    expect(cli.mock.calls.map(call => call[1])).toEqual([["login", "--help"], ["login", "--status"], ["login", "--status"]]);
    expect(cli.mock.calls.every(call => call[0] === config)).toBe(true);
  });
  it("blocks repeated automatic checks after authentication failure and permits an explicit recovery check", async () => {
    const cli = vi.fn().mockResolvedValueOnce(ok("--status")).mockRejectedValueOnce(new Error("invalid_grant: refresh token revoked")).mockResolvedValue(ok("Signed in"));
    const access = new AgentAccess(vi.fn(), cli); const paused = vi.fn(); access.onAuthenticationRequired = paused;
    await expect(access.ensure(config, "usage:startup", undefined, true)).rejects.toBeInstanceOf(AuthenticationRequiredError);
    await expect(access.ensure(config, "usage:timer", undefined, true)).rejects.toBeInstanceOf(AuthenticationRequiredError);
    expect(cli).toHaveBeenCalledTimes(2); expect(paused).toHaveBeenCalledOnce();
    await access.ensure(config, "usage:manual"); await access.ensure(config, "usage:timer", undefined, true); expect(cli).toHaveBeenCalledTimes(4);
  });
  it.each(["could not verify saved credentials: Post https://oauth2.googleapis.com/token: context deadline exceeded", "could not verify saved credentials: EOF", "proxy connection refused"]) ("keeps network failures distinct from login expiry: %s", async message => {
    const cli = vi.fn().mockResolvedValueOnce(ok("--status")).mockRejectedValue(new Error(message)); const access = new AgentAccess(vi.fn(), cli); const paused = vi.fn(); access.onAuthenticationRequired = paused;
    await expect(access.ensure(config, "usage:timer", undefined, true)).rejects.toThrow(message); expect(paused).not.toHaveBeenCalled(); expect(authenticationFailure(message)).toBe(false);
    await expect(access.ensure(config, "usage:timer", undefined, true)).rejects.toThrow(message); expect(cli).toHaveBeenCalledTimes(3);
  });
  it("pauses unsafe automatic probes on older CLIs while preserving explicit usage/ACP operations", async () => {
    const cli = vi.fn().mockResolvedValue(ok("No status flag")); const access = new AgentAccess(vi.fn(), cli);
    await expect(access.ensure(config, "usage:startup", undefined, true)).rejects.toBeInstanceOf(AuthenticationCheckUnavailableError);
    expect(await access.ensure(config, "acp:inspect")).toBe(false); expect(cli).toHaveBeenCalledOnce();
  });
  it.each(["unrecognized arguments: --help", "unknown subcommand login", "no such flag: --help", "invalid choice: 'login'", "unknown option: --help", "unknown argument: login", "no such option: --help", "no such argument: login"])("caches unsupported capability help: %s", async message => { const cli=vi.fn().mockRejectedValue(new Error(message));const access=new AgentAccess(vi.fn(),cli);await expect(access.ensure(config,"usage:startup",undefined,true)).rejects.toBeInstanceOf(AuthenticationCheckUnavailableError);expect(await access.ensure(config,"acp:task")).toBe(false);expect(cli).toHaveBeenCalledOnce(); });
  it.each(["unrecognized arguments: --status", "invalid choice: '--status'", "unknown option: --status", "unknown argument: --status", "no such option: --status", "no such argument: --status"])("caches a rejected status check: %s",async message=>{const cli=vi.fn().mockResolvedValueOnce(ok("--status")).mockRejectedValueOnce(new Error(message));const access=new AgentAccess(vi.fn(),cli);await expect(access.ensure(config,"usage:timer",undefined,true)).rejects.toBeInstanceOf(AuthenticationCheckUnavailableError);expect(await access.ensure(config,"acp:task")).toBe(false);expect(cli).toHaveBeenCalledTimes(2);});
  it("passes the caller's timeout to both authentication probes",async()=>{const cli=vi.fn().mockResolvedValue(ok("--status"));await new AgentAccess(vi.fn(),cli).ensure(config,"usage:manual",undefined,false,1234);expect(cli.mock.calls.map(call=>call[3])).toEqual([1234,1234]);});
  it("does not send AGY login commands to a custom non-AGY launcher", async () => {
    const cli = vi.fn(); const access = new AgentAccess(vi.fn(), cli); const custom = { ...config, command: process.execPath, source: "environment" as const };
    expect(await access.ensure(custom, "acp:task")).toBe(false); await expect(access.ensure(custom, "usage:timer", undefined, true)).rejects.toBeInstanceOf(AuthenticationCheckUnavailableError); expect(cli).not.toHaveBeenCalled();
  });
  it("propagates cancellation to an active status child", async () => {
    const cli = vi.fn().mockResolvedValueOnce(ok("--status")).mockImplementation((_config, _args, signal: AbortSignal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })));
    const access = new AgentAccess(vi.fn(), cli); const controller = new AbortController(); const pending = access.ensure(config, "usage:timer", controller.signal);
    await vi.waitFor(() => expect(cli).toHaveBeenCalledTimes(2)); controller.abort(); await expect(pending).rejects.toMatchObject({name:"AcpCancelledError"}); expect(access.calls.at(-1)).toMatchObject({state:"cancelled",failureKind:"cancelled"});
  });
  it("rechecks capability when the child proxy/launch context changes", async () => {
    const cli = vi.fn().mockResolvedValue(ok("--status")); const access = new AgentAccess(vi.fn(), cli);
    await access.ensure(config, "acp:inspect"); await access.ensure({ ...config, env: { HTTPS_PROXY: "http://127.0.0.1:1234" } }, "acp:inspect"); expect(cli.mock.calls.filter(call => call[1][1] === "--help")).toHaveLength(2);
  });
  it.each(["Not signed in", "No saved credentials", "Authentication required", "AUTHENTICATION_REQUIRED", "HTTP 401 Unauthorized", "invalid_grant"]) ("recognizes explicit authentication errors: %s", message => expect(authenticationFailure(new Error(message))).toBe(true));
});
describe("bounded launch diagnostics", () => {
  it("records source, process IDs, duration and redacted error without recording environment or task text", async () => {
    const changed = vi.fn(); const cli = vi.fn(async (_config, _args, _signal, _timeout, spawned) => { spawned?.(1234); throw new Error("https://accounts.google.com/auth?code=private-code&state=private-state --refresh-token private-token"); });
    const access = new AgentAccess(changed, cli);
    await expect(access.run(config, ["--token", "argument-secret"], "diagnostics:version")).rejects.toThrow();
    const call = access.calls[0]!; expect(call).toMatchObject({ source: "diagnostics:version", pid: 1234, parentPid: process.pid, state: "failed" }); expect(call.durationMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(call)).not.toMatch(/private-code|private-state|private-token|argument-secret/); expect(call).not.toHaveProperty("env"); expect(changed).toHaveBeenCalledTimes(2);
  });
  it("redacts secrets embedded in executable diagnostics", () => {
    const access = new AgentAccess();
    access.begin({ ...config, command: "agy --token=command-secret" }, ["--version"], "diagnostics:version").finish();
    expect(access.calls[0]!.command).toBe("agy --token=[redacted]");
    expect(JSON.stringify(access.calls)).not.toContain("command-secret");
  });
  it("bounds recent diagnostics and accepts ACP spawn records", () => {
    const access = new AgentAccess(); for (let i = 0; i < 50; i++) { const call = access.begin(config, ["acp"], "acp:task"); call.spawned(i); call.finish(); }
    expect(access.calls).toHaveLength(40); expect(access.calls[0]!.id).toBe(11); expect(access.calls.at(-1)!.pid).toBe(49);
  });
  it("redacts OAuth query parameters", () => expect(redactText("https://example.test/?access_token=abc&refresh_token=def&id_token=ghi&code=xyz&state=uvw")).not.toMatch(/abc|def|ghi|xyz|uvw/));
});
