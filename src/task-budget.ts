/** Execution budget from dequeue; only manual human approval pauses it. 0 creates no timer. */
export class TaskBudget {
  readonly #started = performance.now();
  #finished?: number;
  #manualSince?: number;
  #manualMs = 0;
  #timer?: ReturnType<typeof setTimeout>;
  deadlineAt?: number;
  constructor(readonly timeoutMs: number, readonly expire: () => void) { this.#arm(); }
  get humanWaitMs(): number { return this.#manualMs + (this.#manualSince === undefined ? 0 : (this.#finished ?? performance.now()) - this.#manualSince); }
  get executionMs(): number { return (this.#finished ?? performance.now()) - this.#started - this.humanWaitMs; }
  get paused(): boolean { return this.#manualSince !== undefined; }
  pause(): void {
    if (this.paused || this.#finished !== undefined) return;
    this.#manualSince = performance.now(); clearTimeout(this.#timer); this.deadlineAt = undefined;
  }
  resume(): void {
    if (!this.paused || this.#finished !== undefined) return;
    this.#manualMs += performance.now() - this.#manualSince!; this.#manualSince = undefined; this.#arm();
  }
  #arm(): void {
    if (!this.timeoutMs) return;
    const remaining = this.timeoutMs - this.executionMs;
    this.deadlineAt = Date.now() + remaining;
    this.#timer = setTimeout(this.expire, Math.max(0, remaining));
  }
  dispose(): void { this.#finished ??= performance.now(); clearTimeout(this.#timer); }
}
