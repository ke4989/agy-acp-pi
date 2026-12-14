import { AcpAdapterError, AcpCancelledError } from "./errors.ts";
import type { AcpProgressEvent } from "./update-collector.ts";

// Some AGY failures arrive as ordinary agent text followed by end_turn.
// Match explicit service diagnostics, not broad words such as 'error'.
export function assertTaskOutcome(text: string, stopReason: string, events: readonly AcpProgressEvent[]): void {
  if (stopReason === "cancelled") throw new AcpCancelledError("AGY cancelled the task");
  const diagnostic = /verification required|authentication required|unauthenticated|(?:quota|rate limit) (?:exceeded|exhausted)|resource_exhausted|(?:proxy|network) (?:connection )?(?:failed|error)|\b(?:econnrefused|enotfound|etimedout)\b|(?:account|identity) verification (?:is )?required/i;
  if (diagnostic.test(text)) {
    // Agent-authored diagnostics are not evidence of a transport-level timeout.
    const kind = /authentication required|unauthenticated/i.test(text) ? "authentication" : "agent_error";
    throw new AcpAdapterError("AGY reported a service failure: " + text.slice(0, 2000), undefined, { kind });
  }
  if (stopReason !== "end_turn") throw new AcpAdapterError(`AGY stopped with ${stopReason}; task completion is unconfirmed. ${text.slice(0, 500)}`);
  const errorEvent = events.find(event => event.kind === "error" || event.kind === "error_message");
  if (errorEvent) throw new AcpAdapterError("AGY reported an error event; task completion is unconfirmed. " + (errorEvent.text ?? ""), undefined, { kind: errorEvent.toolCallId ? "tool_error" : "agent_error" });
  if (!text.trim() || text === "ACP agent completed without a text response.") throw new AcpAdapterError("AGY returned no final text; task completion is unconfirmed.");
}
