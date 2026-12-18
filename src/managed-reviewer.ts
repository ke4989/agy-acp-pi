import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ReviewerSettings } from "./permission-types.ts";
import { parseReviewerOutput, reviewerTimeout, type JsonInference } from "./reviewer.ts";
import { reviewData } from "./redact.ts";

// Public pi-subagents 0.84 extension-to-extension event contracts.
const REGISTER = "pi-subagents:runtime-agent-register:v1";
const REQUEST = "prompt-template:subagent:request";
const RESPONSE = "prompt-template:subagent:response";
const CANCEL = "prompt-template:subagent:cancel";
interface Registration {
  version: number; name: string; definition: Record<string, unknown>;
  result?: { ok: boolean; registration?: { dispose(): void }; error?: Error };
}
interface Reply {
  requestId: string; ownerRunId?: string; nodeId?: string; status: string; error?: string;
  result?: { kind: string; text?: string }; usage?: { toolCalls: number };
}

export function createManagedInference(pi: ExtensionAPI, ctx: ExtensionContext, settings: ReviewerSettings): JsonInference {
  const infer: JsonInference = async (system, input, signal) => {
    const startedAt = Date.now();
    const timeoutMs = reviewerTimeout(settings);
    const diagnostics = { timeoutMs, model: `${settings.provider}/${settings.model}`, thinking: settings.thinkingLevel ?? "low", calls: 0, durationMs: 0 };
    infer.lastRun = diagnostics;
    signal.throwIfAborted();
    if (!(settings.provider && settings.model)) throw new Error("The pi-subagents review stage needs a provider and model. Choose them in Approval Agent, or use Main review.");
    const model = ctx.modelRegistry.find(settings.provider, settings.model);
    if (!model) throw new Error("The pi-subagents review model is not available.");
    diagnostics.model = `${model.provider}/${model.id}`;
    const task = reviewData(input);
    const id = randomUUID();
    const identity = { requestId: id, ownerRunId: `agy-permission-${id}`, nodeId: "review" };
    const registration: Registration = {
      version: 1, name: `agy-permission-${id}`,
      definition: {
        description: "Review one pending AGY permission; no tools or workspace changes.", systemPrompt: system,
        tools: [], allowNestedSubagents: false, mcpDirectTools: [], runner: { type: "pi" },
        systemPromptMode: "replace", inheritProjectContext: false, inheritGlobalContext: false, inheritSkills: false,
        defaultContext: "fresh", skills: [], defaultReads: [],
      },
    };
    pi.events.emit(REGISTER, registration);
    const owner = registration.result?.registration;
    if (!registration.result?.ok || !owner) throw registration.result?.error ?? new Error("pi-subagents is unavailable or does not support runtime agent registration");
    let terminal = false;
    let unsubscribe: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      const reply = await new Promise<Reply>((resolve, reject) => {
        unsubscribe = pi.events.on(RESPONSE, (data: unknown) => {
          const value = data as Reply | undefined;
          if (value?.requestId !== identity.requestId || value.ownerRunId !== identity.ownerRunId || value.nodeId !== identity.nodeId) return;
          terminal = true;
          resolve(value);
        });
        onAbort = () => reject(signal.reason ?? new Error("pi-subagents reviewer cancelled"));
        signal.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => reject(new Error("pi-subagents reviewer timed out")), timeoutMs);
        if (signal.aborted) { onAbort(); return; }
        diagnostics.calls++;
        pi.events.emit(REQUEST, {
          ...identity, agent: registration.name, task, cwd: ctx.cwd,
          model: `${model.provider}/${model.id}`, thinking: settings.thinkingLevel ?? "low",
          context: "fresh", timeoutMs,
          toolBudget: { hard: 0, block: "*" }, skill: false, artifacts: false, result: { kind: "text" },
        });
      });
      if (reply.status !== "completed") throw new Error(`pi-subagents reviewer ${reply.status}: ${reply.error ?? "no decision"}`);
      if (!reply.usage) throw new Error("pi-subagents reviewer did not report tool usage");
      if (reply.usage.toolCalls !== 0) throw new Error("pi-subagents reviewer attempted tools");
      if (reply.result?.kind !== "text" || typeof reply.result.text !== "string") throw new Error("pi-subagents reviewer returned no text decision");
      return parseReviewerOutput(reply.result.text);
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal.removeEventListener("abort", onAbort);
      unsubscribe?.();
      if (!terminal) pi.events.emit(CANCEL, identity);
      owner.dispose(); diagnostics.durationMs = Date.now() - startedAt;
    }
  };
  return infer;
}
