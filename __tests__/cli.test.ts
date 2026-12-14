import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.ts";
import type { AgentConfig } from "../src/config.ts";
const config: AgentConfig = { label: "fixture", command: process.execPath, args: [], env: { AGY_CLI_CHECK: "child-only" }, source: "environment" };
describe("short-lived CLI process lifecycle", () => {
  it("closes stdin and captures both output streams with a child-only environment", async () => {
    const spawned = vi.fn(); const result = await runCli(config, ["-e", "process.stdin.on('end',()=>{process.stdout.write(process.env.AGY_CLI_CHECK);process.stderr.write('diagnostic')});process.stdin.resume()"], undefined, 5000, spawned);
    expect(result).toEqual({ stdout: "child-only", stderr: "diagnostic" }); expect(spawned).toHaveBeenCalledWith(expect.any(Number)); expect(process.env.AGY_CLI_CHECK).toBeUndefined();
  });
  it("preserves a failed authentication diagnostic once without duplicating stderr", async () => {
    try { await runCli(config, ["-e", "process.stderr.write(['AUTHENTICATION','REQUIRED'].join('_'));process.exitCode=1"], undefined, 5000); throw new Error("Expected failure"); }
    catch (error) { expect(String(error).match(/AUTHENTICATION_REQUIRED/g)).toHaveLength(1); }
  });
  it("aborts an active child without leaving its process running", async () => {
    const controller = new AbortController(); let pid: number | undefined;
    const pending = runCli(config, ["-e", "setInterval(()=>{},1000)"], controller.signal, 5000, value => { pid = value; });
    const assertion = expect(pending).rejects.toThrow(); controller.abort(); await assertion; expect(pid).toBeTypeOf("number");
    await vi.waitFor(() => expect(() => process.kill(pid!, 0)).toThrow(), { timeout: 3000 });
  });
  it("does not misclassify an externally terminated child as a timeout", async () => {
    let pid: number | undefined;const pending=runCli(config,["-e","setInterval(()=>{},1000)"],undefined,5000,value=>{pid=value;});const check=expect(pending).rejects.toMatchObject({kind:"cli_error"});process.kill(pid!,"SIGTERM");await check;
  });
  it("terminates a child that exceeds its timeout", async () => {
    let pid: number | undefined; await expect(runCli(config, ["-e", "setInterval(()=>{},1000)"], undefined, 100, value => { pid = value; })).rejects.toThrow("AGY CLI command deadline expired after 100ms");
    await vi.waitFor(() => expect(() => process.kill(pid!, 0)).toThrow(), { timeout: 3000 });
  });
});
