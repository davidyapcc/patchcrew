// The baseline: one agent with every tool fixes the bug on its own. The crew is measured against
// this with the same tools, model and budget.
import type { ChatModel } from "../models/types.ts";
import type { TestRunResult } from "../sandbox/runner.ts";
import { type Patch, Workspace } from "../sandbox/workspace.ts";
import type { Task } from "../tasks/tasks.ts";
import { type Budget, type LoopResult, runAgentLoop } from "./loop.ts";
import { executeTool, TOOL_DEFINITIONS } from "./tools.ts";

export const SINGLE_AGENT_SYSTEM = `You are a careful software engineer fixing a bug in a small TypeScript repository.
Source files are in src/ and tests in test/ (node:test, run with run_tests).
Work like this: read the bug report, look at the relevant files, make the smallest change that fixes the bug, run the tests, then call finish.
Keep the existing exports and behaviour that the bug report does not mention. Fix the source, not the tests.`;

export interface AgentRunResult {
  readonly patch: Patch;
  readonly loop: LoopResult;
}

export interface SingleAgentOptions {
  readonly budget?: Budget;
  readonly runTests?: (dir: string) => Promise<TestRunResult>;
}

export async function runSingleAgent(
  task: Task,
  model: ChatModel,
  options: SingleAgentOptions = {},
): Promise<AgentRunResult> {
  const workspace = await Workspace.fromDirectory(task.repoDir);
  try {
    const loop = await runAgentLoop({
      model,
      agentName: "single",
      system: SINGLE_AGENT_SYSTEM,
      prompt: `Bug report:\n${task.issue}`,
      tools: TOOL_DEFINITIONS,
      execute: (call) =>
        executeTool(call, {
          workspace,
          ...(options.runTests ? { runTests: options.runTests } : {}),
        }),
      ...(options.budget ? { budget: options.budget } : {}),
    });
    return { patch: await workspace.diff(), loop };
  } finally {
    await workspace.dispose();
  }
}
