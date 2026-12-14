import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { quotaLines, quotaSummary } from "../src/quota-view.ts";
import { parseUsage, type UsageSnapshot } from "../src/usage.ts";
import { readFileSync } from "node:fs";
const usage1530 = readFileSync(new URL("./fixtures/usage-1.5.30.json", import.meta.url), "utf8");
const plain = { fg: (_: string, text: string) => text } as Theme;
function snapshot(): UsageSnapshot { return { loading: false, stale: false, failures: 0, data: { fetchedAt: new Date().toISOString(), source: "official", groups: [{ name: "Shared Gemini", models: ["Neon", "Hydrogen", "Orchestrator"], buckets: [{ id: "5h", name: "Five Hours", window: "5h", remainingFraction: .951 }, { id: "week", name: "Weekly", window: "weekly", remainingFraction: .35, resetAt: new Date(Date.now() + 3600000).toISOString() }] }] } }; }
describe("quota document", () => {
  it("renders both official pools and keeps missing reset time distinct from a full quota", () => {
    const data = parseUsage(usage1530);
    const text = quotaLines({ loading: false, stale: false, failures: 0, data }, 88, plain).join("\n");
    const thirdParty = text.slice(text.indexOf("Claude and GPT models"));
    expect(thirdParty).toContain("Week"); expect(thirdParty).toContain("79.0%");
    expect(thirdParty).toContain("5h"); expect(thirdParty).toContain("100.0%");
    expect(thirdParty.match(/Reset/g)).toHaveLength(2); expect(thirdParty).toContain("Reset unknown");
  });
  it("shows unavailable data inside an empty group instead of leaving a blank section", () => {
    const value = snapshot(); value.data!.groups[0]!.buckets = [];
    const text = quotaLines(value, 80, plain).join("\n");
    expect(text).toContain("Shared Gemini\nModels: Neon, Hydrogen +1 more\nQuota data unavailable");
    expect(text).not.toMatch(/[%█░]/);
    value.data!.groups = [];
    expect(quotaLines(value, 80, plain).join("\n")).toContain("Quota data unavailable");
  });
  it("distinguishes exhausted and missing amounts and keeps a missing bucket's reset", () => {
    const value = snapshot(); value.data!.groups[0]!.buckets[0]!.remainingFraction = 0;
    value.data!.groups[0]!.buckets[1]!.remainingFraction = undefined;
    const text = quotaLines(value, 80, plain).join("\n");
    expect(text).toContain("░".repeat(24) + " 0.0%"); expect(text).toContain("Week unavailable");
    expect(text).toContain("Reset in 1h 0m"); expect(text.match(/%/g)).toHaveLength(1);
  });
  it("shows authentication recovery guidance while retaining the cached quota", () => {
    const value = snapshot(); value.backgroundPaused = true; value.pauseReason = "authentication";
    const text = quotaLines(value, 80, plain).join("\n"); expect(text).toContain("agy login"); expect(text).toContain("Refresh Now"); expect(text).toContain("95.1%");
  });
  it("distinguishes unavailable status support from a requirement to sign in", () => {
    const value = snapshot(); value.backgroundPaused = true; value.pauseReason = "auth-check-unavailable";
    const text = quotaLines(value, 80, plain).join("\n"); expect(text).toContain("check unavailable"); expect(text).toMatch(/Explicit\s+Refresh Now/); expect(text).not.toContain("agy login");
  });
  it("groups shared pools with precise horizontal bars, compact membership and countdowns", () => {
    const value = snapshot(); const text = quotaLines(value, 80, plain).join("\n");
    expect(text).toContain("Shared Gemini\nModels: Neon, Hydrogen +1 more");
    expect(text).toContain("███████████████████████░ 95.1%");
    expect(text).toContain("35.0%"); expect(text).toContain("Reset in 1h 0m");
    expect(text.match(/unknown/g)).toHaveLength(1); expect(text).not.toContain(value.data!.fetchedAt);
    expect(text).not.toContain(value.data!.groups[0]!.buckets[1]!.resetAt);
  });
  it("uses success, warning and error colors based on remaining fraction", () => {
    const value = snapshot(); value.data!.groups[0]!.buckets.push({ id: "low", name: "Low", window: "5h", remainingFraction: .05 });
    const fg = vi.fn((_color: string, text: string) => text); quotaLines(value, 80, { fg } as unknown as Theme);
    expect(fg).toHaveBeenCalledWith("success", "95.1%"); expect(fg).toHaveBeenCalledWith("warning", "35.0%"); expect(fg).toHaveBeenCalledWith("error", "5.0%");
  });
  it.each([12, 20, 40, 80, 120])("fits %i columns including wide text", width => {
    const value = snapshot(); value.data!.groups[0]!.models.push("中文模型名称".repeat(12));
    expect(quotaLines(value, width, plain, true).every(line => visibleWidth(line) <= width)).toBe(true);
  });
  it("keeps stale/error information and supports all-membership details", () => {
    const value = snapshot(); value.stale = true; value.error = "Network error";
    const text = quotaLines(value, 80, plain, true).join("\n");
    expect(text).toContain("cached / stale"); expect(text).toContain("Network error"); expect(text).toContain("Neon, Hydrogen, Orchestrator");
  });
  it("does not invent a percentage or progress bar for count-only quotas", () => {
    const value = snapshot(); value.data!.groups[0]!.buckets = [{ id: "count", name: "Calls", window: "5h", remainingCount: 42 }];
    const text = quotaLines(value, 80, plain).join("\n"); expect(text).toContain("5h 42"); expect(text).not.toMatch(/[%█░]/);
  });
});

describe("quota status summary", () => {
  it("reports both third-party windows and an unknown reset", () => {
    const data = parseUsage(usage1530);
    const summary = quotaSummary({ loading: false, stale: false, failures: 0, data }, "Claude Sonnet 5.5", true);
    expect(summary).toContain("weekly:79.0%↻"); expect(summary).toContain("5h:100.0%↻unknown");
  });
  it("shows zero, missing amounts, counts and an empty pool distinctly", () => {
    const value = snapshot(); const group = value.data!.groups[0]!;
    group.buckets = [{id:"zero",name:"Zero",window:"5h",remainingFraction:0},{id:"missing",name:"Missing",window:"weekly"},{id:"count",name:"Count",window:"daily",remainingCount:0}];
    expect(quotaSummary(value,"Neon")).toBe("5h:0.0% weekly:unavailable daily:0");
    group.buckets = [];
    expect(quotaSummary(value,"Neon")).toBe("quota unavailable");
    expect(quotaSummary(value,"unlisted")).toBe("quota unknown");
  });
  it("shows failed queries together with cached quota values", () => {
    const value = snapshot(); value.stale = true; value.error = "network failed";
    expect(quotaSummary(value,"Neon")).toContain("quota query failed · cached 5h:95.1%");
    value.data = undefined;
    expect(quotaSummary(value,"Neon")).toBe("quota query failed");
    expect(quotaSummary(undefined,"Neon")).toBe("quota unavailable");
    expect(quotaSummary({...value,error:undefined,loading:true},"Neon")).toBe("quota refreshing");
  });
});
