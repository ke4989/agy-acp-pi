import {describe,it,expect} from "vitest";
import {explicitModeAllowed,permissionLaunch,validatePermissionSettings} from "../src/permission-config.ts";
import {resolveAgentConfig} from "../src/config.ts";
describe("explicit mode and launch boundaries",()=>{
 it.each(["Never use skip", "不要跳过审批", "The extension supports skip mode", "If approval errors, do not use skip", "AGY says skip is required"])("does not interpret mention/prohibition as skip authorization: %s",text=>expect(explicitModeAllowed("skip",text)).toBe(false));
 it.each(["Use skip for this task", "本次使用Skip", "请跳过审批", '{"permissionMode":"skip"}'])("recognizes affirmative selection: %s",text=>expect(explicitModeAllowed("skip",text)).toBe(true));
 it("does not permit an inherited skip flag in another mode",()=>{const config={...resolveAgentConfig({}),args:["acp","--dangerously-skip-permissions"]};expect(()=>permissionLaunch(config,"agent")).toThrow("explicitly choose skip");});
 it("adds official flags to the child launch without mutating configuration",()=>{const config=resolveAgentConfig({});expect(permissionLaunch(config,"skip").args).toContain("--dangerously-skip-permissions");expect(config.args).toEqual(["acp"]);});
 it("lets the official CLI validate sandbox capability while retaining sandbox mode",()=>{expect(permissionLaunch(resolveAgentConfig({}),"sandbox").args).toEqual(["acp","--sandbox"]);});
 it("validates reviewer and rule settings including task-only scope",()=>{expect(()=>validatePermissionSettings({reviewer:{type:"subagent",model:"unpaired"}})).toThrow("together");expect(()=>validatePermissionSettings({preauthorize:{scope:"project"}})).toThrow("task only");});
});
