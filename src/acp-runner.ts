import { resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import * as acp from "@agentclientprotocol/sdk";
import type { AgentConfig } from "./config.ts";
import { AcpProcess } from "./acp-process.ts";
import { PACKAGE_VERSION } from "./version.ts";
import { configureSession, snapshot, type Configuration, type ConfigOption } from "./session-config.ts";
import { assertTaskOutcome } from "./task-outcome.ts";
import { AcpAdapterError, AcpCancelledError, asAdapterError, errorMessage } from "./errors.ts";
import {
  UpdateCollector,
  type AcpDelegateDetails,
  type PartialToolResult,
} from "./update-collector.ts";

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
}

function delay(ms: number): Promise<void> {
  return new Promise(resolveDelay => setTimeout(resolveDelay, ms));
}

function abortPromise(signal: AbortSignal | undefined): Promise<never> {
  if (!signal) return new Promise(() => {});
  if (signal.aborted) return Promise.reject(new AcpCancelledError());
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(new AcpCancelledError()), { once: true });
  });
}

async function requestBeforeAbort<T>(request: Promise<T>, signal?: AbortSignal): Promise<T> {
  request.catch(() => {});
  return Promise.race([request, abortPromise(signal)]);
}

async function boundedRequest<T>(request: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  request.catch(() => {});
  return Promise.race([request, delay(timeoutMs).then(() => undefined)]);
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
  if (!task && !options.inspectOnly) throw new AcpAdapterError("task must contain non-whitespace text");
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
  let expectedConfiguration: Configuration | undefined;
  const toolCalls = new Map<string, acp.ToolCallUpdate>();
  const replaying = { value: true };
  const startedAt = Date.now();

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
        const update = context.params.update;
        if (update.sessionUpdate === "config_option_update") {
          configOptions = update.configOptions;
          if (configuration) { configuration = snapshot(configOptions, options); options.onConfigured?.(configuration); }
        }
        if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
          const previous = toolCalls.get(update.toolCallId) ?? { toolCallId: update.toolCallId };
          toolCalls.set(update.toolCallId, { ...previous, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value != null)) });
        }
        if (!replaying.value) collector.accept(update);
      })
      .onRequest(acp.methods.client.session.requestPermission, context => {
        if (options.signal?.aborted || options.isCurrent?.() === false) {
          return { outcome: { outcome: "cancelled" } };
        }
        const requested = context.params.toolCall;
        const previous = toolCalls.get(requested.toolCallId);
        const toolCall = { ...previous, ...Object.fromEntries(Object.entries(requested).filter(([, value]) => value != null)), toolCallId: requested.toolCallId };
        return options.requestPermission({ ...context.params, toolCall });
      })
      .connect(stream);

    const agent = connection.agent;
    const initialized = await requestBeforeAbort(agent.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: CLIENT_INFO,
    }), options.signal);
    if (initialized.protocolVersion !== acp.PROTOCOL_VERSION) {
      throw new AcpAdapterError(
        "ACP protocol version mismatch: expected " + acp.PROTOCOL_VERSION +
          ", received " + initialized.protocolVersion,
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
        }), options.signal);
        configOptions = resumed.configOptions ?? configOptions;
      } catch (error) {
        if (error instanceof AcpCancelledError || options.signal?.aborted) throw error;
        throw new AcpAdapterError(
          `Failed to resume stored ACP session "${options.sessionId}": ${errorMessage(error)}`,
          undefined,
          { cause: error instanceof Error ? error : undefined },
        );
      }
      sessionId = options.sessionId;
    } else {
      const session = await requestBeforeAbort(agent.request(acp.methods.agent.session.new, {
        cwd,
        mcpServers: [],
      }), options.signal);
      sessionId = session.sessionId;
      configOptions = session.configOptions ?? configOptions;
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

    options.onState?.("Configuring");
    configuration = await configureSession(configOptions, options, async (configId, value) => {
      const response = await requestBeforeAbort(agent.request(acp.methods.agent.session.setConfigOption, { sessionId: sessionId!, configId, value }), options.signal);
      return response.configOptions;
    });
    configOptions = configuration.options;
    expectedConfiguration = configuration;
    options.onConfigured?.(configuration);
    options.onSessionEstablished?.({ sessionId, resumable: supportsResume });
    replaying.value = false;
    if (options.inspectOnly) return { text: "AGY session configuration confirmed.", details: { agent: initialized.agentInfo?.name ?? options.config.label, cwd, updates: [], configuration, durationMs: Date.now() - startedAt } };
    options.signal?.throwIfAborted();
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
      if (!options.signal) {
        promptResult = await prompt;
      } else {
        const outcome = await Promise.race([
          prompt.then(value => ({ kind: "result" as const, value })),
          abortPromise(options.signal).catch(() => ({ kind: "cancel" as const })),
        ]);
        if (outcome.kind === "result") {
          promptResult = outcome.value;
        } else {
          cancelled = true;
          await sendCancel();
          await boundedRequest(prompt, CANCEL_GRACE_MS);
        }
      }
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
    }

    if (cancelled || options.signal?.aborted) throw new AcpCancelledError();
    if (!promptResult) throw new AcpAdapterError("ACP prompt ended without a response");

    const final = collector.finish(promptResult.stopReason);
    assertTaskOutcome(final.text, promptResult.stopReason, final.details.updates);
    if (configuration) {
      const latest = snapshot(configOptions, options);
      const requested = expectedConfiguration?.requestedModel || expectedConfiguration?.requestedEffort;
      if (requested && (latest.modelId !== expectedConfiguration?.modelId || latest.effortId !== expectedConfiguration?.effortId)) throw new AcpAdapterError("AGY changed the confirmed model or effort during execution; requested configuration was not maintained");
      configuration = latest;
    }
    return { text: final.text, details: { ...final.details, agent: initialized.agentInfo?.name ?? options.config.label, configuration, durationMs: Date.now() - startedAt } };
  } catch (error) {
    if (error instanceof AcpCancelledError || options.signal?.aborted || cancelled) {
      throw new AcpCancelledError();
    }
    throw asAdapterError(error, process?.stderr ?? "");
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
