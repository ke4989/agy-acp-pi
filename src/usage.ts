import type { AgentConfig } from "./config.ts";
import { runCli, type CliResult } from "./cli.ts";
import { normalize, splitRequest } from "./session-config.ts";
import { redactText } from "./redact.ts";
export interface UsagePreferences { autoRefresh?: boolean; intervalSeconds?: number; onStartup?: boolean; afterTask?: boolean; timeoutMs?: number; }
export interface QuotaBucket { id: string; name: string; window: string; remainingFraction?: number; remainingCount?: number; resetAt?: string; exhausted?: boolean; }
export interface QuotaGroup { name: string; description?: string; models: string[]; buckets: QuotaBucket[]; }
export interface UsageData { groups: QuotaGroup[]; fetchedAt: string; source: string; credits?: unknown; }
export interface UsageSnapshot { data?: UsageData; loading: boolean; stale: boolean; error?: string; lastAttemptAt?: string; failures: number; }
export function parseUsage(raw: string, fetchedAt = new Date().toISOString()): UsageData {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("Unsupported official AGY usage JSON schema: invalid JSON; no quota values were inferred"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Unsupported official AGY usage JSON schema: expected an object; no quota values were inferred");
  const body = parsed as Record<string, unknown>;
  if (body.status !== "SUCCESS") throw new Error("AGY usage returned non-success status: " + String(body.status));
  const command = body.command as { name?: string; data?: { groups?: unknown; credits?: unknown } } | undefined;
  if (command?.name !== "usage" || !Array.isArray(command.data?.groups)) throw new Error("Unsupported official AGY usage JSON schema; no quota values were inferred");
  const groups = command.data.groups.map((value: unknown): QuotaGroup => {
    if (!value || typeof value !== "object") throw new Error("Invalid quota group");
    const group = value as Record<string, unknown>;
    if (typeof group.name !== "string" || !Array.isArray(group.buckets)) throw new Error("Invalid quota group fields");
    const description = typeof group.description === "string" ? group.description : undefined;
    // This is the actual 1.5.21 output. Without an explicit model list we do not
    // guess membership from a group name or from a hard-coded family mapping.
    const names = description?.startsWith("Models within this group: ") ? description.slice("Models within this group: ".length).split(",").map(value => value.trim()).filter(Boolean) : [];
    const buckets = group.buckets.map((value: unknown): QuotaBucket => {
      if (!value || typeof value !== "object") throw new Error("Invalid quota bucket");
      const bucket = value as Record<string, unknown>;
      if (typeof bucket.id !== "string" || typeof bucket.name !== "string" || typeof bucket.window !== "string") throw new Error("Invalid quota bucket fields");
      const fraction = bucket.remaining_fraction;
      if (fraction !== undefined && (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction < 0 || fraction > 1)) throw new Error("Invalid remaining_fraction");
      const count = bucket.remaining_count;
      if (count !== undefined && (typeof count !== "number" || !Number.isFinite(count) || count < 0)) throw new Error("Invalid remaining_count");
      const reset = typeof bucket.reset_time === "string" && Number.isFinite(Date.parse(bucket.reset_time)) && Date.parse(bucket.reset_time) > 0 ? bucket.reset_time : undefined;
      return { id: bucket.id, name: bucket.name, window: bucket.window, remainingFraction: fraction as number | undefined, remainingCount: count as number | undefined, resetAt: reset, exhausted: fraction === 0 || count === 0 };
    });
    return { name: group.name, description, models: names, buckets };
  });
  return { groups, fetchedAt, source: "official AGY usage command", ...(command.data?.credits !== undefined ? { credits: command.data.credits } : {}) };
}
export function quotaGroup(data: UsageData | undefined, model: string | undefined): QuotaGroup | undefined {
  if (!data || !model) return undefined;
  const query = normalize(splitRequest(model, undefined).model ?? model).split(" ");
  const groups = data.groups.filter(group => group.models.some(name => { const words = normalize(name).split(" "); return query.every(word => words.includes(word)); }));
  return groups.length === 1 ? groups[0] : undefined;
}
export function countdown(time: string | undefined, now = Date.now()): string {
  if (!time) return "unknown";
  const minutes = Math.max(0, Math.ceil((Date.parse(time) - now) / 60000));
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes % 1440 / 60)}h`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
export class UsageService {
  #snapshot: UsageSnapshot = { loading: false, stale: true, failures: 0 };
  get snapshot(): UsageSnapshot {
    const data = this.#snapshot.data;
    const expired = !data || Date.now() - Date.parse(data.fetchedAt) >= (this.preferences().intervalSeconds ?? 300) * 1000;
    return { ...this.#snapshot, stale: this.#snapshot.stale || expired };
  }
  version?: string;
  #inflight?: Promise<UsageSnapshot>;
  #timer?: NodeJS.Timeout;
  #controller?: AbortController;
  #stopped = false;
  constructor(readonly config: () => AgentConfig, readonly preferences: () => UsagePreferences, readonly changed: () => void = () => {}, readonly cli: typeof runCli = runCli) {}
  start(): void { this.#stopped = false; if (this.preferences().onStartup !== false) void this.refresh(); else this.schedule(); }
  schedule(): void {
    if (this.#timer) clearTimeout(this.#timer);
    if (this.#stopped || this.preferences().autoRefresh === false) return;
    const interval = (this.preferences().intervalSeconds ?? 300) * 1000;
    const backoff = Math.min(8, 2 ** this.snapshot.failures);
    this.#timer = setTimeout(() => { void this.refresh(); }, interval * backoff); this.#timer.unref();
  }
  get(refresh = false): Promise<UsageSnapshot> { return refresh || !this.snapshot.data ? this.refresh() : Promise.resolve(this.snapshot); }
  refresh(): Promise<UsageSnapshot> {
    if (this.#inflight) return this.#inflight;
    if (this.#stopped) return Promise.resolve(this.snapshot);
    this.#inflight = this.#query().finally(() => { this.#inflight = undefined; this.schedule(); });
    return this.#inflight;
  }
  async #query(): Promise<UsageSnapshot> {
    this.#controller = new AbortController(); this.#snapshot.loading = true; this.#snapshot.lastAttemptAt = new Date().toISOString(); this.changed();
    try {
      const config = this.config(); const signal = this.#controller.signal; const timeout = this.preferences().timeoutMs ?? 20000;
      if (!this.version) this.version = (await this.cli(config, ["--version"], signal, timeout)).stdout.trim();
      const match = /(?:^|\s)(\d+)\.(\d+)\.(\d+)/.exec(this.version);
      if (!match) throw new Error("Could not determine AGY CLI version for official usage capability");
      const newer = Number(match[1]) > 1 || Number(match[2]) > 5 || Number(match[2]) === 5 && Number(match[3]) >= 22;
      const args = newer ? ["usage", "--json"] : ["-p", "/usage", "--output-format", "json"];
      const result = await this.cli(config, args, signal, timeout);
      let data: UsageData;
      try { data = parseUsage(result.stdout); }
      catch (error) { throw new Error(`AGY ${this.version} (${args.join(" ")}) quota response could not be parsed: ${error instanceof Error ? error.message : String(error)}. Quota unavailable; any previous values remain cached and stale. Check the official CLI version and report the schema change.`); }
      if (!this.#stopped) this.#snapshot = { data, loading: false, stale: false, failures: 0, lastAttemptAt: this.#snapshot.lastAttemptAt };
    } catch (error) { if (!this.#stopped) this.#snapshot = { ...this.#snapshot, loading: false, stale: true, error: redactText(error instanceof Error ? error.message : String(error)), failures: this.#snapshot.failures + 1 }; }
    finally { if (this.#stopped) this.#snapshot.loading = false; else this.changed(); this.#controller = undefined; }
    return this.snapshot;
  }
  async stop(): Promise<void> { this.#stopped = true; if (this.#timer) clearTimeout(this.#timer); this.#controller?.abort(); await this.#inflight; }
}
