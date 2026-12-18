import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { redactText } from "./redact.ts";

export const AUTHORIZATION_ENTRY = "agy-acp/authorization";
export interface AuthorizationSnapshot { text: string; revision: number; messageCount: number; }
interface DirectInput { source: "interactive" | "rpc" | "command" | "panel"; text: string; }

/** Only input events with direct-user provenance enter this history. */
export class HumanAuthorization {
  #messages: DirectInput[] = [];
  #revision = 0;
  capture(text: string, source: string): DirectInput | undefined {
    if (!["interactive", "rpc", "command", "panel"].includes(source) || !text.trim()) return undefined;
    const message: DirectInput = { source: source as DirectInput["source"], text: redactText(text) };
    this.#messages.push(message); this.#revision++;
    return message;
  }
  clear(): void { this.#messages = []; this.#revision++; }
  restore(branch: readonly SessionEntry[]): void {
    this.clear();
    for (const entry of branch) {
      if (entry.type !== "custom" || entry.customType !== AUTHORIZATION_ENTRY) continue;
      const data = entry.data as { event?: string; source?: string; text?: string } | undefined;
      if (data?.event === "reset") this.clear();
      else if (data?.event === "input" && typeof data.text === "string" && data.source) this.capture(data.text, data.source);
    }
  }
  // Command/panel task bodies are operation context, never permission-selection evidence.
  directTexts(): readonly string[] { return this.#messages.filter(message => message.source === "interactive" || message.source === "rpc").map(message => message.text); }
  directRevision(matches: (text: string) => boolean): number {
    let index = -1;
    for (let position = this.#messages.length - 1; position >= 0; position--) {
      const message = this.#messages[position]!;
      if ((message.source === "interactive" || message.source === "rpc") && matches(message.text)) { index = position; break; }
    }
    return index < 0 ? 0 : this.#revision - this.#messages.length + index + 1;
  }
  snapshot(): AuthorizationSnapshot {
    return { revision: this.#revision, messageCount: this.#messages.length,
      text: this.#messages.map((message, index) => `User message ${index + 1}:\n${message.text}`).join("\n\n") };
  }
}
