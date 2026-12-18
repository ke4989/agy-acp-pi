import type { Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, wrapTextWithAnsi, type KeybindingsManager } from "@earendil-works/pi-tui";
import { normalizedText } from "./tool-renderer.ts";
export interface MenuItem { id: string; label: string; description?: string; disabled?: boolean; current?: boolean; }
export class PanelMenu {
  query = "";
  selected = 0;
  bodyOffset = 0;
  #bodyLimit = 0;
  #bodyHeight = 1;
  constructor(readonly title: string, readonly summary: () => string[], readonly items: () => MenuItem[], readonly theme: Theme, readonly keys: Pick<KeybindingsManager, "matches">, readonly rows: () => number, readonly changed: () => void, readonly done: (id: string | undefined) => void, selectedId?: string, readonly body?: (width: number) => string[]) { this.selected = Math.max(0, items().findIndex(item => item.id === selectedId)); }
  filtered(): MenuItem[] { const query = this.query.toLowerCase(); return this.items().filter(item => item.label.toLowerCase().includes(query)); }
  handleInput(data: string): void {
    const items = this.filtered();
    if (matchesKey(data, "escape")) { this.done(undefined); return; }
    if (this.keys.matches(data, "tui.select.up")) this.selected = (this.selected - 1 + items.length) % Math.max(1, items.length);
    else if (this.keys.matches(data, "tui.select.down")) this.selected = (this.selected + 1) % Math.max(1, items.length);
    else if (matchesKey(data, "pageUp")) { if (this.body) this.bodyOffset = Math.max(0, this.bodyOffset - this.#bodyHeight); else this.selected = Math.max(0, this.selected - 5); }
    else if (matchesKey(data, "pageDown")) { if (this.body) this.bodyOffset = Math.min(this.#bodyLimit, this.bodyOffset + this.#bodyHeight); else this.selected = Math.min(Math.max(0, items.length - 1), this.selected + 5); }
    else if (this.keys.matches(data, "tui.select.confirm")) { const item = items[this.selected]; if (item && !item.disabled) this.done(item.id); return; }
    else if (matchesKey(data, "backspace")) { this.query = this.query.slice(0, -1); this.selected = 0; }
    else if (data.length === 1 && data.charCodeAt(0) >= 32) { this.query += data; this.selected = 0; }
    else return;
    this.changed();
  }
  render(width: number): string[] {
    if (width < 4 || this.rows() < 5) return [truncateToWidth(this.title, width)];
    const height = Math.min(this.rows(), Math.max(5, Math.floor(this.rows() * 0.85)));
    const inner = width - 2; const items = this.filtered(); this.selected = Math.min(this.selected, Math.max(0, items.length - 1));
    const summary = this.summary().slice(0, Math.max(0, Math.min(6, height - 8)));
    const body = this.body?.(Math.max(1, inner - 1)) ?? [];
    const help = wrapTextWithAnsi(items[this.selected]?.description ?? "", Math.max(1, inner - 1)).slice(0, Math.max(1, height - summary.length - 4));
    const room = Math.max(1, height - summary.length - help.length - 3);
    const contentStatus = body.length > 0 && room >= 3;
    const actionRows = body.length ? Math.min(3, Math.max(1, items.length), Math.max(1, room - Number(contentStatus) - 1)) : room;
    this.#bodyHeight = Math.min(body.length, Math.max(0, room - actionRows - Number(contentStatus)));
    this.#bodyLimit = Math.max(0, body.length - this.#bodyHeight);
    this.bodyOffset = Math.min(this.bodyOffset, this.#bodyLimit);
    const visible = Math.max(1, room - this.#bodyHeight - Number(contentStatus));
    const offset = Math.max(0, this.selected - visible + 1);
    const line = (text: string) => this.theme.fg("border", "│") + truncateToWidth(" " + text, inner, "…", true) + this.theme.fg("border", "│");
    const header = truncateToWidth(" " + this.title + " ", inner);
    const output = [this.theme.fg("border", "╭") + truncateToWidth(header + "─".repeat(inner), inner, "") + this.theme.fg("border", "╮"), ...summary.map(text => line(normalizedText(text).replace(/\n/g, " "))), ...body.slice(this.bodyOffset, this.bodyOffset + this.#bodyHeight).map(text => line(text))];
    if (contentStatus) output.push(line(this.theme.fg("dim", `Content ${this.bodyOffset + 1}-${this.bodyOffset + this.#bodyHeight}/${body.length} · PgUp/Dn`)));
    for (let index = offset; index < Math.min(items.length, offset + visible); index++) { const item = items[index]!; output.push(line(this.theme.fg(item.disabled ? "dim" : index === this.selected ? "accent" : "text", (index === this.selected ? "› " : "  ") + (item.current ? "✓ " : "") + item.label))); }
    if (!items.length) output.push(line("No matching actions"));
    output.push(...help.map(text => line(this.theme.fg("muted", text))), line(this.theme.fg("dim", (this.query ? "Filter: " + this.query + " · " : "") + (items.length ? `${this.selected + 1}/${items.length} · ` : "") + (this.body ? "actions · " : "") + "↑↓ Move · Enter Select · Esc Back · Type to filter")), this.theme.fg("border", "╰" + "─".repeat(inner) + "╯"));
    return output.slice(0, height);
  }
  invalidate(): void {}
}
