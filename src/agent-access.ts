import { isOfficialAgy, type AgentConfig } from "./config.ts";
import { runCli } from "./cli.ts";
import { executionKey } from "./settings.ts";
import { redactText } from "./redact.ts";
import { AcpAdapterError, AcpCancelledError, failureKind, type FailureKind } from "./errors.ts";

export interface CallDiagnostic {
  id: number; source: string; command: string; args: string; proxy?: string; parentPid: number; pid?: number;
  startedAt: string; durationMs?: number; state: "running" | "completed" | "failed" | "cancelled"; error?: string; failureKind?: FailureKind;
}
export class AuthenticationRequiredError extends AcpAdapterError {
  constructor(message = "AGY authentication required") { super(message, undefined, { kind: "authentication" }); }
}
export class AuthenticationCheckUnavailableError extends Error {}
const unsupportedAuthCheck = /unknown (?:command|subcommand|flag|option|argument)|unrecognized|no such (?:command|flag|option|argument)|invalid choice|flag provided but not defined|not recognized/i;
function unavailable(background: boolean): false {
  if (background) throw new AuthenticationCheckUnavailableError("Automatic quota refresh is paused because this AGY CLI has no usable login --status check. Refresh Now still works. Upgrade AGY, or sign in through your custom launcher yourself.");
  return false;
}
export function authenticationFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /invalid_grant|not authenticated|no (?:saved )?credentials|not (?:signed|logged) in|(?:please|must) (?:sign|log) in|(?:authentication|login|sign[ -]in)[ _-](?:is[ _-])?required|unauthenticated|(?:refresh[ _-]?token|credentials?).{0,60}(?:expired|revoked|invalid|missing)|(?:HTTP|status(?: code)?)\s*[:=]?\s*401\b/i.test(message);
}

/** One extension runtime; no login command or browser-opening operation is performed here. */
export class AgentAccess {
  readonly calls: CallDiagnostic[] = [];
  #nextId = 1;
  #supported = new Map<string, boolean>();
  #blocked = new Map<string, string>();
  onAuthenticationRequired?: (message: string) => void;
  constructor(readonly changed: (call: CallDiagnostic) => void = () => {}, readonly cli: typeof runCli = runCli) {}
  begin(config: AgentConfig, args: readonly string[], source: string): { spawned(pid?: number): void; finish(error?: unknown): void } {
    const call: CallDiagnostic = { id: this.#nextId++, source, command: redactText(config.command), args: redactText(args.join(" ")), parentPid: process.pid, startedAt: new Date().toISOString(), state: "running" };
    const proxy = config.env.HTTPS_PROXY ?? config.env.HTTP_PROXY ?? process.env.HTTPS_PROXY ?? process.env.HTTP_PROXY;
    if (proxy) call.proxy = redactText(proxy);
    const start = Date.now(); this.calls.push(call); if (this.calls.length > 40) this.calls.shift();
    return {
      spawned: pid => { call.pid = pid; this.changed({ ...call }); },
      finish: error => { call.durationMs = Date.now() - start; call.failureKind = error ? failureKind(error) : undefined; call.state = error ? call.failureKind === "cancelled" ? "cancelled" : "failed" : "completed"; if (error) call.error = redactText(error instanceof Error ? error.message : String(error)).slice(-2000); this.changed({ ...call }); },
    };
  }
  async run(config: AgentConfig, args: string[], source: string, signal?: AbortSignal, timeoutMs = 20000) {
    const call = this.begin(config, args, source);
    try { const result = await this.cli(config, args, signal, timeoutMs, pid => call.spawned(pid)); call.finish(); return result; }
    catch (error) { const cause = signal?.aborted ? signal.reason instanceof AcpAdapterError || signal.reason instanceof AcpCancelledError ? signal.reason : new AcpCancelledError("AGY CLI cancelled by caller") : error; this.failed(config, cause); call.finish(cause); throw cause; }
  }
  failed(config: AgentConfig, error: unknown): void {
    if (!authenticationFailure(error)) return;
    const message = "AGY sign-in is required. Run agy login in a terminal, then choose Refresh Now or call agy_usage with refresh:true. Automatic quota refresh is paused.";
    this.#blocked.set(executionKey(config, {}), message);
    this.onAuthenticationRequired?.(message);
  }
  async ensure(config: AgentConfig, source: string, signal?: AbortSignal, background = false, timeoutMs = 20000): Promise<boolean> {
    signal?.throwIfAborted();
    const key = executionKey(config, {});
    const blocked = this.#blocked.get(key);
    if (background && blocked) throw new AuthenticationRequiredError(blocked);
    // Custom launchers remain usable explicitly; their authentication commands are unknown.
    let supported = this.#supported.get(key);
    if (supported === undefined) {
      if (!isOfficialAgy(config)) supported = false;
      else {
        try { const help = await this.run(config, ["login", "--help"], source + "/auth-capability", signal, timeoutMs); supported = /--status\b/.test(help.stdout + "\n" + help.stderr); }
        catch (error) { if (!unsupportedAuthCheck.test(String(error))) throw error; supported = false; }
      }
      this.#supported.set(key, supported);
    }
    if (!supported) return unavailable(background);
    try { await this.run(config, ["login", "--status"], source + "/auth-status", signal, timeoutMs); }
    catch (error) {
      if (authenticationFailure(error)) throw new AuthenticationRequiredError(this.#blocked.get(key));
      if (unsupportedAuthCheck.test(String(error))) { this.#supported.set(key, false); return unavailable(background); }
      throw error;
    }
    this.#blocked.delete(key);
    return true;
  }
}
