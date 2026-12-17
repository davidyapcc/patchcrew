// Benchmark tasks: a small repo with a seeded bug, a bug report, hidden tests the agents never see,
// and a reference fix. Grading applies an agent's patch to the source only, restores the original
// visible tests, adds the hidden tests and runs everything in the sandbox.
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as z from "zod";
import { type RunTestsOptions, runTests, type TestRunResult } from "../sandbox/runner.ts";
import { listRepoFiles, type Patch, safeRelativePath } from "../sandbox/workspace.ts";

export const DEFAULT_TASKS_DIR = fileURLToPath(new URL("../../tasks", import.meta.url));

const taskFileSchema = z.strictObject({
  id: z.string().regex(/^\d{3}-[a-z0-9-]+$/),
  title: z.string().min(1),
  issue: z.string().min(1),
  /** Source files the reference fix touches; used to check that the planner splits work sensibly. */
  touches: z.array(z.string().min(1)).min(1),
});

export interface Task {
  readonly id: string;
  readonly title: string;
  /** The bug report agents receive. */
  readonly issue: string;
  readonly touches: readonly string[];
  /** The buggy repo agents start from. */
  readonly repoDir: string;
  /** Hidden test files, copied into `test/` at grading time. */
  readonly hiddenDir: string;
  /** The reference fix as a patch. */
  readonly solution: Patch;
}

export interface GradeResult {
  readonly solved: boolean;
  readonly tests: TestRunResult;
  /** Patch paths that grading ignored because they are not source files. */
  readonly ignoredPaths: readonly string[];
}

export async function loadTasks(tasksDir: string = DEFAULT_TASKS_DIR): Promise<Task[]> {
  const entries = await readdir(tasksDir, { withFileTypes: true });
  const ids = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  return Promise.all(ids.map((id) => loadTask(path.join(tasksDir, id))));
}

export async function loadTask(taskDir: string): Promise<Task> {
  const meta = taskFileSchema.parse(
    JSON.parse(await readFile(path.join(taskDir, "task.json"), "utf8")),
  );
  if (meta.id !== path.basename(taskDir)) {
    throw new Error(`task.json id ${meta.id} does not match its folder ${path.basename(taskDir)}`);
  }
  const solutionDir = path.join(taskDir, "solution");
  const solution: Record<string, string> = {};
  for (const file of await listRepoFiles(solutionDir)) {
    solution[file] = await readFile(path.join(solutionDir, file), "utf8");
  }
  return {
    ...meta,
    repoDir: path.join(taskDir, "repo"),
    hiddenDir: path.join(taskDir, "hidden"),
    solution,
  };
}

/** Only source files count towards a fix; edits to tests or config are dropped at grading. */
export function isGradedPath(file: string): boolean {
  return file.startsWith("src/") && file.endsWith(".ts");
}

/** Applies `patch` to a fresh copy of the task repo, adds the hidden tests and runs all tests. */
export async function gradePatch(
  task: Task,
  patch: Patch,
  options: RunTestsOptions = {},
): Promise<GradeResult> {
  const dir = await mkdtemp(path.join(tmpdir(), "patchcrew-grade-"));
  const ignoredPaths: string[] = [];
  try {
    await cp(task.repoDir, dir, { recursive: true });
    for (const [file, content] of Object.entries(patch)) {
      const safe = safeRelativePath(file);
      if (!isGradedPath(safe)) {
        ignoredPaths.push(safe);
        continue;
      }
      const target = path.join(dir, safe);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }
    await cp(task.hiddenDir, path.join(dir, "test"), { recursive: true });
    const tests = await runTests(dir, options);
    return { solved: tests.status === "passed", tests, ignoredPaths };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
