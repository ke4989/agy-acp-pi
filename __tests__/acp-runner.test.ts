import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as acp from "@agentclientprotocol/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACP_REQUEST_TIMEOUT_MS, cleanupAcpResources, runAcpTask } from "../src/acp-runner.ts";
import type { EstablishedAcpSession } from "../src/acp-runner.ts";
import type { AgentConfig } from "../src/config.ts";
import { AcpAdapterError, AcpCancelledError } from "../src/errors.ts";
import { requestPermissionFromPi } from "../src/permissions.ts";
import { assertAcpReviewMode } from "../src/cli-permission-policy.ts";

const fixture = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures/fake-agent.mjs");
const tempDirs: string[] = [];

interface FixtureEvent {
  event: string;
  [key: string]: unknown;
}

function fixtureRun(mode: string): {
  config: AgentConfig;
  readEvents(): FixtureEvent[];
} {
  const directory = mkdtempSync(resolve(tmpdir(), "pi-acp-delegate-"));
  tempDirs.push(directory);
  const logPath = resolve(directory, "events.jsonl");
  return {
    config: {
      label: "Fixture ACP",
      command: process.execPath,
      args: [fixture],
      env: { FAKE_ACP_MODE: mode, FAKE_ACP_LOG: logPath },
      source: "environment",
    },
    readEvents() {
      if (!existsSync(logPath)) return [];
      return readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line) as FixtureEvent);
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("runAcpTask", () => {
  it.each(["unsafe-mode","unsafe-mode-hang","unsafe-mode-permission"])("fails unsafe mode updates instead of letting SDK notification handling swallow the guard (%s)",async mode=>{
    const fixtureProcess=fixtureRun(mode),permission=vi.fn(async()=>({outcome:{outcome:"cancelled" as const}}));
    await expect(runAcpTask({task:"Work",cwd:".",config:fixtureProcess.config,requestPermission:permission,onConfigured:configuration=>assertAcpReviewMode({...fixtureProcess.config,source:"agy-default"},configuration.options)})).rejects.toMatchObject({kind:"acp_configuration",message:expect.stringContaining("bypasses review")});
    expect(permission).not.toHaveBeenCalled();
  });
  it.each([["hang-initialize","initialize"],["hang-new","session/new"],["hang-config","session/set_config_option"]])("bounds independent %s requests without a task deadline",async(mode,event)=>{
    const fixtureProcess=fixtureRun(mode!);const nativeTimeout=globalThis.setTimeout;let expire:()=>void=()=>{throw new Error("No setup deadline was armed");};
    vi.spyOn(globalThis,"setTimeout").mockImplementation(((handler:()=>void,ms?:number,...args:unknown[])=>{if(ms===ACP_REQUEST_TIMEOUT_MS)expire=handler;return nativeTimeout(handler,ms,...args);}) as typeof setTimeout);
    let child:ChildProcessWithoutNullStreams|undefined;const pending=runAcpTask({task:"Work",cwd:".",config:fixtureProcess.config,model:mode==="hang-config"?"hydrogen":undefined,requestPermission:async()=>({outcome:{outcome:"cancelled"}}),onSpawn:spawned=>{child=spawned;}});const check=expect(pending).rejects.toMatchObject({kind:"acp_timeout",message:expect.stringContaining(event!)});
    await waitForEvent(fixtureProcess.readEvents,event!);expire();await check;expect(child?.exitCode!==null||child?.signalCode!==null).toBe(true);
  });
  it.each(["exit-prompt","stdout-eof"])("ends unlimited %s work on process exit or injected stream EOF",async mode=>{
    const fixtureProcess=fixtureRun(mode==="stdout-eof"?"hang":mode);let child:ChildProcessWithoutNullStreams|undefined;await expect(runAcpTask({task:"Work",cwd:".",config:fixtureProcess.config,requestPermission:async()=>({outcome:{outcome:"cancelled"}}),onState:state=>{if(mode==="stdout-eof"&&state==="Running")child!.stdout.push(null);},onSpawn:spawned=>{child=spawned;}})).rejects.toMatchObject({kind:"acp_connection"});expect(child?.exitCode!==null||child?.signalCode!==null).toBe(true);
  });
  it.each([["network-timeout","agent_error"],["network-failed","agent_error"],["generic-timeout","agent_error"]])("reports actual source for %s",async(mode,kind)=>{
    const fixtureProcess=fixtureRun(mode!);await expect(runAcpTask({task:"Work",cwd:".",config:fixtureProcess.config,requestPermission:async()=>({outcome:{outcome:"cancelled"}})})).rejects.toMatchObject({kind});
  });
  it.each([["tool-failure",1],["tool-recovered",0]] as const)("keeps %s evidence separate from normal agent turn completion",async(mode,count)=>{
    const fixtureProcess=fixtureRun(mode);const result=await runAcpTask({task:"Work",cwd:".",config:fixtureProcess.config,requestPermission:async()=>({outcome:{outcome:"cancelled"}})});expect(result.details.toolFailures).toHaveLength(count);expect(result.details.stopReason).toBe("end_turn");
  });
  it("does not attribute historical replay tool failures to the resumed invocation",async()=>{
    const fixtureProcess=fixtureRun("replay-failed-tool");const result=await runAcpTask({task:"Clean followup",cwd:".",config:fixtureProcess.config,sessionId:"persisted",requestPermission:async()=>({outcome:{outcome:"cancelled"}})});expect(fixtureProcess.readEvents().some(event=>event.event==="session/resume")).toBe(true);expect(result.details.toolFailures).toEqual([]);expect(result.details.updates.some(event=>event.toolCallId==="historic-failure")).toBe(false);
  });
  it("removes abort listeners and setup timers after successful requests",async()=>{
    const fixtureProcess=fixtureRun("happy"),controller=new AbortController();const add=vi.spyOn(controller.signal,"addEventListener"),remove=vi.spyOn(controller.signal,"removeEventListener");await runAcpTask({task:"Work",cwd:".",config:fixtureProcess.config,signal:controller.signal,requestPermission:async()=>({outcome:{outcome:"cancelled"}})});expect(add.mock.calls.filter(call=>call[0]==="abort").length).toBe(remove.mock.calls.filter(call=>call[0]==="abort").length);
  });
  it("runs the ACP v1 happy flow and closes an advertised session", async () => {
    const fixtureProcess = fixtureRun("happy");
    let child: ChildProcessWithoutNullStreams | undefined;
    let established: EstablishedAcpSession | undefined;

    const result = await runAcpTask({
      task: "  inspect the project  ",
      cwd: ".",
      config: fixtureProcess.config,
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      onSpawn: spawned => { child = spawned; },
      onSessionEstablished: session => { established = session; },
    });

    expect(result.text).toBe("hello world");
    expect(result.details).toMatchObject({
      agent: "pi-acp-test-agent",
      cwd: process.cwd(),
      stopReason: "end_turn",
    });
    expect(result.details).not.toHaveProperty("stderr");
    expect(established).toEqual({ sessionId: "fake-session", resumable: true });
    expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true);

    const events = fixtureProcess.readEvents();
    const initialize = events.find(event => event.event === "initialize");
    expect(initialize).toMatchObject({
      protocolVersion: acp.PROTOCOL_VERSION,
    });
    expect(initialize?.clientInfo).toEqual({ name: "agy-acp", version: "0.1.2" });
    expect(events.find(event => event.event === "session/new")).toMatchObject({
      cwd: process.cwd(),
      mcpServers: [],
    });
    expect(events.find(event => event.event === "session/prompt")).toMatchObject({
      sessionId: "fake-session",
      prompt: [{ type: "text", text: "inspect the project" }],
    });
    expect(events.find(event => event.event === "session/close")).toMatchObject({
      sessionId: "fake-session",
    });
  });

  it("resumes a supplied session without creating or loading one", async () => {
    const fixtureProcess = fixtureRun("happy");
    const result = await runAcpTask({
      task: "continue the work",
      cwd: process.cwd(),
      config: fixtureProcess.config,
      sessionId: "persisted-session",
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    });

    expect(result.text).toBe("hello world");
    const events = fixtureProcess.readEvents();
    expect(events.find(event => event.event === "session/resume")).toMatchObject({
      sessionId: "persisted-session",
      cwd: process.cwd(),
      mcpServers: [],
    });
    expect(events.some(event => event.event === "session/new")).toBe(false);
    expect(events.some(event => event.event === "session/load")).toBe(false);
    expect(events.find(event => event.event === "session/prompt")).toMatchObject({
      sessionId: "persisted-session",
    });
    expect(events.find(event => event.event === "session/close")).toMatchObject({
      sessionId: "persisted-session",
    });
  });

  it("keeps new sessions stateless when resume is not advertised", async () => {
    const fixtureProcess = fixtureRun("no-resume");
    let established: EstablishedAcpSession | undefined;

    const result = await runAcpTask({
      task: "one shot",
      cwd: process.cwd(),
      config: fixtureProcess.config,
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      onSessionEstablished: session => { established = session; },
    });

    expect(result.text).toBe("hello world");
    expect(established).toEqual({ sessionId: "fake-session", resumable: false });
    expect(fixtureProcess.readEvents().some(event => event.event === "session/new")).toBe(true);
  });

  it("rejects a stored session when resume is no longer advertised", async () => {
    const fixtureProcess = fixtureRun("no-resume");
    let child: ChildProcessWithoutNullStreams | undefined;

    await expect(runAcpTask({
      task: "continue",
      cwd: process.cwd(),
      config: fixtureProcess.config,
      sessionId: "persisted-session",
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      onSpawn: spawned => { child = spawned; },
    })).rejects.toThrow("does not advertise session/resume");

    const events = fixtureProcess.readEvents();
    expect(events.some(event => event.event === "session/new")).toBe(false);
    expect(events.some(event => event.event === "session/prompt")).toBe(false);
    expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true);
  });

  it("propagates session/resume failure without creating a replacement", async () => {
    const fixtureProcess = fixtureRun("resume-error");

    await expect(runAcpTask({
      task: "continue",
      cwd: process.cwd(),
      config: fixtureProcess.config,
      sessionId: "missing-session",
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    })).rejects.toThrow(
      /Failed to resume stored ACP session "missing-session".*fixture cannot resume that session/s,
    );

    const events = fixtureProcess.readEvents();
    expect(events.some(event => event.event === "session/resume")).toBe(true);
    expect(events.some(event => event.event === "session/new")).toBe(false);
    expect(events.some(event => event.event === "session/prompt")).toBe(false);
  });

  it("does not close a session when close is not advertised", async () => {
    const fixtureProcess = fixtureRun("no-close");
    await runAcpTask({
      task: "test",
      cwd: process.cwd(),
      config: fixtureProcess.config,
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    });
    expect(fixtureProcess.readEvents().some(event => event.event === "session/close")).toBe(false);
  });

  it("rejects an exact protocol version mismatch", async () => {
    const fixtureProcess = fixtureRun("protocol-mismatch");
    await expect(runAcpTask({
      task: "test",
      cwd: process.cwd(),
      config: fixtureProcess.config,
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    })).rejects.toThrow(
      `ACP protocol version mismatch: expected ${acp.PROTOCOL_VERSION}, received ${acp.PROTOCOL_VERSION + 1}`,
    );
  });

  it("returns the exact permission option selected through Pi UI", async () => {
    const fixtureProcess = fixtureRun("permission");
    const result = await runAcpTask({
      task: "request permission",
      cwd: process.cwd(),
      config: fixtureProcess.config,
      requestPermission: request => requestPermissionFromPi(
        request,
        {
          mode: "tui",
          hasUI: true,
          ui: { select: async (_title, options) => options[1] },
        },
        new AbortController().signal,
      ),
    });

    expect(JSON.parse(result.text)).toEqual({
      outcome: { outcome: "selected", optionId: "deny-exact" },
    });
    expect(fixtureProcess.readEvents().find(event => event.event === "permission-response"))
      .toMatchObject({ outcome: { outcome: "selected", optionId: "deny-exact" } });
  });

  it.each(["hang", "ignore-term"])(
    "sends session/cancel and reaps an aborted %s child",
    async mode => {
      const fixtureProcess = fixtureRun(mode);
      const controller = new AbortController();
      let child: ChildProcessWithoutNullStreams | undefined;
      let established: EstablishedAcpSession | undefined;
      const run = runAcpTask({
        task: "wait",
        cwd: process.cwd(),
        config: fixtureProcess.config,
        signal: controller.signal,
        requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
        onSpawn: spawned => { child = spawned; },
        onSessionEstablished: session => { established = session; },
      });

      await waitForEvent(fixtureProcess.readEvents, "session/prompt");
      controller.abort();
      await expect(run).rejects.toBeInstanceOf(AcpCancelledError);

      const events = fixtureProcess.readEvents();
      expect(events.find(event => event.event === "session/cancel")).toMatchObject({
        sessionId: "fake-session",
      });
      expect(events.find(event => event.event === "session/close")).toMatchObject({
        sessionId: "fake-session",
      });
      expect(established).toEqual({ sessionId: "fake-session", resumable: true });
      expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true);
      if (mode === "ignore-term" && process.platform !== "win32") {
        expect(events.some(event => event.event === "sigterm")).toBe(true);
        expect(child?.signalCode).toBe("SIGKILL");
      }
    },
    5_000,
  );

  it("includes bounded RequestError data from session/new", async () => {
    const fixtureProcess = fixtureRun("session-new-error");
    let failure: unknown;
    try {
      await runAcpTask({
        task: "test",
        cwd: process.cwd(),
        config: fixtureProcess.config,
        requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(AcpAdapterError);
    const message = (failure as AcpAdapterError).message;
    expect(message).toContain("Internal error");
    expect(message).toContain("actionable fixture detail");
    expect(message.length).toBeLessThanOrEqual(2_100);
  });

  it.each(["early-exit", "malformed"])(
    "includes bounded stderr when the %s transport fails",
    async mode => {
      const fixtureProcess = fixtureRun(mode);
      let failure: unknown;
      try {
        await runAcpTask({
          task: "test",
          cwd: process.cwd(),
          config: fixtureProcess.config,
          requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
        });
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(AcpAdapterError);
      const error = failure as AcpAdapterError;
      expect(error.message).toContain("ACP stderr:");
      expect(error.message).toContain(mode === "early-exit"
        ? "early fixture failure"
        : "malformed fixture diagnostic");
      expect(error.stderr?.length).toBeLessThanOrEqual(2_024);
    },
  );
});

describe("cleanupAcpResources", () => {
  it("continues transport and process cleanup after every session-close failure mode", async () => {
    const closeFailures: Array<() => Promise<unknown>> = [
      () => { throw new Error("synchronous close failure"); },
      () => Promise.reject(new Error("asynchronous close failure")),
      () => new Promise(() => {}),
    ];

    for (const closeSession of closeFailures) {
      const calls: string[] = [];
      await cleanupAcpResources({
        closeSession: () => {
          calls.push("session");
          return closeSession();
        },
        closeConnection: () => { calls.push("connection"); },
        terminateProcess: async () => { calls.push("process"); },
      }, 1);
      expect(calls).toEqual(["session", "connection", "process"]);
    }
  });

  it("still terminates the process when transport closure throws synchronously", async () => {
    const terminateProcess = vi.fn(async () => {});

    await expect(cleanupAcpResources({
      closeConnection: () => { throw new Error("transport close failure"); },
      terminateProcess,
    })).rejects.toThrow("transport close failure");
    expect(terminateProcess).toHaveBeenCalledOnce();
  });
});

async function waitForEvent(readEvents: () => FixtureEvent[], name: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (readEvents().some(event => event.event === name)) return;
    await new Promise(resolveDelay => setTimeout(resolveDelay, 10));
  }
  throw new Error(`Timed out waiting for fixture event ${name}`);
}
