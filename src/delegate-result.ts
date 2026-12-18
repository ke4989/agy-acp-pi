import type { AcpDelegateDetails } from "./update-collector.ts";
import { taskTimeoutLabel } from "./settings.ts";
import { permissionLabel, type PermissionMode } from "./permission-types.ts";

const OUTPUT_MARKER = "\n\nAGY output:\n";
export interface SessionDetails {
  state: "new" | "resumed" | "not-established";
  id?: string;
  resumable: boolean;
  bound: boolean;
  child: "closed" | "not-started";
}
export interface ResultText { content: Array<{ type: "text"; text: string }>; details: AcpDelegateDetails; isError?: boolean; }
export function reportResult(result: ResultText): ResultText {
  const status = result.isError || result.details.outcome === "failed" ? "Failed" : result.details.cancelled ? "Cancelled" : "Completed";
  const config = result.details.configuration;
  const session = result.details.session;
  const single = (value: string) => value.replace(/[\r\n]/g, " ");
  const header = [
    `Status: ${status}`,
    `Model confirmed by AGY: ${config ? single(config.appliedModel) + " [" + (config.modelId ?? "ID not reported") + "]" : "not confirmed"}`,
    `Thinking confirmed by AGY: ${config ? single(config.appliedEffort) + " [" + (config.effortId ?? "ID not reported") + "]" : "not confirmed"}`,
    ...(result.details.permission ? [`Permission Mode: ${permissionLabel(result.details.permission.mode as PermissionMode)}`, `Approval Method: ${result.details.permission.approvalMethod === "agent" ? "Agent" : "Manual"}`, ...(result.details.permission.mode === "sandbox" ? ["Sandbox: requested; operating-system isolation is not verified. AGY support depends on the platform."] : [])] : []),
    `Duration: ${((result.details.durationMs ?? 0) / 1000).toFixed(1)}s`,
    ...(!result.details.timeoutMs ? [] : [`Execution limit: ${taskTimeoutLabel(result.details.timeoutMs)}${result.details.timeoutMs === 0 ? "" : " (manual approval waits not counted)"}`]),
    ...(result.details.executionMs === undefined ? [] : [`Execution time: ${(result.details.executionMs / 1000).toFixed(1)}s; manual approval wait: ${((result.details.humanWaitMs ?? 0) / 1000).toFixed(1)}s`]),
    ...(result.details.deadlineAt === undefined ? [] : [`Execution deadline (UTC): ${new Date(result.details.deadlineAt).toISOString()}`]),
    ...(result.details.failureKind ? [`Failure type: ${result.details.failureKind}`] : []),
    ...(result.details.toolFailures?.length ? [`Tool failures reported: ${result.details.toolFailures.length}; inspect the AGY output and verify recovery.`, ...result.details.toolFailures.slice(-5).map(tool => `tool_error: ${single(tool.title).slice(0, 200)} [${single(tool.id)}]`)] : []),
    `Session: ${session?.state ?? "not-established"}; ID: ${session?.id ?? "none"}; can resume: ${session?.resumable ? "yes" : "no"}; bound to this branch: ${session?.bound ? "yes" : "no"}; AGY process: ${session?.child ?? "not-started"}`,
  ].join("\n");
  const output = result.content.map(item => item.text).join("\n");
  const text = header + OUTPUT_MARKER + output;
  return { ...result, content: [{ type: "text", text: text.slice(0, 50_000) }], details: { ...result.details, status, ...(text.length > 50_000 ? { truncated: true } : {}) } };
}
export function resultOutput(text: string, details: AcpDelegateDetails | undefined): string {
  const index = details?.status ? text.indexOf(OUTPUT_MARKER) : -1;
  return index < 0 ? text : text.slice(index + OUTPUT_MARKER.length);
}
/** Compact policy/method lines for user-facing renderers that strip the model-visible header. */
export function permissionSummary(details: AcpDelegateDetails | undefined): string[] {
  const permission = details?.permission;
  if (!permission) return [];
  return [
    `Permission Mode: ${permissionLabel(permission.mode as PermissionMode)} · Approval Method: ${permission.approvalMethod === "agent" ? "Agent" : "Manual"}` + (permission.toolPermission ? ` · AGY policy: ${permission.toolPermission}` : ""),
    ...(permission.mode === "sandbox" ? ["Sandbox requested; operating-system isolation is not verified."] : []),
    ...(details?.toolFailures?.length ? [`Tool failures reported: ${details.toolFailures.length}; inspect the AGY output and verify recovery.`] : []),
  ];
}
