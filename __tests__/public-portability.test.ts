import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { findAgentCommand, resolveAgentConfig, type AgentConfig } from "../src/config.ts";
import { inheritedPort, proxyLabel, readSettings, saveSettings, withProxy } from "../src/settings.ts";
import { AgyExecutor } from "../src/executor.ts";
import { AgentAccess } from "../src/agent-access.ts";
import { runCli } from "../src/cli.ts";
import { runAcpTask } from "../src/acp-runner.ts";
import { UsageService } from "../src/usage.ts";
import { AcpAdapterError } from "../src/errors.ts";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

afterEach(() => vi.unstubAllEnvs());
describe("public proxy and executable compatibility", () => {
  it("keeps executable precedence and optional legacy environment import", () => {
    const env = { AGY_ACP_COMMAND: "preferred-launcher", PI_ACP_COMMAND: "legacy-launcher", PI_ACP_ENV: "invalid JSON" };
    expect(resolveAgentConfig(env).command).toBe("preferred-launcher");
    expect(resolveAgentConfig(env).env).toEqual({});
    expect(resolveAgentConfig(env, { command: "configured-launcher", inheritPiAcpEnv: false }).command).toBe("configured-launcher");
    expect(() => resolveAgentConfig(env, { inheritPiAcpEnv: true })).toThrow("JSON object");
    expect(resolveAgentConfig({ ...env, AGY_ACP_INHERIT_PI_ACP_ENV: "1" }, { inheritPiAcpEnv: false }).env).toEqual({});
  });
  it("discovers Windows shims with spaces and POSIX executables using platform paths", () => {
    const win = "C:\\Tools With Spaces\\agy.cmd", unix = "/opt/tools/agy";
    expect(findAgentCommand({ PATH: '"C:\\Tools With Spaces";C:\\Other' }, "win32", path => path === win)).toBe(win);
    expect(findAgentCommand({ PATH: "/opt/tools:/usr/bin" }, "linux", path => path === unix)).toBe(unix);
    expect(findAgentCommand({ PATH: "" }, "darwin", () => false)).toBe("agy");
  });
  it("keeps remote URLs, child-only overrides and NO_PROXY without requiring a local port", () => {
    const base = resolveAgentConfig({ PI_ACP_ENV: '{"HTTPS_PROXY":"socks5://proxy.example:1080","NO_PROXY":"internal.example"}' }, { inheritPiAcpEnv: true });
    expect(inheritedPort(base)).toBeUndefined(); expect(proxyLabel(base)).toBe("proxy.example:1080"); expect(withProxy(base)).toBe(base);
    const child = withProxy(base, undefined, "https://other.example:8080");
    expect(child.env).toMatchObject({ HTTPS_PROXY: "https://other.example:8080", https_proxy: "https://other.example:8080", NO_PROXY: "internal.example" });
    expect(base.env.HTTPS_PROXY).toBe("socks5://proxy.example:1080"); expect(() => withProxy(base, 8080, "http://proxy.example")).toThrow("not both");
  });
  it("applies task then session then persistent overrides and otherwise injects no fixed proxy", () => {
    vi.stubEnv("PI_ACP_ENV", "ignored legacy value"); vi.stubEnv("AGY_ACP_INHERIT_PI_ACP_ENV", "0");
    const e = new AgyExecutor({} as ExtensionAPI, resolve(tmpdir(), "unused-agy-public-settings.json"));
    expect(e.childConfig().env).toEqual({});
    e.settings = { proxy: "socks5://persistent.example:1080" }; expect(e.childConfig().env.HTTPS_PROXY).toBe("socks5://persistent.example:1080");
    e.sessionOverrides = { proxy: "https://session.example:8443" }; expect(e.childConfig().env.HTTPS_PROXY).toBe("https://session.example:8443");
    expect(e.childConfig(8080).env.HTTPS_PROXY).toBe("http://127.0.0.1:8080");
    expect(e.childConfig(undefined, "http://task.example:8081").env.HTTPS_PROXY).toBe("http://task.example:8081");
    e.sessionOverrides = {}; expect(e.childConfig().env.HTTPS_PROXY).toBe("socks5://persistent.example:1080"); e.settings = {}; expect(e.childConfig().env).toEqual({});
  });
  it("preserves launcher/URL/legacy settings when saving new budget settings", () => {
    const path = resolve(mkdtempSync(resolve(tmpdir(), "agy-public-settings-")), "agy-acp.json");
    saveSettings(path, { command: "custom-launcher", proxy: "socks5://proxy.example:1080", inheritPiAcpEnv: true, timeoutMs: 0, permission: { reviewer: { type: "main", timeoutMs: 600000, maxTokens: 2000 } } });
    expect(readSettings(path)).toMatchObject({ command: "custom-launcher", proxy: "socks5://proxy.example:1080", inheritPiAcpEnv: true, timeoutMs: 0, permission: { reviewer: { timeoutMs: 600000, maxTokens: 2000 } } });
    const before = readFileSync(path, "utf8"); expect(() => saveSettings(path, { timeoutMs: -1 })).toThrow(); expect(readFileSync(path, "utf8")).toBe(before);
  });
  it("inherits process proxy values in the CLI child without mutating the parent", async () => {
    vi.stubEnv("HTTPS_PROXY", "http://environment.example:8080");
    const config: AgentConfig = { label: "fixture", command: process.execPath, args: [], env: {}, source: "environment" };
    expect((await runCli(config, ["-p", "process.env.HTTPS_PROXY"])).stdout.trim()).toBe("http://environment.example:8080");
    expect(process.env.HTTPS_PROXY).toBe("http://environment.example:8080");
  });
  it("classifies spawn failure and bounded output as CLI errors", async () => {
    const config: AgentConfig = { label: "fixture", command: resolve(tmpdir(), "agy-launcher-that-does-not-exist"), args: [], env: {}, source: "environment" };
    await expect(runCli(config, [])).rejects.toMatchObject({ kind: "cli_error" });
    await expect(runCli({ ...config, command: process.execPath }, ["-e", "process.stdout.write('x'.repeat(1100000))"])).rejects.toMatchObject({ kind: "cli_error" });
  });
});

describe.runIf(process.platform === "win32")("real Windows command-shim launches", () => {
  function shim(script?: string): AgentConfig {
    const directory = mkdtempSync(resolve(tmpdir(), "agy public shim "));
    const command = resolve(directory, "agy.cmd");
    writeFileSync(command, `@echo off\r\n"${process.execPath}" ${script ? `"${script}" ` : ""}%*\r\n`);
    return { label: "shim fixture", command, args: ["acp"], env: {}, source: "environment" };
  }
  it("runs CLI arguments through a .cmd path containing spaces", async () => {
    expect((await runCli(shim(), ["-p", "JSON.stringify(process.argv.slice(1))", "argument with spaces"])).stdout).toContain("argument with spaces");
  });
  it("bounds a CLI timeout through a Windows shim", async () => {
    const started = Date.now();
    await expect(runCli(shim(), ["-e", "setTimeout(()=>{},5000)"], undefined, 100)).rejects.toMatchObject({ kind: "cli_timeout" });
    expect(Date.now() - started).toBeLessThan(4500);
  }, 10000);
  it("completes an ACP task through the same shim mechanism", async () => {
    const config = { ...shim(), args: [resolve("__tests__/fixtures/fake-agent.mjs")], env: { FAKE_ACP_MODE: "happy" } };
    const result = await runAcpTask({ config, cwd: process.cwd(), task: "Return fixture output", signal: new AbortController().signal, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
    expect(result.text).toBe("hello world");
  });
  it.each(["cancel","deadline","transport"])("reaps the inner ACP process after %s through a Windows shim", async reason => {
    const log = resolve(mkdtempSync(resolve(tmpdir(), "agy shim exit ")), "events.jsonl");
    const events = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
    const config = { ...shim(), args: [resolve("__tests__/fixtures/fake-agent.mjs")], env: { FAKE_ACP_MODE: "ignore-term", FAKE_ACP_LOG: log } };
    const controller = new AbortController(); let child: ChildProcessWithoutNullStreams | undefined, innerPid: number | undefined;
    const pending = runAcpTask({ config, cwd: process.cwd(), task: "Wait", signal: controller.signal, onSpawn: value => { child = value; }, requestPermission: async () => ({ outcome: { outcome: "cancelled" } }) });
    const check = expect(pending).rejects.toThrow();
    try {
      await vi.waitFor(() => expect(events().some(event => event.event === "session/prompt")).toBe(true));
      innerPid = events().find(event => event.event === "child-env")?.pid; expect(innerPid).toBeTypeOf("number");
      if (reason === "transport") child!.stdout.push(null);
      else controller.abort(reason === "deadline" ? new AcpAdapterError("Fixture task deadline", undefined, { kind: "task_timeout" }) : undefined);
      await check;
      await vi.waitFor(() => expect(() => process.kill(innerPid!, 0)).toThrow(), { timeout: 500 });
    } finally { controller.abort(); if (innerPid) { try { process.kill(innerPid, "SIGKILL"); } catch {} } await pending.catch(() => {}); }
  });
  it("checks authentication and queries quota through an official-shaped shim", async () => {
    const directory = mkdtempSync(resolve(tmpdir(), "agy public auth ")); const script = resolve(directory, "cli.mjs");
    writeFileSync(script, `const args=process.argv.slice(2);console.log(args[0]==='login'?(args[1]==='--help'?'--status Check authentication':'Signed in'):args[0]==='--version'?'1.5.30':JSON.stringify({status:'SUCCESS',command:{name:'usage',data:{groups:[{name:'fixture',description:'Models within this group: fixture-model',buckets:[{id:'weekly',name:'Weekly',window:'weekly',remaining_fraction:0}]}]}}}));`);
    const config = shim(script), access = new AgentAccess(), usage = new UsageService(() => config, () => ({ timeoutMs: 5000 }), () => {}, runCli, access);
    try { await access.ensure(config, "fixture"); const snapshot = await usage.refresh("manual"); expect(snapshot.error).toBeUndefined(); expect(snapshot.data?.groups[0]?.name).toBe("fixture"); expect(snapshot.data?.groups[0]?.buckets[0]?.remainingFraction).toBe(0); expect(access.calls.some(call => call.source.includes("auth"))).toBe(true); }
    finally { await usage.stop(); }
  });
});
