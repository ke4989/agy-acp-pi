import spawn from "cross-spawn";
import type { AgentConfig } from "./config.ts";
export interface CliResult { stdout: string; stderr: string; }
export function runCli(config: AgentConfig, args: string[], signal?: AbortSignal, timeoutMs = 20000, onSpawn?: (pid: number | undefined) => void): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.command, args, { env: { ...process.env, ...config.env }, windowsHide: true, shell: false, timeout: timeoutMs, signal, stdio: ["pipe", "pipe", "pipe"] });
    onSpawn?.(child.pid);
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let size = 0;
    let overflow = false;
    const collect = (target: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1024 * 1024) { overflow = true; child.kill(); } else target.push(chunk);
    };
    child.stdout!.on("data", collect(stdout)); child.stderr!.on("data", collect(stderr));
    child.once("error", reject);
    child.once("close", (code, exitSignal) => {
      const output = { stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") };
      if (overflow || code !== 0) reject(new Error(`AGY CLI ${overflow ? "exceeded 1 MiB output limit" : signal?.aborted ? "cancelled" : `exited with ${code ?? exitSignal}`}\n${output.stderr.slice(-2000)}${output.stdout.slice(-2000)}`));
      else resolve(output);
    });
    child.stdin!.end();
  });
}
