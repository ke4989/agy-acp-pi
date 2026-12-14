import { afterEach, describe, expect, it, vi } from "vitest";
import { UsageService } from "../src/usage.ts";
import { AgentAccess } from "../src/agent-access.ts";
import type { AgentConfig } from "../src/config.ts";
const config: AgentConfig = { label: "AGY", command: "agy", args: ["acp"], env: {}, source: "agy-default" };
const fixture = JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: "Shared", buckets: [{ id: "five-hours", name: "Five hour", window: "5h", remaining_fraction: .7 }] }] } } });
const ok = (stdout = "") => ({ stdout, stderr: "" });
afterEach(() => vi.useRealTimers());
describe("automatic quota scheduling", () => {
  it("does not restart startup requests and keeps after-task/startup calls inside failure backoff", async () => {
    vi.useFakeTimers(); const cli = vi.fn().mockResolvedValueOnce(ok("1.5.29")).mockRejectedValue(new Error("network offline"));
    const service = new UsageService(() => config, () => ({ intervalSeconds: 30 }), vi.fn(), cli);
    service.start(); service.start(); await vi.advanceTimersByTimeAsync(0); expect(cli).toHaveBeenCalledTimes(2);
    await service.refresh("after-task"); await service.refresh("startup"); expect(cli).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(59999); expect(cli).toHaveBeenCalledTimes(2); await vi.advanceTimersByTimeAsync(1); expect(cli).toHaveBeenCalledTimes(3);
    await service.refresh("manual"); expect(cli).toHaveBeenCalledTimes(4); expect(service.snapshot.nextRetryAt).toBeDefined();
    await service.stop(); expect(vi.getTimerCount()).toBe(0);
  });
  it("caps exponential backoff and preserves the only scheduled timer on preferences changes", async () => {
    vi.useFakeTimers(); const cli = vi.fn().mockResolvedValueOnce(ok("1.5.29")).mockRejectedValue(new Error("offline"));
    const service = new UsageService(() => config, () => ({ intervalSeconds: 30 }), vi.fn(), cli); service.start(); await vi.advanceTimersByTimeAsync(0);
    for (const delay of [60000, 120000, 240000, 240000]) { await vi.advanceTimersByTimeAsync(delay); service.schedule(); service.schedule(); expect(vi.getTimerCount()).toBe(1); }
    expect(cli).toHaveBeenCalledTimes(6); await service.stop(); expect(vi.getTimerCount()).toBe(0);
  });
  it("does not resurrect work after shutdown, including a late CLI result", async () => {
    let finish!: (value: ReturnType<typeof ok>) => void;
    const cli = vi.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; })); const changed = vi.fn();
    const service = new UsageService(() => config, () => ({}), changed, cli); const pending = service.refresh(); const stopped = service.stop();
    const notifications = changed.mock.calls.length; finish(ok("1.5.29")); await stopped; await pending; service.start(); await service.refresh("after-task");
    expect(cli).toHaveBeenCalledOnce(); expect(changed).toHaveBeenCalledTimes(notifications); expect(service.snapshot.loading).toBe(false); expect(service.snapshot.data).toBeUndefined();
  });
  it("invalidates version discovery when the launch context changes", async () => {
    let selected = config; const cli = vi.fn(async (_config: AgentConfig, args: string[]) => ok(args[0] === "--version" ? "1.5.29" : fixture));
    const service = new UsageService(() => selected, () => ({ autoRefresh: false }), vi.fn(), cli); await service.refresh(); selected = { ...config, env: { HTTPS_PROXY: "http://127.0.0.1:1234" } }; await service.refresh();
    expect(cli.mock.calls.filter(call => call[1][0] === "--version")).toHaveLength(2); await service.stop();
  });
});
function authenticatedService() {
  let error: Error | undefined; let supported = true;
  const cli = vi.fn(async (_config: AgentConfig, args: string[]) => {
    if (args[0] === "--version") return ok("1.5.29");
    if (args[0] === "login" && args[1] === "--help") return ok(supported ? "--status" : "--no-browser");
    if (args[0] === "login") { if (error) throw error; return ok("Signed in"); }
    return ok(fixture);
  });
  const access = new AgentAccess(vi.fn(), cli);
  const service = new UsageService(() => config, () => ({ intervalSeconds: 30 }), vi.fn(), cli, access); access.onAuthenticationRequired = message => service.pauseAuthentication(message);
  return { service, access, cli, fail: (value?: Error) => { error = value; }, unsupported: () => { supported = false; } };
}
describe("authentication and background suspension", () => {
  it("applies the quota timeout to version, authentication and usage commands", async () => {
    const cli = vi.fn().mockImplementation(async (_config, args: string[]) => ok(args[0] === "--version" ? "agy v1.5.29" : args[0] === "login" ? "--status" : fixture));
    const access = new AgentAccess(vi.fn(), cli);
    const service = new UsageService(() => config, () => ({ autoRefresh: false, timeoutMs: 1234 }), vi.fn(), cli, access);
    try {
      await service.refresh();
      expect(service.snapshot.data).toBeDefined();
      expect(cli.mock.calls.map(call => call[1])).toEqual([["--version"], ["login", "--help"], ["login", "--status"], ["usage", "--json"]]);
      expect(cli.mock.calls.map(call => call[3])).toEqual([1234, 1234, 1234, 1234]);
    } finally { await service.stop(); }
  });
  it("pauses on explicit authentication errors in an otherwise successful JSON command response", async () => {
    const cli = vi.fn().mockResolvedValueOnce(ok("1.5.29")).mockResolvedValue(ok(JSON.stringify({status:"ERROR",error:{code:"AUTHENTICATION_REQUIRED"}})));
    const service = new UsageService(() => config, () => ({autoRefresh:false}), vi.fn(), cli); await service.refresh(); expect(service.snapshot).toMatchObject({backgroundPaused:true,pauseReason:"authentication",stale:true}); await service.stop();
  });
  it("retains cached quota, pauses all automatic entrypoints, and recovers only after an explicit successful refresh", async () => {
    vi.useFakeTimers(); const { service, cli, fail } = authenticatedService(); service.start(); await vi.advanceTimersByTimeAsync(0); const data = service.snapshot.data; expect(data).toBeDefined();
    fail(new Error("invalid_grant: refresh token revoked")); await vi.advanceTimersByTimeAsync(30000); expect(service.snapshot).toMatchObject({ backgroundPaused: true, pauseReason: "authentication", stale: true, loading: false }); expect(service.snapshot.data).toBe(data);
    const calls = cli.mock.calls.length; await service.refresh("after-task"); service.start(); service.schedule(); await vi.advanceTimersByTimeAsync(600000); await service.get(); expect(cli).toHaveBeenCalledTimes(calls); expect(vi.getTimerCount()).toBe(0);
    fail(); await service.get(true); expect(service.snapshot.backgroundPaused).toBeUndefined(); expect(service.snapshot.stale).toBe(false); expect(vi.getTimerCount()).toBe(1); await service.stop();
  });
  it("treats authentication-status network failure as a backoff event, not as invalid credentials", async () => {
    vi.useFakeTimers(); const { service, cli, fail } = authenticatedService(); fail(new Error("could not verify saved credentials: context deadline exceeded")); service.start(); await vi.advanceTimersByTimeAsync(0);
    expect(service.snapshot.backgroundPaused).not.toBe(true); expect(service.snapshot.failures).toBe(1); expect(cli.mock.calls.some(call => call[1][0] === "usage")).toBe(false);
    const count = cli.mock.calls.length; await service.refresh("after-task"); expect(cli).toHaveBeenCalledTimes(count); await service.stop();
  });
  it("allows manual usage on a CLI without status support while keeping automatic queries paused", async () => {
    vi.useFakeTimers(); const { service, cli, unsupported } = authenticatedService(); unsupported(); service.start(); await vi.advanceTimersByTimeAsync(0);
    expect(service.snapshot.pauseReason).toBe("auth-check-unavailable"); expect(cli.mock.calls.some(call => call[1][0] === "usage")).toBe(false);
    await service.refresh(); expect(service.snapshot.data).toBeDefined(); expect(service.snapshot.backgroundPaused).toBe(true); expect(vi.getTimerCount()).toBe(0); await service.stop();
  });
  it("pauses quota after an ACP authentication failure and preserves explicit recovery", async () => {
    const { service, access } = authenticatedService(); await service.refresh(); access.failed(config, new Error("ACP authentication required"));
    expect(service.snapshot.backgroundPaused).toBe(true); const before = access.calls.length; await service.refresh("after-task"); expect(access.calls).toHaveLength(before);
    await service.refresh(); expect(service.snapshot.backgroundPaused).toBeUndefined(); await service.stop();
  });
  it("two Pi runtimes each dispose their own timer and requests without affecting the other", async () => {
    vi.useFakeTimers(); const first = authenticatedService(), second = authenticatedService(); first.service.start(); second.service.start(); await vi.advanceTimersByTimeAsync(0); expect(vi.getTimerCount()).toBe(2);
    await first.service.stop(); const count = first.cli.mock.calls.length; await vi.advanceTimersByTimeAsync(30000); expect(first.cli).toHaveBeenCalledTimes(count); expect(second.cli.mock.calls.some(call => call[1][0] === "usage")).toBe(true); await second.service.stop(); expect(vi.getTimerCount()).toBe(0);
  });
});
