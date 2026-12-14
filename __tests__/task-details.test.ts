import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { taskLines, visibleTasks, type TaskDetail } from "../src/task-details.ts";
const theme = { fg: (_: string, text: string) => text } as Theme;
const job = (id: number, state: TaskDetail["state"], extra: Partial<TaskDetail> = {}): TaskDetail => ({ id, state, task: "检查中文摘要 ".repeat(30) + "\nsecond line", queuedAt: id, configuration: { options: [], modelId: "neon", effortId: "high", appliedModel: "Gemini 4 Neon", appliedEffort: "High" }, ...extra });
describe("one-row task details", () => {
  it("orders running, FIFO queued and newest finished tasks", () => {
    const tasks = [job(1, "Completed", { finishedAt: 10 }), job(2, "Queued"), job(3, "Running"), job(4, "Failed", { finishedAt: 20 }), job(5, "Queued")];
    expect(visibleTasks(tasks, {}).map(task => task.id)).toEqual([3, 2, 5, 4, 1]);
    expect(taskLines(tasks, {}, 120, theme)).toHaveLength(3);
  });
  it("hides idle details by default and can retain the latest task", () => {
    const tasks = [job(1, "Completed", { durationMs: 5000 })];
    expect(taskLines(tasks, {}, 120, theme)).toEqual([]);
    const text = taskLines(tasks, { taskKeepRecent: true }, 120, theme)[0]!;
    expect(text).toContain("Completed"); expect(text).toContain("Gemini 4 Neon/High"); expect(text).toContain("5s");
  });
  it.each([20, 40, 80, 120])("keeps each task on one row at %i columns", width => {
    const lines = taskLines([job(1, "Running", { startedAt: Date.now() - 3000 }), job(2, "Queued")], {}, width, theme);
    expect(lines).toHaveLength(2); expect(lines.every(line => !line.includes("\n") && visibleWidth(line) <= width)).toBe(true);
    expect(lines[0]).toContain("3s"); expect(lines[0]).toContain("…");
  });
  it("shows the approval wait instead of a misleading elapsed-only label", () => {
    expect(taskLines([job(1, "Waiting for permission")], {}, 80, theme)[0]).toContain("approval");
  });
  it("marks queued model choices as requested until ACP confirms them", () => {
    expect(taskLines([job(1, "Queued", { configuration: undefined, requestedModel: "neon", requestedEffort: "low" })], {}, 120, theme)[0]).toContain("requested neon/low");
  });
  it("honors configured row limits and a smaller terminal row allowance", () => {
    const tasks = Array.from({ length: 8 }, (_, index) => job(index, "Queued"));
    expect(taskLines(tasks, { taskMaxRows: 5 }, 120, theme)).toHaveLength(5);
    expect(taskLines(tasks, { taskMaxRows: 5 }, 120, theme, 2)).toHaveLength(2);
  });
});
