import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { countdown, quotaGroup, type QuotaBucket, type UsageSnapshot } from "./usage.ts";
import { normalizedText } from "./tool-renderer.ts";

function quotaAmount(bucket: QuotaBucket): string {
  return bucket.remainingFraction !== undefined ? (bucket.remainingFraction * 100).toFixed(1) + "%" : bucket.remainingCount !== undefined ? String(bucket.remainingCount) : "unavailable";
}

export function quotaSummary(snapshot: UsageSnapshot | undefined, model: string | undefined, resetCountdown = false): string {
  if (!snapshot?.data) return snapshot?.error ? "quota check failed" : snapshot?.loading ? "quota refreshing" : "quota unavailable";
  const group = quotaGroup(snapshot.data, model);
  const amount = !group ? "quota unknown" : !group.buckets.length ? "quota unavailable" : group.buckets.map(bucket => `${bucket.window}:${quotaAmount(bucket)}${resetCountdown ? "↻" + countdown(bucket.resetAt) : ""}`).join(" ");
  return (snapshot.error ? "quota check failed · " : "") + (snapshot.stale ? "cached " : "") + amount;
}

export function quotaLines(snapshot: UsageSnapshot, width: number, theme: Theme, allModels = false): string[] {
  const fg = theme.fg.bind(theme);
  const lines: string[] = [];
  const data = snapshot.data;
  if (snapshot.backgroundPaused) lines.push(...wrapTextWithAnsi(fg("warning", snapshot.pauseReason === "authentication" ? "Automatic refresh paused. Sign in with agy login, then choose Refresh Now." : "Automatic refresh is paused because this AGY CLI cannot confirm its sign-in status. Refresh Now still works."), width));
  else if (snapshot.nextRetryAt && Date.parse(snapshot.nextRetryAt) > Date.now()) lines.push(fg("dim", "Next automatic retry at " + new Date(snapshot.nextRetryAt).toLocaleTimeString()));
  if (snapshot.loading) lines.push(fg("accent", "Refreshing AGY quota…"));
  if (snapshot.error) lines.push(...wrapTextWithAnsi(fg("error", normalizedText(snapshot.error).split("\n")[0]!), width));
  if (!data) return [...lines, fg("muted", "No quota data yet.")];
  const updated = new Date(data.fetchedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  lines.push(fg("dim", `Updated ${updated} · ${snapshot.stale ? "cached / stale" : "fresh"}`));
  if (!data.groups.length) lines.push(fg("muted", "Quota data unavailable"));
  for (const group of data.groups) {
    lines.push("", fg("accent", truncateToWidth(group.name, width)));
    const models = allModels ? group.models.join(", ") : group.models.slice(0, 2).join(", ") + (group.models.length > 2 ? ` +${group.models.length - 2} more` : "");
    lines.push(...wrapTextWithAnsi(fg("dim", "Models: " + (models || "not reported by AGY")), width));
    if (!group.buckets.length) lines.push(fg("muted", "Quota data unavailable"));
    for (const bucket of group.buckets) {
      const amount = quotaAmount(bucket);
      const label = bucket.window === "weekly" ? "Week" : bucket.window;
      const color = bucket.remainingFraction === undefined ? "muted" : bucket.remainingFraction >= .5 ? "success" : bucket.remainingFraction >= .2 ? "warning" : "error";
      const length = Math.max(0, Math.min(24, width - visibleWidth(label) - visibleWidth(amount) - 3));
      const filled = Math.round(length * (bucket.remainingFraction ?? 0));
      const bar = bucket.remainingFraction === undefined || length < 3 ? "" : fg(color, "█".repeat(filled)) + fg("dim", "░".repeat(length - filled)) + " ";
      lines.push(truncateToWidth(`${label} ${bar}${fg(color, amount)}`, width));
      lines.push(fg("dim", "  Resets " + (bucket.resetAt ? "in " + countdown(bucket.resetAt) : "time unknown")));
    }
  }
  if (data.credits !== undefined) lines.push("", ...wrapTextWithAnsi("AI Credits (as reported by AGY): " + JSON.stringify(data.credits), width));
  return lines.map(line => truncateToWidth(line, width));
}
