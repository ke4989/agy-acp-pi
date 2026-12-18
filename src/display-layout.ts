import { CustomEditor, type ExtensionContext, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type TUI } from "@earendil-works/pi-tui";
import { DEFAULT_STATUS_PLACEMENT, DEFAULT_TASK_PLACEMENT, type UiPreferences } from "./settings.ts";
type EditorFactory = NonNullable<ReturnType<ExtensionUIContext["getEditorComponent"]>>;

/** Native editor composition gives a stable slot after all ordinary above-editor widgets. */
export class DisplayLayout {
  #ui?: ExtensionUIContext;
  #tui?: TUI;
  #factory?: EditorFactory;
  #previous?: EditorFactory;
  #restoreEditor?: () => void;
  #widgets = new Map<string, { placement: "aboveEditor" | "belowEditor"; tui?: TUI }>();
  #status = () => "";
  #tasks: (width: number, maxRows: number) => string[] = () => [];
  #aboveStatus = false;
  #aboveTasks = false;
  #footer?: string;
  #footerSet = false;
  #rows(width: number, height: number): string[] {
    return [...(this.#aboveStatus ? [truncateToWidth(this.#status(), width)] : []), ...(this.#aboveTasks ? this.#tasks(width, Math.max(1, height - 8 - Number(this.#aboveStatus))) : [])];
  }
  paint(ctx: ExtensionContext, preferences: UiPreferences, hasTasks: boolean, status: () => string, tasks: (width: number, maxRows: number) => string[]): void {
    if (!ctx.hasUI) return;
    if (this.#ui && this.#ui !== ctx.ui) this.dispose();
    this.#ui = ctx.ui; this.#status = status; this.#tasks = tasks;
    const taskPlacement = preferences.taskPlacement ?? DEFAULT_TASK_PLACEMENT;
    this.#aboveStatus = (preferences.statusPlacement ?? DEFAULT_STATUS_PLACEMENT) === "aboveEditor";
    this.#aboveTasks = preferences.widget !== false && hasTasks && taskPlacement === "aboveEditor";
    const footer = this.#aboveStatus ? undefined : truncateToWidth(status(), Math.max(1, process.stdout.columns ?? 120));
    if (!this.#footerSet || footer !== this.#footer) { ctx.ui.setStatus("agy-acp/status", footer); this.#footer = footer; this.#footerSet = true; }
    if (ctx.mode === "tui") {
      this.#widget(ctx.ui, "agy-acp/status-above");
      if (this.#aboveStatus || preferences.widget !== false && taskPlacement === "aboveEditor") this.#mountEditor(ctx.ui);
      else this.#unmountEditor();
      this.#widget(ctx.ui, "agy-acp/task", preferences.widget !== false && hasTasks && !this.#aboveTasks ? "belowEditor" : undefined);
    } else {
      this.#widget(ctx.ui, "agy-acp/status-above", this.#aboveStatus ? "aboveEditor" : undefined);
      this.#widget(ctx.ui, "agy-acp/task", preferences.widget !== false && hasTasks ? taskPlacement : undefined);
    }
    this.#tui?.requestRender();
    for (const widget of this.#widgets.values()) widget.tui?.requestRender();
  }
  #mountEditor(ui: ExtensionUIContext): void {
    if (this.#factory) return;
    this.#previous = ui.getEditorComponent();
    this.#factory = (tui, theme, keybindings) => {
      this.#restoreEditor?.(); this.#tui = tui;
      const editor = this.#previous?.(tui, theme, keybindings) ?? new CustomEditor(tui, theme, keybindings, { embedWorkingStatus: true });
      const render = editor.render, mouse = editor.handleMouse;
      let prefixHeight = 0;
      editor.render = width => { const prefix = this.#rows(width, tui.terminal.rows); prefixHeight = prefix.length; return [...prefix, ...render.call(editor, width)]; };
      if (mouse) editor.handleMouse = event => event.y < prefixHeight ? undefined : mouse.call(editor, { ...event, y: event.y - prefixHeight, height: Math.max(0, event.height - prefixHeight) });
      this.#restoreEditor = () => { editor.render = render; if (mouse) editor.handleMouse = mouse; };
      return editor;
    };
    ui.setEditorComponent(this.#factory);
  }
  #unmountEditor(): void {
    this.#aboveStatus = false; this.#aboveTasks = false;
    // A later editor extension may have composed ours. Keep its factory intact;
    // our prefix becomes empty and can be enabled again without stacking wrappers.
    const ui = this.#ui;
    if (ui && this.#factory && ui.getEditorComponent() === this.#factory) {
      this.#restoreEditor?.(); this.#restoreEditor = undefined;
      ui.setEditorComponent(this.#previous); this.#factory = undefined; this.#previous = undefined; this.#tui = undefined;
    }
  }
  #widget(ui: ExtensionUIContext, key: string, placement?: "aboveEditor" | "belowEditor"): void {
    const mounted = this.#widgets.get(key);
    if (mounted?.placement === placement) return;
    if (!placement) { if (mounted) { ui.setWidget(key, undefined); this.#widgets.delete(key); } return; }
    const state: { placement: "aboveEditor" | "belowEditor"; tui?: TUI } = { placement };
    this.#widgets.set(key, state);
    ui.setWidget(key, (tui) => {
      state.tui = tui;
      return { render: width => key === "agy-acp/status-above" ? [truncateToWidth(this.#status(), width)] : this.#tasks(width, Math.max(1, tui.terminal.rows - 8)), invalidate() {} };
    }, { placement });
  }
  dispose(): void {
    this.#unmountEditor();
    if (this.#ui) { for (const key of this.#widgets.keys()) this.#ui.setWidget(key, undefined); this.#ui.setStatus("agy-acp/status", undefined); }
    this.#widgets.clear(); this.#ui = undefined; this.#factory = undefined; this.#previous = undefined; this.#tui = undefined; this.#footerSet = false;
  }
}
