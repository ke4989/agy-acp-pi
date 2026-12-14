import { describe,it,expect,vi,afterEach } from "vitest";
import { readFileSync } from "node:fs";
const usage1530 = readFileSync(new URL("./fixtures/usage-1.5.30.json", import.meta.url), "utf8");
import { UsageService, parseUsage, quotaGroup, countdown } from "../src/usage.ts";
import { resolveAgentConfig } from "../src/config.ts";
// Fixture follows the schema observed from official AGY 1.5.21 -p /usage.
export const usageFixture=JSON.stringify({status:"SUCCESS",num_turns:0,command:{name:"usage",data:{groups:[{name:"Gemini Models",description:"Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen",buckets:[{id:"gemini-5h",name:"Five Hour Limit Remaining",window:"5h",remaining_fraction:.72,reset_time:"2026-12-11T12:50:48Z"},{id:"gemini-weekly",name:"Weekly Limit Remaining",window:"weekly",remaining_fraction:.64,reset_time:"2026-12-18T07:50:48Z"}]},{name:"Other models",description:"Models within this group: Claude Opus 5.5",buckets:[{id:"third-party",name:"Five Hour Limit Remaining",window:"5h",remaining_fraction:1,reset_time:"1970-01-01T00:00:00Z"}]}]}}});
afterEach(()=>vi.useRealTimers());
describe("official usage schema",()=>{
 it("preserves both pools from AGY 1.5.30 including a full third-party window without reset_time",()=>{
  const data=parseUsage(usage1530); const group=quotaGroup(data,"Claude Sonnet 5.5 high")!;
  expect(data.groups.map(item=>item.buckets.length)).toEqual([2,2]);
  expect(group.name).toBe("Claude and GPT models");
  expect(group.models).toEqual(["Claude Opus 5.5","Claude Sonnet 5.5"]);
  expect(group.buckets[0]).toMatchObject({id:"3p-weekly",window:"weekly",remainingFraction:.79,resetAt:"2026-12-20T06:43:00Z"});
  expect(group.buckets[1]).toMatchObject({id:"3p-5h",window:"5h",remainingFraction:1,exhausted:false});
  expect(group.buckets[1]!.resetAt).toBeUndefined();
 });
 it("keeps empty groups and distinguishes zero allowance from missing values",()=>{
  const raw=JSON.parse(usage1530);raw.command.data.groups[0].buckets=[];
  raw.command.data.groups[1].buckets[0].remaining_fraction=0;
  delete raw.command.data.groups[1].buckets[1].remaining_fraction;
  const data=parseUsage(JSON.stringify(raw));expect(data.groups[0]!.buckets).toEqual([]);
  expect(data.groups[1]!.buckets[0]).toMatchObject({remainingFraction:0,exhausted:true});
  expect(data.groups[1]!.buckets[1]!.remainingFraction).toBeUndefined();
  expect(data.groups[1]!.buckets[1]!.exhausted).toBe(false);
 });
 it("preserves shared groups, windows, actual remaining percentages and reset times",()=>{const data=parseUsage(usageFixture,"2026-12-11T08:00:00Z");expect(data.groups[0]!.buckets[0]!.remainingFraction).toBe(.72);expect(data.groups[0]!.buckets[1]!.window).toBe("weekly");expect(data.fetchedAt).toBe("2026-12-11T08:00:00Z");expect(data.groups[0]!.buckets[0]).not.toHaveProperty("requestsRemaining");expect(data.groups[1]!.buckets[0]!.resetAt).toBeUndefined();});
 it("maps model labels and unambiguous family names to one shared pool",()=>{const data=parseUsage(usageFixture);expect(quotaGroup(data,"NeOn")).toBe(data.groups[0]);expect(quotaGroup(data,"gemini-4-hydrogen")).toBe(data.groups[0]);expect(quotaGroup(data,"unknown-model")).toBeUndefined();});
 it("does not map a 5.5 model to a pool listing only version 5.0",()=>{const data=parseUsage(usageFixture);data.groups[0]!.models=["Claude Sonnet 5.0"];expect(quotaGroup(data,"Claude Sonnet 5.5 high")).toBeUndefined();data.groups[0]!.models.push("Claude Sonnet 5.5");expect(quotaGroup(data,"Claude Sonnet 5.5 high")).toBe(data.groups[0]);});
 it("does not guess membership when the server does not provide it",()=>{const data=parseUsage(usageFixture);data.groups[0]!.models=[];expect(quotaGroup(data,"neon")).toBeUndefined();});
 it("computes countdown locally and treats missing values as unknown",()=>{expect(countdown("2026-12-11T12:00:00Z",Date.parse("2026-12-11T09:42:00Z"))).toBe("2h 18m");expect(countdown(undefined)).toBe("unknown");});
 it.each([JSON.stringify({status:"ERROR"}),JSON.stringify({status:"SUCCESS",command:{name:"usage",data:{groups:[{name:"bad",buckets:[{id:"b",name:"B",window:"5h",remaining_fraction:2}]}]}}}),"{}"])("fails unknown/error data without inventing quota",raw=>expect(()=>parseUsage(raw)).toThrow());
});
describe("quota cache and lifecycle",()=>{
 it("replaces a missing third-party quota with the complete response and retains it on query failure",async()=>{
  const empty=JSON.parse(usage1530);empty.command.data.groups[1].buckets=[];
  const cli=vi.fn().mockResolvedValueOnce({stdout:"1.5.30",stderr:""}).mockResolvedValueOnce({stdout:JSON.stringify(empty),stderr:""}).mockResolvedValueOnce({stdout:usage1530,stderr:""}).mockRejectedValue(new Error("quota connection failed"));
  const service=new UsageService(()=>resolveAgentConfig({}),()=>({autoRefresh:false}),vi.fn(),cli);
  try {
   await service.refresh();expect(quotaGroup(service.snapshot.data,"Claude Sonnet 5.5")!.buckets).toHaveLength(0);
   await service.refresh();const complete=service.snapshot.data;expect(quotaGroup(complete,"Claude Sonnet 5.5")!.buckets).toHaveLength(2);expect(service.snapshot.stale).toBe(false);
   await service.refresh();expect(service.snapshot.data).toBe(complete);expect(service.snapshot.stale).toBe(true);expect(service.snapshot.error).toContain("quota connection failed");
  } finally {await service.stop();}
 });
 it("uses the verified official old-version command without ACP or a model call",async()=>{const cli=vi.fn().mockResolvedValueOnce({stdout:"1.5.21",stderr:""}).mockResolvedValue({stdout:usageFixture,stderr:""});const s=new UsageService(()=>resolveAgentConfig({}),()=>({autoRefresh:false}),vi.fn(),cli);await s.refresh();expect(cli.mock.calls[1]![1]).toEqual(["-p","/usage","--output-format","json"]);expect(s.snapshot.stale).toBe(false);await s.stop();});
 it.each(["1.5.22", "agy v1.5.29", "agy V1.5.29"])("uses official usage --json on newer versions: %s",async version=>{const cli=vi.fn().mockResolvedValueOnce({stdout:version,stderr:""}).mockResolvedValue({stdout:usageFixture,stderr:""});const s=new UsageService(()=>resolveAgentConfig({}),()=>({autoRefresh:false}),vi.fn(),cli);await s.refresh();expect(cli.mock.calls[1]![1]).toEqual(["usage","--json"]);await s.stop();});
 it("merges concurrent requests and reuses successful cache",async()=>{let finish!:(value:any)=>void;const cli=vi.fn().mockResolvedValueOnce({stdout:"1.5.21",stderr:""}).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));const s=new UsageService(()=>resolveAgentConfig({}),()=>({autoRefresh:false}),vi.fn(),cli);const a=s.refresh(),b=s.refresh();expect(a).toBe(b);await vi.waitFor(()=>expect(finish).toBeDefined());finish({stdout:usageFixture,stderr:""});await a;await s.get();expect(cli).toHaveBeenCalledTimes(2);await s.stop();});
 it("ages cached data while auto refresh is disabled and resets freshness after success",async()=>{vi.useFakeTimers();const cli=vi.fn().mockResolvedValueOnce({stdout:"1.5.21",stderr:""}).mockResolvedValue({stdout:usageFixture,stderr:""});const s=new UsageService(()=>resolveAgentConfig({}),()=>({autoRefresh:false,intervalSeconds:300}),vi.fn(),cli);await s.refresh();const data=s.snapshot.data;await vi.advanceTimersByTimeAsync(299999);expect(s.snapshot.stale).toBe(false);await vi.advanceTimersByTimeAsync(1);expect(s.snapshot.stale).toBe(true);expect((await s.get()).stale).toBe(true);expect(s.snapshot.data).toBe(data);expect(cli).toHaveBeenCalledTimes(2);await s.refresh();expect(s.snapshot.stale).toBe(false);expect(s.snapshot.data!.groups[0]!.buckets[0]!.remainingFraction).toBe(.72);await s.stop();});
 it("retains last successful data and marks failures stale, never zero or 100",async()=>{const cli=vi.fn().mockResolvedValueOnce({stdout:"1.5.21",stderr:""}).mockResolvedValueOnce({stdout:usageFixture,stderr:""}).mockRejectedValue(new Error("proxy failed"));const s=new UsageService(()=>resolveAgentConfig({}),()=>({autoRefresh:false}),vi.fn(),cli);await s.refresh();const data=s.snapshot.data;await s.refresh();expect(s.snapshot.data).toBe(data);expect(s.snapshot.stale).toBe(true);expect(s.snapshot.error).toContain("proxy failed");expect(s.snapshot.data!.groups[0]!.buckets[0]!.remainingFraction).toBe(.72);await s.stop();});
 it("refreshes on startup and at configured interval with failure backoff",async()=>{vi.useFakeTimers();const cli=vi.fn().mockResolvedValueOnce({stdout:"1.5.21",stderr:""}).mockResolvedValueOnce({stdout:usageFixture,stderr:""}).mockRejectedValue(new Error("offline"));const s=new UsageService(()=>resolveAgentConfig({}),()=>({intervalSeconds:300}),vi.fn(),cli);s.start();await vi.advanceTimersByTimeAsync(0);expect(cli).toHaveBeenCalledTimes(2);await vi.advanceTimersByTimeAsync(300000);expect(cli).toHaveBeenCalledTimes(3);await vi.advanceTimersByTimeAsync(300000);expect(cli).toHaveBeenCalledTimes(3);await vi.advanceTimersByTimeAsync(300000);expect(cli).toHaveBeenCalledTimes(4);await s.stop();expect(vi.getTimerCount()).toBe(0);});
 it("aborts an inflight child query on shutdown",async()=>{const cli=vi.fn().mockImplementation((_config,_args,signal)=>new Promise((_resolve,reject)=>signal?.addEventListener("abort",()=>reject(new Error("aborted")))));const s=new UsageService(()=>resolveAgentConfig({}),()=>({}),vi.fn(),cli);const pending=s.refresh();await s.stop();await pending;expect(s.snapshot.loading).toBe(false);expect(s.snapshot.data).toBeUndefined();});
});
