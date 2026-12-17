// Tools agents call: list, read and write files in their workspace, run the visible tests, and end
// with a final tool (finish, or a role's own submit tool). Inputs are model output, so each one is
// validated before it is used, and writes go through the caller's ownership rule.
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as z from "zod";
import type { ToolCall, ToolDefinition } from "../models/types.ts";
import { runTests, type TestRunResult } from "../sandbox/runner.ts";
import { safeRelativePath, type Workspace, WorkspacePathError } from "../sandbox/workspace.ts";

export interface ToolContext {
  readonly workspace: Workspace;
  /** Runs tests on a directory; injectable so tests can count or fake runs. */
  readonly runTests?: (dir: string) => Promise<TestRunResult>;
  /** Returns why a write to `path` is not allowed, or null to allow it. Default: allow. */
  readonly writeRule?: (path: string) => string | null;
  /** The files this agent owns, for tools that reason about ownership (coders only). */
  readonly ownedFiles?: readonly string[];
}

export interface ToolOutcome {
  readonly content: string;
  readonly isError: boolean;
  /** Set by a final tool: the loop stops and returns this value. */
  readonly final?: unknown;
}

export interface ToolSpec<I = unknown> {
  readonly definition: ToolDefinition;
  readonly schema: z.ZodType<I>;
  run(input: I, context: ToolContext): Promise<ToolOutcome>;
}

const objectSchema = (properties: Record<string, unknown>, required: string[]) => ({
  type: "object" as const,
  properties,
  required,
  additionalProperties: false,
});

export function defineTool<I>(spec: ToolSpec<I>): ToolSpec {
  return spec as unknown as ToolSpec;
}

export const listFilesTool = defineTool({
  definition: {
    name: "list_files",
    description: "List every file in the repository, one repo-relative path per line.",
    input_schema: objectSchema({}, []),
    strict: true,
  },
  schema: z.strictObject({}),
  run: async (_input, context) => ({
    content: (await context.workspace.listFiles()).join("\n"),
    isError: false,
  }),
});

export const readFileTool = defineTool({
  definition: {
    name: "read_file",
    description: "Read a file's full content. `path` is relative to the repo root, e.g. src/a.ts.",
    input_schema: objectSchema({ path: { type: "string" } }, ["path"]),
    strict: true,
  },
  schema: z.strictObject({ path: z.string() }),
  run: async (input, context) => ({
    content: await context.workspace.readFile(input.path),
    isError: false,
  }),
});

export const writeFileTool = defineTool({
  definition: {
    name: "write_file",
    description:
      "Replace a file's full content (or create it). Send the whole file, not a diff. Paths are relative to the repo root.",
    input_schema: objectSchema({ path: { type: "string" }, content: { type: "string" } }, [
      "path",
      "content",
    ]),
    strict: true,
  },
  schema: z.strictObject({ path: z.string(), content: z.string() }),
  run: async (input, context) => {
    const denied = context.writeRule?.(safeRelativePath(input.path));
    if (denied) return { content: denied, isError: true };
    await context.workspace.writeFile(input.path, input.content);
    return { content: `Wrote ${input.path}.`, isError: false };
  },
});

export const runTestsTool = defineTool({
  definition: {
    name: "run_tests",
    description:
      "Run the repository's test suite (node:test) on a copy of your current files. Returns pass and fail counts and the end of the output.",
    input_schema: objectSchema({}, []),
    strict: true,
  },
  schema: z.strictObject({}),
  run: async (_input, context) => formatTestRun(await runTestsInCopy(context)),
});

export const finishTool = defineTool({
  definition: {
    name: "finish",
    description:
      "Call once your work is done. `summary` says in one or two sentences what you changed.",
    input_schema: objectSchema({ summary: { type: "string" } }, ["summary"]),
    strict: true,
  },
  schema: z.strictObject({ summary: z.string() }),
  run: async (input) => ({
    content: "Finished.",
    isError: false,
    final: { summary: input.summary },
  }),
});

/** The single agent's tools. */
export const BASE_TOOLS: readonly ToolSpec[] = [
  listFilesTool,
  readFileTool,
  writeFileTool,
  runTestsTool,
  finishTool,
];
export const TOOL_DEFINITIONS: readonly ToolDefinition[] = BASE_TOOLS.map((t) => t.definition);

/** Validates a call against the given tools and runs it. Path and input errors go back to the model. */
export async function executeTool(
  call: ToolCall,
  context: ToolContext,
  tools: readonly ToolSpec[] = BASE_TOOLS,
): Promise<ToolOutcome> {
  const tool = tools.find((t) => t.definition.name === call.name);
  if (!tool) return { content: `Unknown tool: ${call.name}`, isError: true };
  const parsed = tool.schema.safeParse(call.input);
  if (!parsed.success) {
    return {
      content: `Invalid input for ${call.name}: ${z.prettifyError(parsed.error)}`,
      isError: true,
    };
  }
  try {
    return await tool.run(parsed.data, context);
  } catch (error) {
    if (error instanceof WorkspacePathError) return { content: error.message, isError: true };
    throw error;
  }
}

/** Tests run on a throwaway copy, so nothing a test writes can leak into the agent's patch. */
export async function runTestsInCopy(context: ToolContext): Promise<TestRunResult> {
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
