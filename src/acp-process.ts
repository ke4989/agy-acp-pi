import { execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import spawn from "cross-spawn";
import { agentEnvironment, type AgentConfig } from "./config.ts";

const MAX_STDERR_CHARS = 8_000;
const EOF_GRACE_MS = 300;
const TERM_GRACE_MS = 500;
const KILL_GRACE_MS = 500;

export interface ProcessExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export interface AcpProcessOptions {
  readonly config: AgentConfig;
  readonly cwd: string;
  readonly onSpawn?: (child: ChildProcessWithoutNullStreams) => void;
}

export class AcpProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly exit: Promise<ProcessExit>;
  #stderr = "";
  #terminatePromise: Promise<ProcessExit> | undefined;

  private constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.#stderr = (this.#stderr + chunk).slice(-MAX_STDERR_CHARS);
    });
    child.stdin.on("error", () => {});
    child.stdout.on("error", () => {});
    this.exit = new Promise(resolve => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
  }

  static async start(options: AcpProcessOptions): Promise<AcpProcess> {
    const child = spawn(options.config.command, [...options.config.args], {
      cwd: options.cwd,
      env: agentEnvironment(options.config),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    }) as ChildProcessWithoutNullStreams;
    const acpProcess = new AcpProcess(child);
    options.onSpawn?.(child);
    await new Promise<void>((resolve, reject) => {
      const onSpawn = () => {
        child.removeListener("error", onError);
        resolve();
      };
      const onError = (error: Error) => {
        child.removeListener("spawn", onSpawn);
        reject(error);
      };
      child.once("spawn", onSpawn);
      child.once("error", onError);
    });
    return acpProcess;
  }

  get stderr(): string {
    return this.#stderr;
  }

  get exited(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null;
  }

  terminate(): Promise<ProcessExit> {
    if (this.#terminatePromise) return this.#terminatePromise;
    this.#terminatePromise = this.#terminate();
    return this.#terminatePromise;
  }

  async #terminate(): Promise<ProcessExit> {
    if (this.exited) return this.exit;
    this.child.stdin.end();
    const eofExit = await this.#wait(EOF_GRACE_MS);
    if (eofExit) return eofExit;

    if (process.platform === "win32" && this.child.pid) {
      await new Promise<void>(resolve => {
        execFile("taskkill.exe", ["/PID", String(this.child.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, error => {
          if (error && !this.exited) {
            this.#stderr = (this.#stderr + "\nACP process-tree cleanup failed: " + error.message).slice(-MAX_STDERR_CHARS);
            this.child.kill("SIGKILL");
          }
          resolve();
        });
      });
      return (await this.#wait(KILL_GRACE_MS)) ?? this.exit;
    }

    this.child.kill("SIGTERM");
    const termExit = await this.#wait(TERM_GRACE_MS);
    if (termExit) return termExit;

    this.child.kill("SIGKILL");
    return (await this.#wait(KILL_GRACE_MS)) ?? this.exit;
  }

  async #wait(ms: number): Promise<ProcessExit | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { return await Promise.race([this.exit, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms); })]); }
    finally { clearTimeout(timer); }
  }
}
