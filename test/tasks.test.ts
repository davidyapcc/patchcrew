import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gradePatch, isGradedPath, loadTask, loadTasks } from "../src/tasks/tasks.ts";
import { makeRepo } from "./helpers.ts";

const tasks = await loadTasks();

describe("benchmark tasks are valid", () => {
  it("has at least nineteen tasks with unique ids", () => {
    expect(tasks.length).toBeGreaterThanOrEqual(19);
    expect(new Set(tasks.map((t) => t.id)).size).toBe(tasks.length);
  });

  it.each(tasks.map((t) => [t.id, t] as const))(
    "%s: hidden tests fail on the buggy repo and pass with the reference fix",
    async (_id, task) => {
      const before = await gradePatch(task, {});
      expect(before.solved).toBe(false);
      expect(before.tests.failed).toBeGreaterThan(0);
      const after = await gradePatch(task, task.solution);
      expect(after.tests.output.slice(-2000)).not.toContain("not ok");
      expect(after.solved).toBe(true);
    },
  );

  it.each(tasks.map((t) => [t.id, t] as const))(
    "%s: the fix touches exactly the files task.json lists",
    (_id, task) => {
      expect(Object.keys(task.solution).sort()).toEqual([...task.touches].sort());
      expect(task.touches.every(isGradedPath)).toBe(true);
    },
  );
});

describe("gradePatch", () => {
  it("ignores edits to tests, so an agent cannot pass by changing them", async () => {
    const task = tasks[0];
    if (!task) throw new Error("no tasks");
    const cheat = { "test/slugify.test.ts": "// deleted\n", "package.json": "{}" };
    const result = await gradePatch(task, cheat);
    expect(result.solved).toBe(false);
    expect(result.ignoredPaths).toEqual(["test/slugify.test.ts", "package.json"]);
  });

  it("rejects patch paths that escape the repo", async () => {
    const task = tasks[0];
    if (!task) throw new Error("no tasks");
    await expect(gradePatch(task, { "../../evil.ts": "" })).rejects.toThrow("inside the repo");
  });

  it("creates folders for new source files", async () => {
    const task = tasks.find((t) => t.id === "001-slugify");
    if (!task) throw new Error("missing task");
    const result = await gradePatch(task, {
      ...task.solution,
      "src/util/extra.ts": "export {};\n",
    });
    expect(result.solved).toBe(true);
  });
});

describe("loadTask", () => {
  it("rejects a task.json whose id does not match its folder", async () => {
    const root = await makeRepo({});
    const dir = path.join(root, "001-right");
    await mkdir(path.join(dir, "solution", "src"), { recursive: true });
    await writeFile(
      path.join(dir, "task.json"),
      JSON.stringify({ id: "002-wrong", title: "t", issue: "i", touches: ["src/a.ts"] }),
    );
    await expect(loadTask(dir)).rejects.toThrow("does not match");
  });
});
