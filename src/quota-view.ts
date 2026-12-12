import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { countdown, type UsageSnapshot } from "./usage.ts";
import { normalizedText } from "./tool-renderer.ts";

export function quotaLines(snapshot: UsageSnapshot, width: number, theme: Theme, allModels = false): string[] {
  const fg = theme.fg.bind(theme);
  const lines: string[] = [];
  const data = snapshot.data;
  if (snapshot.loading) lines.push(fg("accent", "Refreshing official AGY quota…"));
  if (snapshot.error) lines.push(...wrapTextWithAnsi(fg("error", normalizedText(snapshot.error).split("\n")[0]!), width));
  if (!data) return [...lines, fg("muted", "No quota snapshot yet")];
  const updated = new Date(data.fetchedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  lines.push(fg("dim", `Updated ${updated} · ${snapshot.stale ? "cached / stale" : "fresh"}`));
  for (const group of data.groups) {
    lines.push("", fg("accent", truncateToWidth(group.name, width)));
    const models = allModels ? group.models.join(", ") : group.models.slice(0, 2).join(", ") + (group.models.length > 2 ? ` +${group.models.length - 2} more` : "");
    lines.push(...wrapTextWithAnsi(fg("dim", "Models: " + (models || "membership unknown")), width));
    for (const bucket of group.buckets) {
      const amount = bucket.remainingFraction === undefined ? bucket.remainingCount === undefined ? "unknown" : String(bucket.remainingCount) : (bucket.remainingFraction * 100).toFixed(1) + "%";
      const label = bucket.window === "weekly" ? "Week" : bucket.window;
      const color = bucket.remainingFraction === undefined ? "muted" : bucket.remainingFraction >= .5 ? "success" : bucket.remainingFraction >= .2 ? "warning" : "error";
      const length = Math.max(0, Math.min(24, width - visibleWidth(label) - visibleWidth(amount) - 3));
      const filled = Math.round(length * (bucket.remainingFraction ?? 0));
      const bar = bucket.remainingFraction === undefined || length < 3 ? "" : fg(color, "█".repeat(filled)) + fg("dim", "░".repeat(length - filled)) + " ";
      lines.push(truncateToWidth(`${label} ${bar}${fg(color, amount)}`, width));
      lines.push(fg("dim", "  Reset " + (bucket.resetAt ? "in " + countdown(bucket.resetAt) : "unknown")));
    }
  }
  if (data.credits !== undefined) lines.push("", ...wrapTextWithAnsi("AI Credits: " + JSON.stringify(data.credits), width));
  return lines.map(line => truncateToWidth(line, width));
}
