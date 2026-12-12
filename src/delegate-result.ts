import type { AcpDelegateDetails } from "./update-collector.ts";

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
    `ACP confirmed model: ${config ? single(config.appliedModel) + " [" + (config.modelId ?? "ID not exposed") + "]" : "unconfirmed"}`,
    `ACP confirmed thinking: ${config ? single(config.appliedEffort) + " [" + (config.effortId ?? "ID not exposed") + "]" : "unconfirmed"}`,
    `Duration: ${((result.details.durationMs ?? 0) / 1000).toFixed(1)}s (${result.details.durationMs ?? 0} ms)`,
    `Session: ${session?.state ?? "not-established"}; ID: ${session?.id ?? "none"}; resumable: ${session?.resumable ? "yes" : "no"}; branch bound: ${session?.bound ? "yes" : "no"}; ACP child: ${session?.child ?? "not-started"}`,
  ].join("\n");
  const output = result.content.map(item => item.text).join("\n");
  const text = header + OUTPUT_MARKER + output;
  return { ...result, content: [{ type: "text", text: text.slice(0, 50_000) }], details: { ...result.details, status, ...(text.length > 50_000 ? { truncated: true } : {}) } };
}
export function resultOutput(text: string, details: AcpDelegateDetails | undefined): string {
  const index = details?.status ? text.indexOf(OUTPUT_MARKER) : -1;
  return index < 0 ? text : text.slice(index + OUTPUT_MARKER.length);
}
