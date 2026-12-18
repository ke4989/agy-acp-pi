import spawn from "cross-spawn";
import { execFile } from "node:child_process";
import { agentEnvironment, type AgentConfig } from "./config.ts";
import { AcpAdapterError, AcpCancelledError, failureKind } from "./errors.ts";
export interface CliResult { stdout: string; stderr: string; }
export function runCli(config: AgentConfig, args: string[], signal?: AbortSignal, timeoutMs = 20000, onSpawn?: (pid: number | undefined) => void): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.command, args, { env: agentEnvironment(config), windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
    let timedOut = false, overflow = false, size = 0;
    let spawnError: Error | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let treeStop: Promise<void> | undefined;
    const stop = () => {
      if (process.platform === "win32" && child.pid) {
        // Keep the shim alive until taskkill has identified and stopped its children.
        treeStop ??= new Promise(resolve => {
          execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, error => {
            if (error && child.exitCode === null && child.signalCode === null) { spawnError = error; child.kill("SIGKILL"); }
            resolve();
          });
        });
      } else { child.kill("SIGTERM"); killTimer ??= setTimeout(() => child.kill("SIGKILL"), 500); }
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    const collect = (target: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1024 * 1024) { overflow = true; stop(); } else target.push(chunk);
    };
    child.stdout!.on("data", collect(stdout)); child.stderr!.on("data", collect(stderr));
    child.once("error", error => { spawnError = error; });
    child.once("close", async (code, exitSignal) => {
      clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener("abort", stop);
      await treeStop;
      if (signal?.aborted) { reject(new AcpCancelledError("AGY CLI cancelled by caller" + (spawnError ? "; process stop diagnostic: " + spawnError.message : ""))); return; }
      const output = { stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") };
      if (timedOut || overflow || spawnError || code !== 0) {
        const reason = timedOut ? `The AGY CLI command did not finish within ${timeoutMs} ms` : overflow ? "AGY CLI exceeded 1 MiB output limit" : `AGY CLI failed (${spawnError?.message ?? code ?? exitSignal})`;
        reject(new AcpAdapterError([reason, output.stderr.slice(-2000), output.stdout.slice(-2000)].filter(Boolean).join("\n"), undefined, { cause: spawnError, kind: timedOut ? "cli_timeout" : failureKind(spawnError, "cli_error") }));
      } else resolve(output);
    });
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    onSpawn?.(child.pid);
    child.stdin!.end();
  });
}
