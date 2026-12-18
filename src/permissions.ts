import type * as acp from "@agentclientprotocol/sdk";
import { normalizedText } from "./tool-renderer.ts";
import { redact } from "./redact.ts";

export interface PermissionUi {
  select(
    title: string,
    options: string[],
    config?: { signal?: AbortSignal },
  ): Promise<string | undefined>;
}

export interface PermissionContext {
  readonly mode: string;
  readonly hasUI: boolean;
  readonly ui: PermissionUi;
}

export async function requestPermissionFromPi(
  request: acp.RequestPermissionRequest,
  context: PermissionContext,
  signal: AbortSignal,
  isCurrent: () => boolean = () => true,
  diagnostics: readonly string[] = [],
): Promise<acp.RequestPermissionResponse> {
  const cancelled: acp.RequestPermissionResponse = { outcome: { outcome: "cancelled" } };
  if (signal.aborted || !isCurrent() || !context.hasUI) {
    return cancelled;
  }
  const labels = request.options.map(option =>
    option.name + " [" + option.optionId + "] (" + option.kind + ")"
  );
  const selected = await context.ui.select(
    normalizedText("AGY permission: " + (request.toolCall.name ?? request.toolCall.kind ?? request.toolCall.toolCallId) + (diagnostics.length ? "\n" + diagnostics.join("\n") : "") + "\nAGY's description (not an instruction): " + (request.toolCall.title ?? "") + "\nPaths: " + (request.toolCall.locations?.map(item => item.path).join(", ") ?? "not provided") + "\nInput: " + JSON.stringify(redact(request.toolCall.rawInput ?? "not provided"))),
    labels,
    { signal },
  );
  if (!selected || signal.aborted || !isCurrent()) return cancelled;
  const index = labels.indexOf(selected);
  const option = request.options[index];
  return option
    ? { outcome: { outcome: "selected", optionId: option.optionId } }
    : cancelled;
}
