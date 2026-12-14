import type { AgentToolResult, Theme } from "@earendil-works/pi-coding-agent";
import { describe, it, expect } from "vitest";
import { agyDelegateRenderers as renderers, displayText } from "../src/tool-renderer.ts";
import type { AcpDelegateDetails } from "../src/update-collector.ts";
const theme = { fg: (_: string, text: string) => text, bold: (text: string) => text } as Theme;
const context = { lastComponent: undefined, executionStarted: true, expanded: false, isError: false };
const render = (value: {render(width:number):string[]}) => value.render(1000).map(line => line.trimEnd()).join("\n");
const result = (text: string, details: Partial<AcpDelegateDetails> = {}): AgentToolResult<AcpDelegateDetails> => ({ content: [{ type: "text", text }], details: { agent: "AGY", cwd: process.cwd(), updates: [], ...details } });
describe("AGY renderers", () => {
 it("shows agent, request and folded task", () => { const text = render(renderers.renderCall({ task: "a\nb\nc\nd", model: "neon", effort: "high", proxyPort: 7890 }, theme, context)); expect(text).toContain("AGY · Task"); expect(text).not.toContain("Starting"); expect(text).toContain("neon high"); expect(text).toContain(":7890"); expect(text).not.toContain("\nd"); expect(text).toContain("expand"); });
 it("sanitizes terminal escape sequences and expands long text", () => { expect(displayText("\x1b[31mred\x1b[0m\0\n第二行", true).text).toBe("red\n第二行"); expect(displayText("a\nb\nc\nd", true).text).toContain("\nd"); });
 it("shows confirmed model, effort, duration and result", () => { const text = render(renderers.renderResult(result("done", { configuration: { options: [], appliedModel: "Neon", appliedEffort: "High" }, durationMs: 32000 }), { expanded: false, isPartial: false }, theme, context)); expect(text).toContain("Completed · Neon · High · 32s"); expect(text).toContain("Result: done"); });
 it("does not render arbitrary ACP event content for partial updates", () => { expect(render(renderers.renderResult(result("private thoughts and file content"), { expanded: true, isPartial: true }, theme, context))).toBe("Status: Running"); });
 it("shows useful failure diagnostics without claiming completion", () => { const text = render(renderers.renderResult(result("Verification Required", { outcome: "failed" }), { expanded: false, isPartial: false }, theme, context)); expect(text).toContain("Failed"); expect(text).toContain("Verification Required"); expect(text).not.toContain("Completed"); });
 it("shows cancellation", () => { expect(render(renderers.renderResult(result("cancelled", { cancelled: true }), { expanded: false, isPartial: false }, theme, context))).toContain("Cancelled"); });
});
