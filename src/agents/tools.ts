// The tools a coding agent gets: list, read and write files in its workspace, run the visible
// tests, and finish. Inputs are model output, so each one is validated before it is used.
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as z from "zod";
import type { ToolCall, ToolDefinition } from "../models/types.ts";
import { runTests, type TestRunResult } from "../sandbox/runner.ts";
import { type Workspace, WorkspacePathError } from "../sandbox/workspace.ts";

export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: "list_files",
    description: "List every file in the repository, one repo-relative path per line.",
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
    strict: true,
  },
  {
    name: "read_file",
    description: "Read a file's full content. `path` is relative to the repo root, e.g. src/a.ts.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "write_file",
    description:
      "Replace a file's full content (or create it). Send the whole file, not a diff. Paths are relative to the repo root.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "run_tests",
    description:
      "Run the repository's test suite (node:test) on a copy of your current files. Returns pass and fail counts and the end of the output.",
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
    strict: true,
  },
  {
    name: "finish",
    description:
      "Call once the fix is done. `summary` says in one or two sentences what you changed.",
    input_schema: {
      type: "object",
      properties: { summary: { type: "string" } },
      required: ["summary"],
      additionalProperties: false,
    },
    strict: true,
  },
];

const inputSchemas = {
  list_files: z.strictObject({}),
  read_file: z.strictObject({ path: z.string() }),
  write_file: z.strictObject({ path: z.string(), content: z.string() }),
  run_tests: z.strictObject({}),
  finish: z.strictObject({ summary: z.string() }),
} as const;

export interface ToolContext {
  readonly workspace: Workspace;
  /** Runs tests on a directory; injectable so tests can count or fake runs. */
  readonly runTests?: (dir: string) => Promise<TestRunResult>;
}

export interface ToolOutcome {
  readonly content: string;
  readonly isError: boolean;
  /** Set when the agent called finish. */
  readonly finishSummary?: string;
}

export async function executeTool(call: ToolCall, context: ToolContext): Promise<ToolOutcome> {
  if (!(call.name in inputSchemas)) {
    return { content: `Unknown tool: ${call.name}`, isError: true };
  }
  const name = call.name as keyof typeof inputSchemas;
  const parsed = inputSchemas[name].safeParse(call.input);
  if (!parsed.success) {
    return {
      content: `Invalid input for ${name}: ${z.prettifyError(parsed.error)}`,
      isError: true,
    };
  }
  const input = parsed.data as Record<string, string>;
  try {
    switch (name) {
      case "list_files":
        return { content: (await context.workspace.listFiles()).join("\n"), isError: false };
      case "read_file":
        return { content: await context.workspace.readFile(input.path as string), isError: false };
      case "write_file":
        await context.workspace.writeFile(input.path as string, input.content as string);
        return { content: `Wrote ${input.path}.`, isError: false };
      case "run_tests":
        return formatTestRun(await runInCopy(context));
      case "finish":
        return { content: "Finished.", isError: false, finishSummary: input.summary as string };
    }
  } catch (error) {
    if (error instanceof WorkspacePathError) return { content: error.message, isError: true };
    throw error;
  }
}

/** Tests run on a throwaway copy, so nothing a test writes can leak into the agent's patch. */
async function runInCopy(context: ToolContext): Promise<TestRunResult> {
  const dir = await mkdtemp(path.join(tmpdir(), "patchcrew-run-"));
  try {
    await cp(context.workspace.root, dir, { recursive: true });
    return await (context.runTests ?? runTests)(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function formatTestRun(result: TestRunResult): ToolOutcome {
  const head = `Tests ${result.status}: ${result.passed} passed, ${result.failed} failed.`;
  return { content: `${head}\n\n${result.output}`, isError: false };
}
