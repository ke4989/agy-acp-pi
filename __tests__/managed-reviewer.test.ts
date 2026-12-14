import { EventEmitter } from "node:events";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createManagedInference } from "../src/managed-reviewer.ts";
import type { ReviewerSettings } from "../src/permission-types.ts";
const REGISTER = "pi-subagents:runtime-agent-register:v1", REQUEST = "prompt-template:subagent:request", RESPONSE = "prompt-template:subagent:response", CANCEL = "prompt-template:subagent:cancel";
const allow = { decision: "allow_once", reason: "Authorized read", requiresHuman: false };
function harness(available = true, overrides: Partial<ReviewerSettings> = { timeoutMs: 1000 }) {
  const bus = new EventEmitter(), dispose = vi.fn(), launch = vi.fn(), cancel = vi.fn();
  let definition: any;
  if (available) bus.on(REGISTER, request => { definition = request; request.result = { ok: true, registration: { dispose } }; });
  bus.on(REQUEST, launch); bus.on(CANCEL, cancel);
  const pi = { events: { on: (name: string, callback: (...args: any[]) => void) => { bus.on(name, callback); return () => { bus.off(name, callback); }; }, emit: (name: string, value: unknown) => { bus.emit(name, value); } } } as unknown as ExtensionAPI;
  const ctx = { cwd: process.cwd(), model: { provider: "parent", id: "main" }, modelRegistry: { find: () => ({ provider: "registered", id: "approval" }) } } as unknown as ExtensionContext;
  const infer = createManagedInference(pi, ctx, { type: "subagent", provider: "registered", model: "approval", thinkingLevel: "medium", ...overrides });
  function reply(request: any, extra: Record<string, unknown> = {}) { bus.emit(RESPONSE, { requestId: request.requestId, ownerRunId: request.ownerRunId, nodeId: request.nodeId, status: "completed", result: { kind: "text", text: JSON.stringify(allow) }, usage: { toolCalls: 0 }, ...extra }); }
  return { bus, pi, ctx, dispose, launch, cancel, infer, reply, definition: () => definition };
}
afterEach(() => vi.useRealTimers());
describe("pi-subagents permission adapter", () => {
  it("registers an isolated tool-free Pi agent and pins the registered model and thinking", async () => {
    const h = harness(); h.launch.mockImplementation(request => h.reply(request));
    expect(await h.infer("approval policy", { humanAuthorization: "Read README", token: "private-value" }, new AbortController().signal)).toEqual(allow);
    expect(h.definition().definition).toMatchObject({ systemPrompt: "approval policy", tools: [], runner: { type: "pi" }, allowNestedSubagents: false, inheritProjectContext: false, inheritGlobalContext: false, inheritSkills: false });
    expect(h.launch).toHaveBeenCalledWith(expect.objectContaining({ agent: h.definition().name, model: "registered/approval", thinking: "medium", context: "fresh", skill: false, artifacts: false, timeoutMs: 1000, toolBudget: { hard: 0, block: "*" }, result: { kind: "text" } }));
    expect(h.launch.mock.calls[0]![0].task).not.toContain("private-value");
    expect(h.dispose).toHaveBeenCalledOnce(); expect(h.cancel).not.toHaveBeenCalled(); expect(h.bus.listenerCount(RESPONSE)).toBe(0);
  });
  it.each([undefined,600000])("forwards and enforces the effective managed deadline (%s), leaving output tokens to the host",async timeoutMs=>{
    vi.useFakeTimers();const h=harness(true,{thinkingLevel:"xhigh",maxTokens:2000,...(timeoutMs===undefined?{}:{timeoutMs})});const check=expect(h.infer("policy",{},new AbortController().signal)).rejects.toThrow("timed out");const limit=timeoutMs??200000;
    expect(h.launch.mock.calls[0]![0]).toMatchObject({timeoutMs:limit,thinking:"xhigh"});expect(h.launch.mock.calls[0]![0]).not.toHaveProperty("maxTokens");expect(h.launch.mock.calls[0]![0]).not.toHaveProperty("modelOptions");await vi.advanceTimersByTimeAsync(limit-1);expect(h.cancel).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(1);await check;expect(h.infer.lastRun).toMatchObject({timeoutMs:limit,durationMs:limit,calls:1});expect(h.infer.lastRun).not.toHaveProperty("maxTokens");expect(h.cancel).toHaveBeenCalledOnce();expect(h.dispose).toHaveBeenCalledOnce();expect(h.bus.listenerCount(RESPONSE)).toBe(0);expect(vi.getTimerCount()).toBe(0);
  });
  it("reports an absent optional extension without launching", async () => { const h = harness(false); await expect(h.infer("policy", {}, new AbortController().signal)).rejects.toThrow("unavailable"); expect(h.launch).not.toHaveBeenCalled(); });
  it.each(["failed", "timed_out", "tool_budget_exhausted", "cancelled"])("reports terminal %s for the next approval stage", async status => { const h = harness(); h.launch.mockImplementation(request => h.reply(request, { status, error: "bounded failure" })); await expect(h.infer("policy", {}, new AbortController().signal)).rejects.toThrow(status); expect(h.dispose).toHaveBeenCalledOnce(); });
  it("rejects a successful response that used tools", async () => { const h = harness(); h.launch.mockImplementation(request => h.reply(request, { usage: { toolCalls: 1 } })); await expect(h.infer("policy", {}, new AbortController().signal)).rejects.toThrow("attempted tools"); });
  it("rejects a completed response that does not confirm zero tool calls", async () => { const h = harness(); h.launch.mockImplementation(request => h.reply(request, { usage: undefined })); await expect(h.infer("policy", {}, new AbortController().signal)).rejects.toThrow("did not report tool usage"); expect(h.dispose).toHaveBeenCalledOnce(); });
  it("requires a separately selected reviewer model instead of repeating Main", async () => { const { pi, ctx } = harness(); await expect(createManagedInference(pi, ctx, { type: "subagent" })("policy", {}, new AbortController().signal)).rejects.toThrow("requires a configured provider/model"); });
  it("rejects malformed JSON", async () => { const h = harness(); h.launch.mockImplementation(request => h.reply(request, { result: { kind: "text", text: "not JSON" } })); await expect(h.infer("policy", {}, new AbortController().signal)).rejects.toThrow(); expect(h.dispose).toHaveBeenCalledOnce(); });
  it("ignores responses for another owner or node", async () => { const h = harness(); h.launch.mockImplementation(request => { h.reply(request, { nodeId: "wrong", result: { kind: "text", text: "wrong JSON" } }); h.reply(request, { ownerRunId: "wrong", status: "failed" }); h.reply(request); }); expect(await h.infer("policy", {}, new AbortController().signal)).toEqual(allow); });
  it("cancels exactly the pending child on timeout and removes the temporary registration", async () => { vi.useFakeTimers(); const h = harness(); const pending = expect(h.infer("policy", {}, new AbortController().signal)).rejects.toThrow("timed out"); await vi.advanceTimersByTimeAsync(1000); await pending; const request = h.launch.mock.calls[0]![0]; expect(h.cancel).toHaveBeenCalledWith({ requestId: request.requestId, ownerRunId: request.ownerRunId, nodeId: request.nodeId }); expect(h.dispose).toHaveBeenCalledOnce(); expect(h.bus.listenerCount(RESPONSE)).toBe(0); });
  it("propagates task cancellation and never launches when already aborted", async () => { const h = harness(), controller = new AbortController(); const pending = h.infer("policy", {}, controller.signal); controller.abort(new Error("Task cancelled")); await expect(pending).rejects.toThrow("Task cancelled"); expect(h.cancel).toHaveBeenCalledOnce(); expect(h.dispose).toHaveBeenCalledOnce(); await expect(h.infer("policy", {}, controller.signal)).rejects.toThrow("Task cancelled"); expect(h.launch).toHaveBeenCalledOnce(); });
});
