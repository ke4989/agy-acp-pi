import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { State } from "./executor.ts";
import type { FailureKind } from "./errors.ts";
import type { Configuration } from "./session-config.ts";
import { taskElapsedLabel, type UiPreferences } from "./settings.ts";
import { permissionLabel, type ResolvedPermission, type ApprovalCounts } from "./permission-types.ts";
import { normalizedText } from "./tool-renderer.ts";

export interface TaskDetail {
  id: number;
  state: State | "Queued";
  task: string;
  requestedModel?: string;
  requestedEffort?: string;
  configuration?: Configuration;
  queuedAt: number;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  timeoutMs?: number;
  executionMs?: number;
  humanWaitMs?: number;
  deadlineAt?: number;
  lastProgressAt?: number;
  noProgressMs?: number;
  error?: string;
  failureKind?: FailureKind;
  counts?: ApprovalCounts;
  permission?: ResolvedPermission;
}
export const finishedTask = (task: TaskDetail): boolean => ["Completed", "Failed", "Cancelled"].includes(task.state);
export function visibleTasks(tasks: TaskDetail[], ui: UiPreferences): TaskDetail[] {
  if (!tasks.some(task => !finishedTask(task)) && !ui.taskKeepRecent) return [];
  const rank = (task: TaskDetail) => task.state === "Queued" ? 1 : finishedTask(task) ? 2 : 0;
  return [...tasks].sort((a, b) => rank(a) - rank(b) || (finishedTask(a) && finishedTask(b) ? (b.finishedAt ?? 0) - (a.finishedAt ?? 0) || b.id - a.id : a.queuedAt - b.queuedAt));
}
export function taskLines(tasks: TaskDetail[], ui: UiPreferences, width: number, theme: Theme, rows = ui.taskMaxRows ?? 3): string[] {
  const safe = (value: string) => normalizedText(value).replace(/\s+/g, " ");
  return visibleTasks(tasks, ui).slice(0, Math.min(rows, ui.taskMaxRows ?? 3)).map(task => {
    const narrow = width < 70;
    const label = ({ Connecting: "Connecting", Configuring: "Configuring", "Planning permissions": "Planning", "Reviewing permission": "Reviewing", "Waiting for permission": "Awaiting approval" } as Record<string, string>)[task.state] ?? task.state;
    const state = truncateToWidth(label, width < 40 ? Math.max(2, Math.floor(width * .18)) : narrow ? 10 : 18, "…");
    const separator = width < 40 ? " " : " │ ";
    const model = task.configuration ? `${task.configuration.appliedModel}/${task.configuration.appliedEffort}` : `requested ${task.requestedModel ?? "AGY default"}${task.requestedEffort ? "/" + task.requestedEffort : ""}`;
    const modelText = truncateToWidth(safe(model), Math.max(3, Math.min(36, Math.floor(width * (width < 40 ? .25 : .3)))), "…");
    const elapsed = taskElapsedLabel(task.executionMs ?? task.durationMs ?? Date.now() - (task.startedAt ?? task.queuedAt), task.timeoutMs);
    const waiting = task.state === "Waiting for permission" || task.state === "Reviewing permission";
    let tail = (waiting ? "approval " : "") + elapsed;
    if (task.permission && width >= 110) tail += " · " + permissionLabel(task.permission.mode) + "/" + (task.permission.approvalMethod === "agent" ? "Agent" : "Manual");
    if (task.failureKind && width >= 110) tail += " " + task.failureKind;
    if (task.counts && ui.approvalCounts === true && width >= 110 && !finishedTask(task)) tail += ` A${task.counts.autoApproved + task.counts.agentApproved}/R${task.counts.rejected}/M${task.counts.manual}`;
    const fixed = visibleWidth(state) + visibleWidth(modelText) + visibleWidth(tail) + visibleWidth(separator) * 3;
    const summary = truncateToWidth(safe(task.task), Math.max(0, width - fixed), "…");
    const color = task.state === "Failed" ? "error" : task.state === "Completed" ? "success" : waiting ? "warning" : finishedTask(task) || task.state === "Queued" ? "muted" : "accent";
    return truncateToWidth(theme.fg(color, state) + theme.fg("dim", separator) + theme.fg("muted", modelText) + theme.fg("dim", separator) + summary + theme.fg("dim", separator + tail), width);
  });
}
