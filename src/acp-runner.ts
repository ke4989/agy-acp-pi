import { resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import * as acp from "@agentclientprotocol/sdk";
import type { AgentConfig } from "./config.ts";
import { AcpProcess } from "./acp-process.ts";
import { PACKAGE_VERSION } from "./version.ts";
import { configureSession, snapshot, type Configuration, type ConfigOption } from "./session-config.ts";
import { assertTaskOutcome } from "./task-outcome.ts";
import { AcpAdapterError, AcpCancelledError, asAdapterError, errorMessage, failureKind, type FailureKind } from "./errors.ts";
import {
  UpdateCollector,
  type AcpDelegateDetails,
  type PartialToolResult,
} from "./update-collector.ts";

function withSessionMode(options: ConfigOption[], value: string): ConfigOption[] {
  const mode = options.find(option => option.category === "mode");
  return mode ? options.map(option => option === mode && option.type === "select" ? { ...option, currentValue: value } : option)
    : [...options, { id: "acp-session-mode", name: "Mode", category: "mode", type: "select", currentValue: value, options: [] }];
}
export const ACP_REQUEST_TIMEOUT_MS = 30_000;
const CANCEL_GRACE_MS = 300;
const CLOSE_GRACE_MS = 300;
const CLIENT_INFO: acp.Implementation = { name: "agy-acp", version: PACKAGE_VERSION };

export interface AcpRunResult {
  readonly text: string;
  readonly details: AcpDelegateDetails;
}

export interface EstablishedAcpSession {
  readonly sessionId: string;
  readonly resumable: boolean;
}

export interface AcpRunOptions {
  readonly task: string;
  readonly cwd: string;
  readonly config: AgentConfig;
  readonly signal?: AbortSignal;
  readonly onUpdate?: (result: PartialToolResult) => void;
  readonly requestPermission: (
    request: acp.RequestPermissionRequest,
  ) => Promise<acp.RequestPermissionResponse>;
  readonly isCurrent?: () => boolean;
  readonly onSpawn?: (child: ChildProcessWithoutNullStreams) => void;
  readonly sessionId?: string;
  readonly onSessionEstablished?: (session: EstablishedAcpSession) => void;
  readonly model?: string;
  readonly effort?: string;
  readonly inspectOnly?: boolean;
  readonly onState?: (state: "Connecting" | "Configuring" | "Running") => void;
  readonly onConfigured?: (configuration: Configuration) => void;
  readonly onActivity?: () => void;
  readonly onBeforePrompt?: () => void;
}

async function requestBeforeAbort<T>(request: Promise<T>, signal?: AbortSignal, disconnected?: Promise<never>, requestName?: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(new AcpCancelledError());
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    if (requestName) timer = setTimeout(() => reject(new AcpAdapterError(`AGY did not answer the ${requestName} request within ${ACP_REQUEST_TIMEOUT_MS} ms (connection and setup deadline; this is not proof of a network problem)`, undefined, { kind: "acp_timeout" })), ACP_REQUEST_TIMEOUT_MS);
  });
  try { return await Promise.race([request, stopped, ...(disconnected ? [disconnected] : [])]); }
  finally { if (onAbort) signal?.removeEventListener("abort", onAbort); clearTimeout(timer); }
}

async function boundedRequest<T>(request: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([request, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), timeoutMs); })]); }
  finally { clearTimeout(timer); }
}

interface AcpCleanupResources {
  readonly closeSession?: () => Promise<unknown>;
  readonly closeConnection?: () => void;
  readonly terminateProcess?: () => Promise<unknown>;
}

/** @internal Exported for focused cleanup regression tests. */
export async function cleanupAcpResources(
  resources: AcpCleanupResources,
  closeGraceMs = CLOSE_GRACE_MS,
): Promise<void> {
  if (resources.closeSession) {
    await boundedRequest(
      Promise.resolve().then(resources.closeSession),
      closeGraceMs,
    ).catch(() => undefined);
  }
  try {
    resources.closeConnection?.();
  } finally {
    if (resources.terminateProcess) await resources.terminateProcess();
  }
}

export async function runAcpTask(options: AcpRunOptions): Promise<AcpRunResult> {
  const task = options.task.trim();
  if (!task && !options.inspectOnly) throw new AcpAdapterError("The AGY task is empty.");
  const cwd = resolve(options.cwd);
  const collector = new UpdateCollector({
    agent: options.config.label,
    cwd,
    ...(options.onUpdate ? { onUpdate: options.onUpdate } : {}),
    ...(options.isCurrent ? { isCurrent: options.isCurrent } : {}),
  });

  let process: AcpProcess | undefined;
  let connection: ReturnType<ReturnType<typeof acp.client>["connect"]> | undefined;
  let sessionId: string | undefined;
  let closeSession: (() => Promise<unknown>) | undefined;
  let cancelled = false;
  let cancelSent = false;
  let configOptions: ConfigOption[] = [];
  let configuration: Configuration | undefined;
  let reportedMode: string | undefined;
  let initialMode: string | undefined;
  const earlyModes: (string | undefined)[] = [];
  let expectedConfiguration: Configuration | undefined;
  const toolCalls = new Map<string, acp.ToolCallUpdate>();
  const replaying = { value: true };
  const startedAt = Date.now();
  let phase: FailureKind = "acp_connection";
  let transportClosed = false;
  let notificationError: AcpAdapterError | undefined;
  let rejectNotification!: (error: AcpAdapterError) => void;
  const notificationFailed = new Promise<never>((_, reject) => { rejectNotification = reject; });
  notificationFailed.catch(() => {});

  try {
    options.onState?.("Connecting");
    if (options.signal?.aborted) throw new AcpCancelledError();
    process = await AcpProcess.start({
      config: options.config,
      cwd,
      ...(options.onSpawn ? { onSpawn: options.onSpawn } : {}),
    });
    const stream = acp.ndJsonStream(
      Writable.toWeb(process.child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(process.child.stdout) as unknown as ReadableStream<Uint8Array>,
    );

    connection = acp.client({ name: "agy-acp" })
      .onNotification(acp.methods.client.session.update, context => {
        options.onActivity?.();
        const update = context.params.update;
        if (update.sessionUpdate === "config_option_update" || update.sessionUpdate === "current_mode_update") {
          if (!configuration) {
            const value = update.sessionUpdate === "current_mode_update" ? update.currentModeId : update.configOptions.find(option => option.category === "mode")?.currentValue;
            earlyModes.push(typeof value === "string" ? value : undefined);
          }
          if (update.sessionUpdate === "config_option_update") { configOptions = update.configOptions; reportedMode = undefined; }
          else { reportedMode = update.currentModeId; configOptions = withSessionMode(configOptions, reportedMode); }
          if (configuration) {
            try { configuration = snapshot(configOptions, options); options.onConfigured?.(configuration); }
            catch (error) { notificationError = asAdapterError(error, "", "acp_configuration"); rejectNotification(notificationError); }
          }
        }
        if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
          const previous = toolCalls.get(update.toolCallId) ?? { toolCallId: update.toolCallId };
          toolCalls.set(update.toolCallId, { ...previous, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value != null)) });
        }
        if (!replaying.value) collector.accept(update);
      })
      .onRequest(acp.methods.client.session.requestPermission, async context => {
        if (notificationError || options.signal?.aborted || options.isCurrent?.() === false) {
          return { outcome: { outcome: "cancelled" } };
        }
        options.onActivity?.();
        const requested = context.params.toolCall;
        const previous = toolCalls.get(requested.toolCallId);
        const toolCall = { ...previous, ...Object.fromEntries(Object.entries(requested).filter(([, value]) => value != null)), toolCallId: requested.toolCallId };
        try { return await options.requestPermission({ ...context.params, toolCall }); }
        catch (error) {
          notificationError ??= asAdapterError(error, "", "acp_configuration");
          rejectNotification(notificationError);
          return { outcome: { outcome: "cancelled" } };
        }
      })
      .connect(stream);

    const activeConnection = connection, activeProcess = process;
    const disconnected: Promise<never> = Promise.race([
      notificationFailed,
      activeConnection.closed.then(() => { transportClosed = true; throw new AcpAdapterError("The connection to AGY closed before the request finished.", undefined, { kind: "acp_connection" }); }),
      activeProcess.exit.then(async exit => { await boundedRequest(activeConnection.closed, CLOSE_GRACE_MS); throw new AcpAdapterError(`AGY exited before the request finished (code ${exit.code}, signal ${exit.signal}).`, undefined, { kind: "acp_connection" }); }),
    ]);
    disconnected.catch(() => {});
    const agent = connection.agent;
    const initialized = await requestBeforeAbort(agent.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: CLIENT_INFO,
    }), options.signal, disconnected, "initialize");
    if (initialized.protocolVersion !== acp.PROTOCOL_VERSION) {
      throw new AcpAdapterError(
        "ACP protocol version mismatch: expected " + acp.PROTOCOL_VERSION +
          ", received " + initialized.protocolVersion,
        undefined, { kind: "acp_configuration" },
      );
    }

    const supportsResume = initialized.agentCapabilities?.sessionCapabilities?.resume != null;
    const supportsClose = initialized.agentCapabilities?.sessionCapabilities?.close != null;
    if (options.sessionId) {
      if (!supportsResume) {
        throw new AcpAdapterError(
          `Stored ACP session "${options.sessionId}" cannot be resumed because ` +
            `${options.config.label} does not advertise session/resume. Run /agy new to reset it.`,
        );
      }
      try {
        const resumed = await requestBeforeAbort(agent.request(acp.methods.agent.session.resume, {
          sessionId: options.sessionId,
          cwd,
          mcpServers: [],
        }), options.signal, disconnected, "session/resume");
        configOptions = resumed.configOptions ?? configOptions;
        initialMode = resumed.modes?.currentModeId;
      } catch (error) {
        if (error instanceof AcpCancelledError || options.signal?.aborted) throw error;
        throw new AcpAdapterError(
          `Failed to resume stored ACP session "${options.sessionId}": ${errorMessage(error)}`,
          undefined,
          { cause: error instanceof Error ? error : undefined, kind: failureKind(error, "acp_connection") },
        );
      }
      sessionId = options.sessionId;
    } else {
      const session = await requestBeforeAbort(agent.request(acp.methods.agent.session.new, {
        cwd,
        mcpServers: [],
      }), options.signal, disconnected, "session/new");
      sessionId = session.sessionId;
      configOptions = session.configOptions ?? configOptions;
      initialMode = session.modes?.currentModeId;
      if (supportsClose) {
        closeSession = () => agent.request(acp.methods.agent.session.close, { sessionId: session.sessionId });
      }
    }
    if (supportsClose && !closeSession) {
      const establishedSessionId = sessionId;
      closeSession = () => agent.request(acp.methods.agent.session.close, {
        sessionId: establishedSessionId,
      });
    }

    phase = "acp_configuration";
    options.onState?.("Configuring");
    configuration = await configureSession(configOptions, options, async (configId, value) => {
      const response = await requestBeforeAbort(agent.request(acp.methods.agent.session.setConfigOption, { sessionId: sessionId!, configId, value }), options.signal, disconnected, "session/set_config_option");
      return response.configOptions;
    });
    for (const mode of earlyModes) {
      const withoutMode = configuration.options.filter(option => option.category !== "mode");
      options.onConfigured?.(snapshot(mode === undefined ? withoutMode : withSessionMode(withoutMode, mode), options));
    }
    configOptions = configuration.options;
    for (const mode of [initialMode, reportedMode]) {
      if (mode === undefined) continue;
      // Check both reported surfaces before one replaces the other in the snapshot.
      if (configOptions.some(option => option.category === "mode")) options.onConfigured?.(configuration);
      configOptions = withSessionMode(configOptions, mode);
      configuration = snapshot(configOptions, options);
    }
    expectedConfiguration = configuration;
    options.onConfigured?.(configuration);
    options.onSessionEstablished?.({ sessionId, resumable: supportsResume });
    toolCalls.clear(); // Session replay is context, not tool execution in this invocation.
    replaying.value = false;
    if (options.inspectOnly) return { text: "AGY session configuration confirmed.", details: { agent: initialized.agentInfo?.name ?? options.config.label, cwd, updates: [], configuration, durationMs: Date.now() - startedAt } };
    options.signal?.throwIfAborted();
    options.onBeforePrompt?.();
    phase = "agent_error";
    options.onState?.("Running");

    const sendCancel = async () => {
      if (cancelSent || !sessionId) return;
      cancelSent = true;
      try {
        await agent.notify(acp.methods.agent.session.cancel, { sessionId });
      } catch {
        // The transport may already be closed.
      }
    };
    const onAbort = () => {
      cancelled = true;
      void sendCancel();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const prompt = agent.request(acp.methods.agent.session.prompt, {
      sessionId,
      prompt: [{ type: "text", text: task }],
    });
    prompt.catch(() => {});

    let promptResult: Awaited<typeof prompt> | undefined;
    try {
      promptResult = await requestBeforeAbort(prompt, options.signal, disconnected);
    } catch (error) {
      if (notificationError && error === notificationError) {
        await boundedRequest(sendCancel(), CANCEL_GRACE_MS).catch(() => undefined);
        throw error;
      }
      if (!(error instanceof AcpCancelledError) && !options.signal?.aborted) throw error;
      cancelled = true;
      await boundedRequest(sendCancel(), CANCEL_GRACE_MS).catch(() => undefined);
      await boundedRequest(prompt, CANCEL_GRACE_MS).catch(() => undefined);
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
    }

    if (cancelled || options.signal?.aborted) throw new AcpCancelledError();
    if (notificationError) throw notificationError;
    if (!promptResult) throw new AcpAdapterError("AGY ended the task without a response.");

    const final = collector.finish(promptResult.stopReason);
    assertTaskOutcome(final.text, promptResult.stopReason, final.details.updates);
    if (configuration) {
      const latest = snapshot(configOptions, options);
      const requested = expectedConfiguration?.requestedModel || expectedConfiguration?.requestedEffort;
      if (requested && (latest.modelId !== expectedConfiguration?.modelId || latest.effortId !== expectedConfiguration?.effortId)) throw new AcpAdapterError("AGY changed the confirmed model or thinking level during execution; the requested configuration was not maintained");
      configuration = latest;
    }
    return { text: final.text, details: { ...final.details, toolFailures: [...toolCalls.values()].filter(tool => tool.status === "failed").map(tool => ({ id: tool.toolCallId, title: tool.title ?? tool.toolCallId, kind: "tool_error" as const })), agent: initialized.agentInfo?.name ?? options.config.label, configuration, durationMs: Date.now() - startedAt } };
  } catch (error) {
    if (error instanceof AcpCancelledError || options.signal?.aborted || cancelled) {
      throw new AcpCancelledError();
    }
    throw asAdapterError(error, process?.stderr ?? "", transportClosed && !(error instanceof acp.RequestError) ? "acp_connection" : phase);
  } finally {
    collector.dispose();
    const connectionToClose = connection;
    const processToTerminate = process;
    await cleanupAcpResources({
      ...(closeSession ? { closeSession } : {}),
      ...(connectionToClose ? { closeConnection: () => connectionToClose.close() } : {}),
      ...(processToTerminate
        ? { terminateProcess: () => processToTerminate.terminate() }
        : {}),
    });
  }
}
