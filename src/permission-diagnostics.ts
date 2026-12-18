import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { ApprovalAudit } from "./permission-types.ts";

export function permissionHistory(branch: readonly SessionEntry[], current: readonly ApprovalAudit[] = []): ApprovalAudit[] {
  const entries = branch.filter(entry => entry.type === "custom" && entry.customType === "agy-acp/permission").map(entry => (entry as { data: ApprovalAudit }).data);
  const merged = [...entries], persisted = new Map<string, number>();
  const key = (entry: ApprovalAudit) => `${entry.time}/${entry.requestHash}`;
  for (const entry of entries) persisted.set(key(entry), (persisted.get(key(entry)) ?? 0) + 1);
  for (const entry of current) {
    const count = persisted.get(key(entry)) ?? 0;
    if (count) persisted.set(key(entry), count - 1);
    else merged.push(entry);
  }
  return merged.slice(-100);
}
export function permissionHistoryLines(entries: readonly ApprovalAudit[]): string[] {
  if (!entries.length) return ["No permission requests"];
  return entries.flatMap(entry => {
    const diagnostic = entry.diagnostic;
    return [
      `${entry.time} · ${entry.tool} · ${entry.mode}${diagnostic ? " / " + diagnostic.approvalMethod : ""} · ${entry.source} · ${entry.decision}`,
      entry.reason,
      ...(diagnostic ? [
        `Preauthorization: ${diagnostic.preauthorization.outcome} · ${diagnostic.preauthorization.rules} rules · ${diagnostic.preauthorization.rejectedRules} invalid rules${diagnostic.preauthorization.reason ? " · " + diagnostic.preauthorization.reason : ""}`,
        `Operation: ${diagnostic.operationComplete ? "complete" : "incomplete"} · fields ${diagnostic.inputKeys.join(", ") || "none"}${diagnostic.parseIssues.length ? " · " + diagnostic.parseIssues.join("; ") : ""}`,
        `Direct user context: ${diagnostic.authorization.messageCount} messages · ${diagnostic.authorization.chars} characters · ${diagnostic.durationMs}ms`,
        ...(diagnostic.manualReason ? ["Manual approval reason: " + diagnostic.manualReason] : []),
      ] : ["Detailed parsing/approval diagnostics were not recorded by this version"]),
      ...(entry.reviewAttempts?.map(attempt => `  ${attempt.reviewer}: ${attempt.outcome}${attempt.inference?.model ? " · " + attempt.inference.model : ""} · ${attempt.durationMs ?? "unknown"}ms · ${attempt.inference?.calls ?? "unknown"} calls · ${attempt.reason}`) ?? []),
    ];
  });
}
