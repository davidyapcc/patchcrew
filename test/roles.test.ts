import { describe, expect, it } from "vitest";
import { DEFAULT_BUDGET } from "../src/agents/loop.ts";
import { ORACLE_CREW, promptOf, spread } from "../src/bench/crew-policies.ts";
import {
  checkPlan,
  executeStep,
  overlayFrom,
  patchFrom,
  type StepContext,
  StepError,
} from "../src/crew/roles.ts";
import type { Artifact, Role, RunRow, StepRow } from "../src/crew/store.ts";
import { createScriptedModel, type ScriptedPolicy } from "../src/models/scripted.ts";
import { ModelHttpError, type ModelRequest } from "../src/models/types.ts";
import { loadTasks, type Task } from "../src/tasks/tasks.ts";

const tasks = await loadTasks();
const ranges = tasks.find((t) => t.id === "002-booking-ranges") as Task;

const run: RunRow = {
  id: "r",
  taskId: ranges.id,
  model: "m",
  status: "running",
  budgetUsd: 1,
  costUsd: 0,
  maxRounds: 3,
  traceParent: null,
};

function context(
  role: Role,
  policy: ScriptedPolicy,
  input: Record<string, unknown> = {},
  artifacts: [string, unknown][] = [],
): StepContext {
  const step: StepRow = {
    id: "s",
    runId: "r",
    round: 1,
    role,
    subtask: 0,
    input,
    output: null,
    status: "running",
    attempt: 1,
    maxAttempts: 3,
    costUsd: 0,
  };
  const map = new Map<string, Artifact>(
    artifacts.map(([key, value]) => [key, { key, value, version: 1 }]),
  );
  return {
    task: ranges,
    run,
    step,
    artifacts: map,
    model: createScriptedModel(role, policy),
    budget: DEFAULT_BUDGET,
  };
}

const calls =
  (...steps: { name: string; input: unknown }[][]): ScriptedPolicy =>
  (_r, turn) => ({
    toolCalls: steps[Math.min(turn, steps.length - 1)] ?? [],
  });

describe("spread", () => {
  it("deals files round-robin into at most the given number of groups", () => {
    expect(spread(["a", "b", "c", "d"], 3)).toEqual([["a", "d"], ["b"], ["c"]]);
    expect(spread(["a"], 3)).toEqual([["a"]]);
  });
});

describe("checkPlan", () => {
  const files = ["src/merge.ts", "src/overlap.ts", "test/ranges.test.ts"];
  it("accepts disjoint src files", () => {
    expect(
      checkPlan(
        {
          subtasks: [
            { files: ["src/merge.ts"], instructions: "a" },
            { files: ["./src/overlap.ts"], instructions: "b" },
          ],
        },
        files,
      ),
    ).toEqual([]);
  });

  it("rejects shared, missing, non-src and escaping files", () => {
    const problems = checkPlan(
      {
        subtasks: [
          { files: ["src/merge.ts", "test/ranges.test.ts"], instructions: "a" },
          { files: ["src/merge.ts", "src/nope.ts", "../x.ts"], instructions: "b" },
        ],
      },
      files,
    );
    expect(problems).toEqual([
      "Subtasks may only own files under src/: test/ranges.test.ts",
      "src/merge.ts is in subtasks 1 and 2; each file needs one owner.",
      "No such file in the repo: src/nope.ts",
      "Path must stay inside the repo: ../x.ts",
    ]);
  });
});

describe("roles", () => {
  it("planner: a rejected plan goes back to the model, a valid one is written as the plan artifact", async () => {
    const result = await executeStep(
      context(
        "planner",
        calls(
          [
            {
              name: "submit_plan",
              input: { subtasks: [{ files: ["src/missing.ts"], instructions: "x" }] },
            },
          ],
          [
            {
              name: "submit_plan",
              input: { subtasks: [{ files: ["./src/merge.ts"], instructions: "x" }] },
            },
          ],
        ),
      ),
    );
    const plan = { subtasks: [{ files: ["src/merge.ts"], instructions: "x" }] };
    expect(result.output).toMatchObject({ plan, turns: 2 });
    expect(result.writes).toEqual([{ key: "plan", value: plan, expectedVersion: 0 }]);
  });

  it("planner and reviewer without a final decision fail the attempt", async () => {
    const idle: ScriptedPolicy = () => ({ text: "hmm" });
    await expect(executeStep(context("planner", idle))).rejects.toBeInstanceOf(StepError);
    await expect(executeStep(context("reviewer", idle))).rejects.toBeInstanceOf(StepError);
  });

  it("coder: may only write the files it owns, and writes them with the version it read", async () => {
    const result = await executeStep(
      context(
        "coder",
        calls(
          [
            { name: "write_file", input: { path: "src/merge.ts", content: "// changed\n" } },
            { name: "write_file", input: { path: "src/overlap.ts", content: "// not mine\n" } },
          ],
          [{ name: "finish", input: { summary: "done" } }],
        ),
        { files: ["src/merge.ts"], instructions: "x" },
        [["patch:src/merge.ts", { content: "// earlier round\n" }]],
      ),
    );
    expect(result.writes).toEqual([
      { key: "patch:src/merge.ts", value: { content: "// changed\n" }, expectedVersion: 1 },
    ]);
    expect(result.output).toMatchObject({ changed: ["src/merge.ts"], summary: "done" });
  });

  it("coder: sees earlier rounds' changes and the reviewer's feedback", async () => {
    let seen = "";
    let prompt = "";
    const policy: ScriptedPolicy = (request: ModelRequest, turn) => {
      prompt = promptOf(request);
      if (turn === 0)
        return { toolCalls: [{ name: "read_file", input: { path: "src/merge.ts" } }] };
      const last = request.messages.at(-1)?.content;
      seen = JSON.stringify(last);
      return { toolCalls: [{ name: "finish", input: { summary: "ok" } }] };
    };
    await executeStep(
      context(
        "coder",
        policy,
        { files: ["src/merge.ts"], instructions: "Sort first.", feedback: "Still unsorted." },
        [["patch:src/merge.ts", { content: "// round one\n" }]],
      ),
    );
    expect(seen).toContain("round one");
    expect(prompt).toContain("Files you own: src/merge.ts");
    expect(prompt).toContain("Still unsorted.");
  });

  it("tester: may only write test files; the orchestrator runs the suite itself", async () => {
    const regression = `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { overlaps } from "../src/overlap.ts";\ntest("touching", () => assert.equal(overlaps({ start: 1, end: 2 }, { start: 2, end: 3 }), false));\n`;
    const result = await executeStep(
      context(
        "tester",
        calls(
          [
            { name: "write_file", input: { path: "src/overlap.ts", content: "// sneaky\n" } },
            { name: "write_file", input: { path: "test/regression.test.ts", content: regression } },
          ],
          [{ name: "finish", input: { summary: "added" } }],
        ),
      ),
    );
    expect(result.writes.map((w) => w.key)).toEqual(["test:test/regression.test.ts"]);
    // The bug is still there, so the new regression test fails.
    expect(result.output.testRun).toMatchObject({ status: "failed", failed: 1 });
  });

  it("reviewer: sees the changed files and the test run, and records its decision", async () => {
    let prompt = "";
    const result = await executeStep(
      context(
        "reviewer",
        (request) => {
          prompt = promptOf(request);
          return ORACLE_CREW.reviewer(ranges)(request, 0);
        },
        { testRun: { status: "passed", passed: 7, failed: 0, output: "# pass 7" } },
        [["patch:src/merge.ts", { content: "export const x = 1;\n" }]],
      ),
    );
    expect(prompt).toContain("Files the coders changed: src/merge.ts");
    expect(prompt).toContain("export const x = 1;");
    expect(prompt).toContain("Test run: passed (7 passed, 0 failed)");
    expect(result.output).toMatchObject({ approve: true });
    expect(result.writes[0]).toMatchObject({ key: "review", value: { round: 1, approve: true } });
  });

  it("coder: asks for a file nobody owns, and the request is checked", async () => {
    let prompt = "";
    let results: unknown;
    const result = await executeStep(
      context(
        "coder",
        (request, turn) => {
          prompt = promptOf(request);
          const steps = [
            {
              toolCalls: [
                {
                  name: "request_files",
                  input: { files: ["src/overlap.ts", "src/nope.ts", "../x"], reason: "r" },
                },
              ],
            },
            {
              toolCalls: [
                { name: "request_files", input: { files: ["src/merge.ts"], reason: "needed" } },
              ],
            },
          ];
          results = request.messages.at(-1)?.content;
          return steps[Math.min(turn, 1)] as ReturnType<ScriptedPolicy>;
        },
        { files: ["src/overlap.ts"], instructions: "Fix overlap.", others: [] },
      ),
    );
    expect(prompt).toContain("Files other coders own: none");
    expect(JSON.stringify(results)).toContain("You already own src/overlap.ts");
    expect(JSON.stringify(results)).toContain("No such file under src/: src/nope.ts");
    expect(result.output).toMatchObject({
      changed: [],
      request: { files: ["src/merge.ts"], reason: "needed" },
    });
  });

  it("planner: re-plans with the coders' requests and the current plan in view", async () => {
    let prompt = "";
    await executeStep(
      context(
        "planner",
        (request, turn) => {
          prompt = promptOf(request);
          return ORACLE_CREW.planner(ranges)(request, turn);
        },
        { requests: [{ subtask: 0, files: ["src/merge.ts"], reason: "needed" }] },
        [
          ["plan", { subtasks: [{ files: ["src/overlap.ts"], instructions: "x" }] }],
          ["patch:src/overlap.ts", { content: "fixed" }],
        ],
      ),
    );
    expect(prompt).toContain("Current plan:");
    expect(prompt).toContain("- Subtask 1 needs src/merge.ts: needed");
    expect(prompt).toContain("Already changed (kept): src/overlap.ts");
  });

  it("fails the attempt on a provider error", async () => {
    const down: ScriptedPolicy = () => {
      throw new ModelHttpError("Anthropic", 529, "overloaded");
    };
    await expect(executeStep(context("coder", down, { files: ["src/merge.ts"] }))).rejects.toThrow(
      StepError,
    );
  });

  it("splits artifacts into the full overlay and the graded patch", () => {
    const artifacts = new Map<string, Artifact>([
      ["plan", { key: "plan", value: {}, version: 1 }],
      ["patch:src/a.ts", { key: "patch:src/a.ts", value: { content: "a" }, version: 1 }],
      ["test:test/a.test.ts", { key: "test:test/a.test.ts", value: { content: "t" }, version: 2 }],
    ]);
    expect(overlayFrom(artifacts)).toEqual({ "src/a.ts": "a", "test/a.test.ts": "t" });
    expect(patchFrom(artifacts)).toEqual({ "src/a.ts": "a" });
  });
});
