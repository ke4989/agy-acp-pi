import { describe, expect, it, vi } from "vitest";
import type { ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, visibleWidth, type EditorComponent, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { DisplayLayout } from "../src/display-layout.ts";
import type { UiPreferences } from "../src/settings.ts";
type Factory = NonNullable<ReturnType<ExtensionUIContext["getEditorComponent"]>>;
class BaseEditor implements EditorComponent {
  #text = "existing input"; focused = true; lastMouseY?: number;
  onSubmit?: (text: string) => void;
  render(_width: number) { return ["── editor border ──", CURSOR_MARKER + this.#text, "── bottom ──"]; }
  getText() { return this.#text; } setText(value: string) { this.#text = value; }
  handleInput(value: string) { this.#text += value; } invalidate() {}
  handleMouse(event: TuiMouseEvent) { this.lastMouseY = event.y; return { handled: true }; }
}
function harness(withPriorEditor = true) {
  const tui = { terminal: { rows: 24 }, requestRender: vi.fn() };
  const theme = { borderColor: (text: string) => text, fg: (_color: string, text: string) => text };
  const base = new BaseEditor(); const previous: Factory = () => base;
  let current: Factory | undefined = withPriorEditor ? previous : undefined;
  let editor: EditorComponent = base;
  const widgets = new Map<string, { render(width: number): string[] }>();
  const setEditorComponent = vi.fn((factory: Factory | undefined) => { const text = editor.getText(); current = factory; editor = factory ? factory(tui as any, theme as any, { matches: () => false } as any) : base; editor.setText(text); });
  const setWidget = vi.fn((key: string, factory: any) => { widgets.delete(key); if (factory) widgets.set(key, factory(tui, theme)); });
  const ui = { theme, getEditorComponent: () => current, setEditorComponent, setWidget, setStatus: vi.fn() } as unknown as ExtensionUIContext;
  const ctx = { hasUI: true, mode: "tui", ui } as ExtensionContext;
  const layout = new DisplayLayout();
  const paint = (settings: UiPreferences = {}, tasks = true) => layout.paint(ctx, settings, tasks, () => "AGY status", (_width, limit) => ["AGY task 1", "AGY task 2"].slice(0, limit));
  return { layout, tui, base, previous, ctx, ui, widgets, paint, setWidget, setEditorComponent, editor: () => editor };
}
describe("stable native editor-adjacent layout", () => {
  it.each([false, true])("puts AGY status then tasks below subagents even when subagents registers later=%s", later => {
    const h = harness(); if (!later) h.widgets.set("subagents", { render: () => ["subagent status", "subagent tasks"] });
    h.paint({ statusPlacement: "aboveEditor", taskPlacement: "aboveEditor" });
    if (later) h.widgets.set("subagents", { render: () => ["subagent status", "subagent tasks"] });
    const screen = [...[...h.widgets.values()].flatMap(widget => widget.render(80)), ...h.editor().render(80)];
    expect(screen.slice(0, 6)).toEqual(["subagent status", "subagent tasks", "AGY status", "AGY task 1", "AGY task 2", "── editor border ──"]);
    expect(h.ui.setStatus).toHaveBeenLastCalledWith("agy-acp/status", undefined); h.layout.dispose();
  });
  it.each([{ statusPlacement: "aboveEditor", taskPlacement: "belowEditor" }, { statusPlacement: "footer", taskPlacement: "aboveEditor" }] as const)("keeps a single above-editor surface below ordinary widgets: %j", settings => {
    const h = harness(); h.paint(settings); const lines = h.editor().render(80);
    if (settings.statusPlacement === "aboveEditor") { expect(lines[0]).toBe("AGY status"); expect(h.widgets.has("agy-acp/task")).toBe(true); }
    else { expect(lines[0]).toBe("AGY task 1"); expect(h.ui.setStatus).toHaveBeenLastCalledWith("agy-acp/status", "AGY status"); } h.layout.dispose();
  });
  it("updates the mounted editor and below widget without repeated registration", () => {
    const h = harness(); for (let i = 0; i < 10; i++) h.paint({ statusPlacement: "aboveEditor" });
    expect(h.setEditorComponent).toHaveBeenCalledOnce(); expect(h.setWidget).toHaveBeenCalledOnce(); expect(h.tui.requestRender).toHaveBeenCalled(); h.layout.dispose();
  });
  it("preserves prior editor identity, private method receivers, text, focus, cursor marker and callbacks", () => {
    const h = harness(); const submit = vi.fn(); h.base.onSubmit = submit;
    h.paint({ statusPlacement: "aboveEditor", taskPlacement: "aboveEditor" }); expect(h.editor()).toBe(h.base);
    h.editor().handleInput(" edited"); expect(h.editor().getText()).toBe("existing input edited"); expect(h.base.focused).toBe(true);
    expect(h.editor().render(80)[4]).toBe(CURSOR_MARKER + "existing input edited"); h.editor().onSubmit?.("submitted"); expect(submit).toHaveBeenCalledWith("submitted");
    h.paint({ statusPlacement: "footer", taskPlacement: "belowEditor" }); expect(h.ui.getEditorComponent()).toBe(h.previous); expect(h.editor().render(80)[0]).toBe("── editor border ──"); h.layout.dispose();
  });
  it("translates mouse rows and does not pass AGY row clicks into editor hit testing", () => {
    const h = harness(); h.paint({ statusPlacement: "aboveEditor", taskPlacement: "aboveEditor" }); h.editor().render(80);
    const event: TuiMouseEvent = { type: "click", button: "left", x: 0, y: 4, width: 80, height: 6, screenX: 0, screenY: 4, shift: false, alt: false, ctrl: false };
    h.editor().handleMouse?.(event); expect(h.base.lastMouseY).toBe(1); h.base.lastMouseY = undefined; h.editor().handleMouse?.({ ...event, y: 1 }); expect(h.base.lastMouseY).toBeUndefined(); h.layout.dispose();
  });
  it("restores and remounts without duplicate rows when changing positions repeatedly", () => {
    const h = harness(); for (let i = 0; i < 5; i++) { h.paint({ statusPlacement: "aboveEditor", taskPlacement: "aboveEditor" }); expect(h.editor().render(80).filter(line => line === "AGY status")).toHaveLength(1); h.paint({ statusPlacement: "footer", taskPlacement: "belowEditor" }); expect(h.editor().render(80).join()).not.toContain("AGY"); }
    h.layout.dispose(); expect(h.widgets.size).toBe(0); expect(h.ui.getEditorComponent()).toBe(h.previous);
  });
  it("preserves a later extension composing the AGY editor, including disable/re-enable and shutdown", () => {
    const h = harness(); h.paint({ statusPlacement: "aboveEditor", taskPlacement: "aboveEditor" }); const agy = h.ui.getEditorComponent()!; const later: Factory = (...args) => agy(...args); h.ui.setEditorComponent(later);
    h.paint({ statusPlacement: "footer", taskPlacement: "belowEditor" }); expect(h.ui.getEditorComponent()).toBe(later); expect(h.editor().render(80).join()).not.toContain("AGY");
    h.paint({ statusPlacement: "aboveEditor", taskPlacement: "aboveEditor" }); expect(h.editor().render(80).filter(line => line === "AGY status")).toHaveLength(1); h.layout.dispose(); expect(h.ui.getEditorComponent()).toBe(later); expect(h.editor().render(80).join()).not.toContain("AGY");
  });
  it("creates a native CustomEditor when no editor extension or subagents is installed", () => {
    const h = harness(false); h.paint({ statusPlacement: "aboveEditor" }, false); expect(h.editor()).toBeInstanceOf(CustomEditor); expect(h.editor().getText()).toBe("existing input"); h.layout.dispose(); expect(h.ui.getEditorComponent()).toBeUndefined();
  });
  it("keeps footer/belowEditor native and keeps RPC widget representation", () => {
    const h = harness(); h.paint({}); expect(h.setEditorComponent).not.toHaveBeenCalled(); expect(h.setWidget).toHaveBeenCalledWith("agy-acp/task", expect.any(Function), { placement: "belowEditor" });
    h.layout.dispose(); Object.assign(h.ctx, { mode: "rpc" }); h.paint({ statusPlacement: "aboveEditor", taskPlacement: "aboveEditor" }); expect(h.widgets.has("agy-acp/status-above")).toBe(true); expect(h.widgets.has("agy-acp/task")).toBe(true); expect(h.setEditorComponent).not.toHaveBeenCalled(); h.layout.dispose();
  });
  it("bounds status width and task height, hiding idle rows without remounting the editor", () => {
    const h = harness(); h.tui.terminal.rows = 10;
    h.paint({ statusPlacement: "aboveEditor", taskPlacement: "aboveEditor" }); const lines = h.editor().render(4); expect(visibleWidth(lines[0]!)).toBeLessThanOrEqual(4); expect(lines.indexOf("── editor border ──")).toBe(2);
    h.paint({ statusPlacement: "footer", taskPlacement: "aboveEditor" }, false); expect(h.editor().render(80)[0]).toBe("── editor border ──"); expect(h.setEditorComponent).toHaveBeenCalledOnce(); h.layout.dispose();
  });
});
