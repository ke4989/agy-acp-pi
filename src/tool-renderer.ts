import type { AgentToolResult, Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text, type Component } from "@earendil-works/pi-tui";
import type { AcpDelegateDetails } from "./update-collector.ts";
import { permissionSummary, resultOutput } from "./delegate-result.ts";
import { lifecycleFromPartial } from "./lifecycle.ts";
import { taskElapsedLabel } from "./settings.ts";
const COLLAPSED_LINES = 3, COLLAPSED_CHARS = 360;
interface DelegateArgs { task: string; model?: string; effort?: string; proxyPort?: number; newSession?: boolean; }
interface RenderContext { readonly lastComponent: Component | undefined; readonly executionStarted: boolean; readonly expanded: boolean; readonly isError: boolean; }
interface RenderOptions { readonly expanded: boolean; readonly isPartial: boolean; }
function textComponent(context: RenderContext, content: string): Text { const text = context.lastComponent instanceof Text ? context.lastComponent : new Text("", 0, 0); text.setText(content); return text; }
export function normalizedText(value: string): string {
  const stripped = stripTerminalSequences(value.replace(/\r\n?/g, "\n")); let safe = "";
  for (const character of stripped) { const code = character.codePointAt(0); if (character === "\n" || character === "\t" || (code !== undefined && code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f) && !(code >= 0xd800 && code <= 0xdfff) && !(code >= 0xfff9 && code <= 0xfffb))) safe += character; }
  return safe.trim();
}
export function displayText(value: string, expanded: boolean): { text: string; truncated: boolean } { const full = normalizedText(value); if (expanded || !full) return { text: full, truncated: false }; const lines = full.split("\n"); let preview = lines.slice(0, COLLAPSED_LINES).join("\n"); let truncated = lines.length > COLLAPSED_LINES; if (preview.length > COLLAPSED_CHARS) { preview = preview.slice(0, COLLAPSED_CHARS).trimEnd(); truncated = true; } return { text: preview, truncated }; }
function textOutput(result: AgentToolResult<AcpDelegateDetails>): string { return result.content.filter((content): content is Extract<typeof content, { type: "text" }> => content.type === "text").map(content => content.text).join("\n"); }
export const agyDelegateRenderers = {
  renderCall(args: DelegateArgs, theme: Theme, context: RenderContext): Component {
    let content = theme.fg("toolTitle", theme.bold("AGY")) + theme.fg("muted", " · ") + theme.fg("muted", "Task");
    const model = [args.model, args.effort].filter(Boolean).join(" "); if (model) content += theme.fg("muted", " · ") + model;
    if (args.proxyPort) content += theme.fg("muted", " · :" + args.proxyPort);
    const task = displayText(args.task ?? "", context.expanded); content += "\n" + theme.fg("muted", "Task: ") + theme.fg("toolOutput", task.text || "(empty)"); if (task.truncated) content += theme.fg("muted", "\n… (toggle tool details to expand)");
    return textComponent(context, content);
  },
  renderResult(result: AgentToolResult<AcpDelegateDetails>, options: RenderOptions, theme: Theme, context: RenderContext): Component {
    const details = result.details;
    if (options.isPartial) { const active = lifecycleFromPartial(result); const label = active === "waiting_permission" ? "Waiting for permission" : active === "starting" ? "Starting" : "Running"; return textComponent(context, theme.fg("muted", "Status: ") + theme.fg("accent", label) + (details?.configuration?.appliedModel ? theme.fg("muted", " · " + details.configuration.appliedModel + " · " + details.configuration.appliedEffort) : "")); }
    const status = context.isError ? "Failed" : details?.cancelled ? "Cancelled" : details?.outcome === "failed" ? "Failed" : "Completed"; const color = status === "Completed" ? "success" : status === "Failed" ? "error" : "warning";
    let content = theme.fg("muted", "Status: ") + theme.fg(color, status); if (details?.configuration) content += theme.fg("muted", " · " + details.configuration.appliedModel + " · " + details.configuration.appliedEffort); if (details?.durationMs !== undefined) content += theme.fg("muted", " · " + taskElapsedLabel(details.executionMs ?? details.durationMs, details.timeoutMs));
    if (details?.agent) content += "\n" + theme.fg("muted", "Agent: ") + normalizedText(details.agent);
    for (const line of permissionSummary(details)) content += "\n" + theme.fg("muted", line);
    if (details?.configuration?.requestedModel || details?.configuration?.requestedEffort) content += "\n" + theme.fg("muted", "Requested: ") + normalizedText([details.configuration.requestedModel, details.configuration.requestedEffort].filter(Boolean).join(" "));
    if (status === "Completed") { const output = displayText(resultOutput(textOutput(result), details), options.expanded); if (output.text) content += "\n" + theme.fg("muted", "Result: ") + theme.fg("toolOutput", output.text) + (output.truncated ? theme.fg("muted", "\n… (toggle tool details to expand)") : ""); }
    else content += "\n" + theme.fg("error", displayText(resultOutput(textOutput(result), details), options.expanded).text);
    return textComponent(context, content);
  },
};
