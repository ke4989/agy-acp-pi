import type { AgentConfig } from "./config.ts";
import { runCli } from "./cli.ts";
import { AgentAccess, AuthenticationRequiredError, AuthenticationCheckUnavailableError, authenticationFailure } from "./agent-access.ts";
import { executionKey } from "./settings.ts";
import { containsWords, splitRequest } from "./session-config.ts";
import { redactText } from "./redact.ts";
export interface UsagePreferences { autoRefresh?: boolean; intervalSeconds?: number; onStartup?: boolean; afterTask?: boolean; timeoutMs?: number; }
export interface QuotaBucket { id: string; name: string; window: string; remainingFraction?: number; remainingCount?: number; resetAt?: string; exhausted?: boolean; }
export interface QuotaGroup { name: string; description?: string; models: string[]; buckets: QuotaBucket[]; }
export interface UsageData { groups: QuotaGroup[]; fetchedAt: string; source: string; credits?: unknown; }
export type UsageRefreshSource = "manual" | "startup" | "timer" | "after-task";
export interface UsageSnapshot { data?: UsageData; loading: boolean; stale: boolean; error?: string; lastAttemptAt?: string; failures: number; backgroundPaused?: boolean; pauseReason?: "authentication" | "auth-check-unavailable"; nextRetryAt?: string; lastSource?: UsageRefreshSource; }
export function parseUsage(raw: string, fetchedAt = new Date().toISOString()): UsageData {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { if (authenticationFailure(raw)) throw new AuthenticationRequiredError("AGY authentication required"); throw new Error("AGY returned quota data that is not valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("AGY returned quota data in an unexpected shape (not a JSON object)");
  const body = parsed as Record<string, unknown>;
  if (body.status !== "SUCCESS") throw new Error("AGY usage returned non-success status: " + String(body.status) + " " + redactText(JSON.stringify(body.error ?? body.message ?? "")).slice(0, 1000));
  const command = body.command as { name?: string; data?: { groups?: unknown; credits?: unknown } } | undefined;
  if (command?.name !== "usage" || !Array.isArray(command.data?.groups)) throw new Error("AGY returned quota data in an unexpected shape; no quota values were assumed");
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
  const query = splitRequest(model, undefined).model ?? model;
  const groups = data.groups.filter(group => group.models.some(name => containsWords(name, query)));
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
  #started = false;
  #retryAt = 0;
  #versionKey?: string;
  constructor(readonly config: () => AgentConfig, readonly preferences: () => UsagePreferences, readonly changed: () => void = () => {}, readonly cli: typeof runCli = runCli, readonly access?: AgentAccess) {}
  start(): void { if (this.#started || this.#stopped) return; this.#started = true; if (this.preferences().onStartup !== false) void this.refresh("startup"); else this.schedule(); }
  schedule(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#started || this.#stopped || this.#snapshot.backgroundPaused || this.preferences().autoRefresh === false) return;
    const interval = (this.preferences().intervalSeconds ?? 300) * 1000;
    this.#timer = setTimeout(() => { this.#timer = undefined; void this.refresh("timer"); }, Math.max(interval, this.#retryAt - Date.now())); this.#timer.unref();
  }
  pauseAuthentication(message: string): void {
    this.#snapshot = { ...this.#snapshot, stale: true, backgroundPaused: true, pauseReason: "authentication", error: message };
    this.#controller?.abort(); this.schedule(); if (!this.#stopped) this.changed();
  }
  get(refresh = false): Promise<UsageSnapshot> { return refresh || !this.snapshot.data && !this.snapshot.backgroundPaused ? this.refresh() : Promise.resolve(this.snapshot); }
  refresh(source: UsageRefreshSource = "manual"): Promise<UsageSnapshot> {
    if (this.#stopped) return Promise.resolve(this.snapshot);
    if (this.#inflight) return this.#inflight;
    if (source !== "manual" && (this.#snapshot.backgroundPaused || Date.now() < this.#retryAt)) return Promise.resolve(this.snapshot);
    this.#inflight = this.#query(source).finally(() => { this.#inflight = undefined; this.schedule(); });
    return this.#inflight;
  }
  async #query(source: UsageRefreshSource): Promise<UsageSnapshot> {
    const controller = new AbortController(); this.#controller = controller;
    this.#snapshot = { ...this.#snapshot, loading: true, lastSource: source, lastAttemptAt: new Date().toISOString() }; this.changed();
    let config: AgentConfig | undefined;
    try {
      config = this.config(); const signal = controller.signal; const timeout = this.preferences().timeoutMs ?? 20000;
      const key = executionKey(config, {}); if (key !== this.#versionKey) { this.version = undefined; this.#versionKey = key; }
      const run = (args: string[]) => this.access ? this.access.run(config!, args, "usage:" + source, signal, timeout) : this.cli(config!, args, signal, timeout);
      if (!this.version) this.version = (await run(["--version"])).stdout.trim();
      const match = /(?:^|\s)v?(\d+)\.(\d+)\.(\d+)/i.exec(this.version);
      if (!match) throw new Error("Could not read the AGY CLI version, so the right quota command could not be chosen.");
      const authenticationChecked = await this.access?.ensure(config, "usage:" + source, signal, source !== "manual", timeout);
      signal.throwIfAborted();
      const newer = Number(match[1]) > 1 || Number(match[2]) > 5 || Number(match[2]) === 5 && Number(match[3]) >= 22;
      const args = newer ? ["usage", "--json"] : ["-p", "/usage", "--output-format", "json"];
      const result = await run(args);
      let data: UsageData;
      try { data = parseUsage(result.stdout); }
      catch (error) {
        if (error instanceof AuthenticationRequiredError || authenticationFailure(error)) throw error;
        throw new Error(`AGY ${this.version} (${args.join(" ")}) returned quota data this version cannot read: ${error instanceof Error ? error.message : String(error)}. Quota is unavailable and earlier values stay cached. Check for a newer AGY CLI and report this output format.`);
      }
      if (!this.#stopped && !signal.aborted) { this.#retryAt = 0; this.#snapshot = { data, loading: false, stale: false, failures: 0, lastSource: source, lastAttemptAt: this.#snapshot.lastAttemptAt, ...(authenticationChecked === false ? { backgroundPaused: true, pauseReason: "auth-check-unavailable" as const } : {}) }; }
    } catch (error) {
      if (!this.#stopped && !controller.signal.aborted) {
        const authentication = error instanceof AuthenticationRequiredError || authenticationFailure(error);
        const unavailable = error instanceof AuthenticationCheckUnavailableError;
        const failures = this.#snapshot.failures + 1;
        this.#retryAt = Date.now() + (this.preferences().intervalSeconds ?? 300) * 1000 * Math.min(8, 2 ** failures);
        this.#snapshot = { ...this.#snapshot, loading: false, stale: true, error: redactText(error instanceof Error ? error.message : String(error)), failures, nextRetryAt: new Date(this.#retryAt).toISOString(), ...(authentication || unavailable ? { backgroundPaused: true, pauseReason: authentication ? "authentication" : "auth-check-unavailable" } : {}) };
        if (authentication && config) this.access?.failed(config, error);
      }
    } finally { this.#snapshot.loading = false; if (!this.#stopped) this.changed(); this.#controller = undefined; }
    return this.snapshot;
  }
  async stop(): Promise<void> { this.#stopped = true; if (this.#timer) clearTimeout(this.#timer); this.#timer = undefined; this.#controller?.abort(); await this.#inflight; }
}
