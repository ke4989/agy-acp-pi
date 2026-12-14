import { describe, expect, it } from "vitest";
import { reportResult, resultOutput, type ResultText } from "../src/delegate-result.ts";
const base = (): ResultText => ({ content: [{ type: "text", text: "done" }], details: { agent: "AGY", cwd: "F:/work", updates: [], durationMs: 1234, configuration: { options: [], modelId: "gemini-4-neon", appliedModel: "Gemini 4 Neon", effortId: "low", appliedEffort: "Low" }, session: { state: "resumed", id: "session-1", resumable: true, bound: true, child: "closed" } } });
describe("model-visible delegation report", () => {
  it("includes actual status, confirmed names/IDs, duration and session in content", () => {
    const result = reportResult(base());
    expect(result.content[0]!.text).toContain("Status: Completed\nACP confirmed model: Gemini 4 Neon [gemini-4-neon]\nACP confirmed thinking: Low [low]");
    expect(result.content[0]!.text).toContain("Duration: 1.2s (1234 ms)");
    expect(result.content[0]!.text).toContain("Session: resumed; ID: session-1; resumable: yes; branch bound: yes; ACP child: closed");
    expect(resultOutput(result.content[0]!.text, result.details)).toBe("done");
  });
  it("reports the effective total-task budget to the parent model", () => {
    const value=base(); value.details={...value.details,timeoutMs:7200000};
    expect(reportResult(value).content[0]!.text).toContain("Task time limit: 120 min (7200000 ms execution; human approval waits excluded)");
  });
  it("exposes unlimited, tool failures and failure categories without inventing a deadline",()=>{
    const value=base();value.details={...value.details,timeoutMs:0,failureKind:"network_error",toolFailures:[{id:"tool-1",title:"build failed",kind:"tool_error"}]};const text=reportResult(value).content[0]!.text;expect(text).toContain("Task time limit: Unlimited");expect(text).toContain("Failure kind: network_error");expect(text).toContain("tool_error: build failed");expect(text).not.toContain("deadline");
  });
  it("keeps failure diagnostics and marks unconfirmed values explicitly", () => {
    const result = reportResult({ content: [{ type: "text", text: "Authentication required" }], details: { agent: "AGY", cwd: "F:/work", updates: [], outcome: "failed" }, isError: true });
    expect(result.content[0]!.text).toContain("Status: Failed");
    expect(result.content[0]!.text).toContain("ACP confirmed model: unconfirmed");
    expect(result.content[0]!.text).toContain("Session: not-established");
    expect(result.content[0]!.text).toContain("Authentication required");
  });
  it("reports cancellation while preserving already confirmed settings", () => {
    const value = base(); const result = reportResult({ ...value, details: { ...value.details, cancelled: true } });
    expect(result.content[0]!.text).toContain("Status: Cancelled");
    expect(result.content[0]!.text).toContain("Gemini 4 Neon [gemini-4-neon]");
  });
  it("keeps metadata when limiting the total text to 50,000 characters", () => {
    const result = reportResult({ ...base(), content: [{ type: "text", text: "x".repeat(50_000) }] });
    expect(result.content[0]!.text).toHaveLength(50_000); expect(result.details.truncated).toBe(true);
    expect(result.content[0]!.text).toContain("Session: resumed");
  });
});
