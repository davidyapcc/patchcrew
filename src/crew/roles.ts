// What each crew role does with one step: build its workspace from the shared artifacts, run the
// agent loop with the role's own tools and rules, and return the output and artifact writes for
// the orchestrator to commit. Roles never talk to each other directly; they share artifacts.
import * as z from "zod";
import {
  type Budget,
  DEFAULT_BUDGET,
  type LoopResult,
  runAgentLoop,
  type TurnRecord,
} from "../agents/loop.ts";
import {
  defineTool,
  executeTool,
  finishTool,
  listFilesTool,
  readFileTool,
  runTestsInCopy,
  runTestsTool,
  type ToolContext,
  type ToolSpec,
  writeFileTool,
} from "../agents/tools.ts";
import type { ChatModel } from "../models/types.ts";
import type { TestRunResult } from "../sandbox/runner.ts";
import { type Patch, safeRelativePath, Workspace } from "../sandbox/workspace.ts";
import type { Task } from "../tasks/tasks.ts";
import type { Artifact, ArtifactWrite, Role, RunRow, StepCompletion, StepRow } from "./store.ts";

export const MAX_SUBTASKS = 3;

export const planSchema = z.strictObject({
  subtasks: z
    .array(
      z.strictObject({
        files: z.array(z.string()).min(1).max(5),
        instructions: z.string().min(1),
      }),
    )
    .min(1)
    .max(MAX_SUBTASKS),
});
export type Plan = z.infer<typeof planSchema>;

export const reviewSchema = z.strictObject({ approve: z.boolean(), feedback: z.string() });
export type Review = z.infer<typeof reviewSchema>;

export const fileRequestSchema = z.strictObject({
  files: z.array(z.string()).min(1).max(5),
  reason: z.string().min(1),
});
export type FileRequest = z.infer<typeof fileRequestSchema>;

/** A step that produced no usable result; the attempt fails and the orchestrator may retry it. */
export class StepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StepError";
  }
}

export interface StepContext {
  readonly task: Task;
  readonly run: RunRow;
  readonly step: StepRow;
  readonly artifacts: ReadonlyMap<string, Artifact>;
  readonly model: ChatModel;
  readonly budget: Budget;
  readonly runTests?: (dir: string) => Promise<TestRunResult>;
  /** After every model call: the orchestrator records spend and may stop the step. */
  readonly onTurn?: (record: TurnRecord) => Promise<void>;
}

/** Problems with a plan for this repo, or an empty list when it is usable. */
export function checkPlan(plan: Plan, repoFiles: readonly string[]): string[] {
  const problems: string[] = [];
  const owner = new Map<string, number>();
  plan.subtasks.forEach((subtask, index) => {
    for (const raw of subtask.files) {
      let file: string;
      try {
        file = safeRelativePath(raw);
      } catch (error) {
        problems.push((error as Error).message);
        continue;
      }
      if (!file.startsWith("src/"))
        problems.push(`Subtasks may only own files under src/: ${file}`);
      else if (!repoFiles.includes(file)) problems.push(`No such file in the repo: ${file}`);
      const previous = owner.get(file);
      if (previous !== undefined && previous !== index) {
        problems.push(
          `${file} is in subtasks ${previous + 1} and ${index + 1}; each file needs one owner.`,
        );
      }
      owner.set(file, index);
    }
  });
  return problems;
}

const submitPlanTool = defineTool({
  definition: {
    name: "submit_plan",
    description:
      "Submit the plan. Each subtask owns a disjoint set of src/ files and is done by one coder in parallel with the others. Use one subtask unless the fix splits cleanly by file.",
    input_schema: {
      type: "object",
      properties: {
        subtasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              files: { type: "array", items: { type: "string" } },
              instructions: { type: "string" },
            },
            required: ["files", "instructions"],
            additionalProperties: false,
          },
        },
      },
      required: ["subtasks"],
      additionalProperties: false,
    },
    strict: true,
  },
  schema: planSchema,
  run: async (plan: Plan, context: ToolContext) => {
    const problems = checkPlan(plan, await context.workspace.listFiles());
    if (problems.length > 0) {
      return { content: `Plan rejected:\n- ${problems.join("\n- ")}`, isError: true };
    }
    const normalised: Plan = {
      subtasks: plan.subtasks.map((s) => ({ ...s, files: s.files.map(safeRelativePath) })),
    };
    return { content: "Plan accepted.", isError: false, final: normalised };
  },
});

const submitReviewTool = defineTool({
  definition: {
    name: "submit_review",
    description:
      "Approve the change, or send it back with feedback the coders can act on. Approve only if the change fixes the reported bug without breaking other behaviour.",
    input_schema: {
      type: "object",
      properties: { approve: { type: "boolean" }, feedback: { type: "string" } },
      required: ["approve", "feedback"],
      additionalProperties: false,
    },
    strict: true,
  },
  schema: reviewSchema,
  run: async (review: Review) => ({ content: "Review recorded.", isError: false, final: review }),
});

const requestFilesTool = defineTool({
  definition: {
    name: "request_files",
    description:
      "Ask for src/ files you don't own but must change to do your part. This ends your turn: your changes so far are kept, and the planner re-plans so the files get an owner. Use it instead of finish.",
    input_schema: {
      type: "object",
      properties: {
        files: { type: "array", items: { type: "string" } },
        reason: { type: "string" },
      },
      required: ["files", "reason"],
      additionalProperties: false,
    },
    strict: true,
  },
  schema: fileRequestSchema,
  run: async (request: FileRequest, context: ToolContext) => {
    const repoFiles = await context.workspace.listFiles();
    const owned = new Set(context.ownedFiles ?? []);
    const problems: string[] = [];
    const files: string[] = [];
    for (const raw of request.files) {
      let file: string;
      try {
        file = safeRelativePath(raw);
      } catch (error) {
        problems.push((error as Error).message);
        continue;
      }
      if (owned.has(file)) problems.push(`You already own ${file}; edit it directly.`);
      else if (!file.startsWith("src/") || !repoFiles.includes(file)) {
        problems.push(`No such file under src/: ${file}`);
      } else files.push(file);
    }
    if (problems.length > 0) {
      return { content: `Request rejected:\n- ${problems.join("\n- ")}`, isError: true };
    }
    return {
      content: "Request recorded. The planner will re-plan.",
      isError: false,
      final: { request: { files, reason: request.reason } },
    };
  },
});

const ROLE_TOOLS: Record<Role, readonly ToolSpec[]> = {
  planner: [listFilesTool, readFileTool, submitPlanTool],
  coder: [listFilesTool, readFileTool, writeFileTool, runTestsTool, requestFilesTool, finishTool],
  tester: [listFilesTool, readFileTool, writeFileTool, runTestsTool, finishTool],
  reviewer: [listFilesTool, readFileTool, submitReviewTool],
};

export const ROLE_SYSTEM: Record<Role, string> = {
  planner: `You are the planner in a small crew fixing a bug in a TypeScript repository (src/ for code, test/ for node:test tests).
Read the bug report and the relevant files, then call submit_plan. Each subtask is done by its own coder, in parallel, and may only edit the files it owns, so give every file one owner. Split the work only when the fix touches several files that can be changed independently; otherwise submit a single subtask. Instructions should say what is wrong and what correct behaviour looks like.
If coders asked for files they did not own, you are re-planning: give each requested file an owner, keeping the rest of the plan where it still fits.`,
  coder: `You are a coder in a small crew fixing a bug in a TypeScript repository (src/ for code, test/ for node:test tests).
Change only the files you own; other coders own the rest and work at the same time. Make the smallest change that does your part, keep existing exports and behaviour the bug report does not mention, run the tests, then call finish. Tests for files you don't own may fail until the other coders finish.
If your part needs a src/ file that nobody owns, call request_files instead of finish. Don't request a file another coder owns: they are changing it.`,
  tester: `You are the tester in a small crew fixing a bug in a TypeScript repository (src/ for code, test/ for node:test tests).
The coders have changed the source. Add one regression test file under test/ (for example test/regression.test.ts) that checks the behaviour from the bug report: it must fail on the original bug and pass once the bug is fixed. Import from "../src/<file>.ts" and use node:test with node:assert/strict. Do not change src/. Run the tests, then call finish.`,
  reviewer: `You are the reviewer in a small crew fixing a bug in a TypeScript repository.
Check that the change fixes the bug report, keeps other behaviour, and that the tests pass. Read files if you need more context. Then call submit_review: approve, or give specific feedback the coders can act on.`,
};

const NUDGE: Record<Role, string> = {
  planner: "Use the tools. Call submit_plan when the plan is ready.",
  coder: "Use the tools to make your change. Call finish when it is done.",
  tester: "Use the tools to add the regression test. Call finish when it is done.",
  reviewer: "Use the tools. Call submit_review with your decision.",
};

/** The changes agents have committed so far: patch and test artifacts as one overlay. */
export function overlayFrom(artifacts: ReadonlyMap<string, Artifact>): Patch {
  const overlay: Record<string, string> = {};
  for (const [key, artifact] of artifacts) {
    const match = /^(?:patch|test):(.+)$/.exec(key);
    if (match) overlay[match[1] as string] = (artifact.value as { content: string }).content;
  }
  return overlay;
}

/** Only the source changes: what grading applies. */
export function patchFrom(artifacts: ReadonlyMap<string, Artifact>): Patch {
  const patch: Record<string, string> = {};
  for (const [key, artifact] of artifacts) {
    if (key.startsWith("patch:")) {
      patch[key.slice("patch:".length)] = (artifact.value as { content: string }).content;
    }
  }
  return patch;
}

const versionOf = (artifacts: ReadonlyMap<string, Artifact>, key: string) =>
  artifacts.get(key)?.version ?? 0;

function loopStats(loop: LoopResult) {
  return {
    stopReason: loop.stopReason,
    turns: loop.turns,
    toolCalls: loop.toolCalls,
    usage: loop.usage,
    costUsd: loop.costUsd,
  };
}

function prompt(ctx: StepContext): string {
  const parts = [`Bug report:\n${ctx.task.issue}`];
  const input = ctx.step.input as { files?: string[]; instructions?: string; feedback?: string };
  if (ctx.step.role === "planner") {
    const replan = ctx.step.input as { requests?: (FileRequest & { subtask: number })[] };
    const current = ctx.artifacts.get("plan");
    if (replan.requests && current) {
      parts.push(`Current plan:\n${JSON.stringify(current.value, null, 2)}`);
      const lines = replan.requests.map(
        (r) => `- Subtask ${r.subtask + 1} needs ${r.files.join(", ")}: ${r.reason}`,
      );
      parts.push(`Coders asked for files they don't own:\n${lines.join("\n")}`);
      const changed = Object.keys(patchFrom(ctx.artifacts));
      if (changed.length > 0) parts.push(`Already changed (kept): ${changed.join(", ")}`);
    }
  }
  if (ctx.step.role === "coder") {
    const others = (ctx.step.input as { others?: string[] }).others ?? [];
    parts.push(`Your part of the plan:\n${input.instructions ?? ""}`);
    parts.push(`Files you own: ${(input.files ?? []).join(", ")}`);
    parts.push(`Files other coders own: ${others.length > 0 ? others.join(", ") : "none"}`);
    if (input.feedback) parts.push(`The reviewer sent the last attempt back:\n${input.feedback}`);
  }
  if (ctx.step.role === "tester" || ctx.step.role === "reviewer") {
    const changed = Object.keys(patchFrom(ctx.artifacts));
    parts.push(`Files the coders changed: ${changed.length > 0 ? changed.join(", ") : "none"}`);
  }
  if (ctx.step.role === "reviewer") {
    const patch = patchFrom(ctx.artifacts);
    for (const [file, content] of Object.entries(patch)) {
      parts.push(`New content of ${file}:\n\`\`\`ts\n${content}\`\`\``);
    }
    const tester = ctx.step.input as { testRun?: TestRunSummary };
    if (tester.testRun) {
      const r = tester.testRun;
      parts.push(`Test run: ${r.status} (${r.passed} passed, ${r.failed} failed)\n${r.output}`);
    }
  }
  return parts.join("\n\n");
}

export interface TestRunSummary {
  readonly status: TestRunResult["status"];
  readonly passed: number;
  readonly failed: number;
  readonly output: string;
}

/** Runs one step for its role. Throws StepError when the attempt produced nothing usable. */
export async function executeStep(ctx: StepContext): Promise<StepCompletion> {
  const role = ctx.step.role;
  const overlay = role === "planner" ? {} : overlayFrom(ctx.artifacts);
  const workspace = await Workspace.fromDirectory(ctx.task.repoDir, overlay);
  try {
    const owned = new Set((ctx.step.input as { files?: string[] }).files ?? []);
    const writeRule = (file: string): string | null => {
      if (role === "coder" && !owned.has(file)) {
        return `You own only ${[...owned].join(", ")}. Leave ${file} to its owner; if nobody owns it and your part needs it, call request_files.`;
      }
      if (role === "tester" && !(file.startsWith("test/") && file.endsWith(".test.ts"))) {
        return `The tester may only add or change test files (test/*.test.ts), not ${file}.`;
      }
      return null;
    };
    const toolContext: ToolContext = {
      workspace,
      writeRule,
      ownedFiles: [...owned],
      ...(ctx.runTests ? { runTests: ctx.runTests } : {}),
    };
    const tools = ROLE_TOOLS[role];
    const loop = await runAgentLoop({
      model: ctx.model,
      agentName: role,
      system: ROLE_SYSTEM[role],
      prompt: prompt(ctx),
      tools: tools.map((t) => t.definition),
      execute: (call) => executeTool(call, toolContext, tools),
      budget: ctx.budget,
      nudge: NUDGE[role],
      ...(ctx.onTurn ? { onTurn: ctx.onTurn } : {}),
    });
    if (loop.stopReason === "model_error") {
      throw new StepError(`${role} model call failed: ${loop.error ?? "unknown error"}`);
    }
    const stats = loopStats(loop);

    switch (role) {
      case "planner": {
        if (loop.final === undefined) {
          throw new StepError(`planner stopped (${loop.stopReason}) without a plan`);
        }
        const plan = loop.final as Plan;
        return {
          output: { plan, ...stats },
          writes: [{ key: "plan", value: plan, expectedVersion: versionOf(ctx.artifacts, "plan") }],
        };
      }
      case "coder": {
        const diff = await workspace.diff();
        const writes: ArtifactWrite[] = Object.entries(diff).map(([file, content]) => ({
          key: `patch:${file}`,
          value: { content },
          expectedVersion: versionOf(ctx.artifacts, `patch:${file}`),
        }));
        const final = loop.final as { summary?: string; request?: FileRequest } | undefined;
        return {
          output: {
            changed: Object.keys(diff),
            summary: final?.summary ?? "",
            ...(final?.request ? { request: final.request } : {}),
            ...stats,
          },
          writes,
        };
      }
      case "tester": {
        const diff = await workspace.diff();
        const writes: ArtifactWrite[] = Object.entries(diff).map(([file, content]) => ({
          key: `test:${file}`,
          value: { content },
          expectedVersion: versionOf(ctx.artifacts, `test:${file}`),
        }));
        // The orchestrator runs the suite itself rather than trusting the tester's report.
        const run = await runTestsInCopy(toolContext);
        const testRun: TestRunSummary = {
          status: run.status,
          passed: run.passed,
          failed: run.failed,
          output: run.output.slice(-2_000),
        };
        return {
          output: { testRun, testFiles: Object.keys(diff), ...stats },
          writes,
        };
      }
      case "reviewer": {
        if (loop.final === undefined) {
          throw new StepError(`reviewer stopped (${loop.stopReason}) without a decision`);
        }
        const review = loop.final as Review;
        return {
          output: { ...review, ...stats },
          writes: [
            {
              key: "review",
              value: { round: ctx.step.round, ...review },
              expectedVersion: versionOf(ctx.artifacts, "review"),
            },
          ],
        };
      }
    }
  } finally {
    await workspace.dispose();
  }
}

export const DEFAULT_ROLE_BUDGET: Budget = { ...DEFAULT_BUDGET, maxTurns: 15 };
