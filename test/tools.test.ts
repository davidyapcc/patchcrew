import { describe, expect, it, vi } from "vitest";
import { executeTool, TOOL_DEFINITIONS } from "../src/agents/tools.ts";
import type { TestRunResult } from "../src/sandbox/runner.ts";
import { Workspace } from "../src/sandbox/workspace.ts";
import { makeRepo, testFile } from "./helpers.ts";

const call = (name: string, input: unknown) => ({ id: "c1", name, input });

async function workspace() {
  return Workspace.fromDirectory(
    await makeRepo({
      "src/add.ts": "export const add = (a: number, b: number) => a - b;\n",
      "test/add.test.ts": testFile(
        `import { add } from "../src/add.ts";\ntest("adds", () => assert.equal(add(1, 2), 3));`,
      ),
    }),
  );
}

describe("tools", () => {
  it("defines strict schemas for every tool", () => {
    expect(TOOL_DEFINITIONS.map((t) => t.name)).toEqual([
      "list_files",
      "read_file",
      "write_file",
      "run_tests",
      "finish",
    ]);
    for (const tool of TOOL_DEFINITIONS) {
      expect(tool.strict).toBe(true);
      expect(tool.input_schema.additionalProperties).toBe(false);
    }
  });

  it("lists, reads and writes files", async () => {
    const ws = await workspace();
    expect((await executeTool(call("list_files", {}), { workspace: ws })).content).toBe(
      "src/add.ts\ntest/add.test.ts",
    );
    expect(
      (await executeTool(call("read_file", { path: "src/add.ts" }), { workspace: ws })).content,
    ).toContain("a - b");
    const write = await executeTool(
      call("write_file", {
        path: "src/add.ts",
        content: "export const add = (a: number, b: number) => a + b;\n",
      }),
      { workspace: ws },
    );
    expect(write).toEqual({ content: "Wrote src/add.ts.", isError: false });
    await ws.dispose();
  });

  it("runs tests on a copy, so the run leaves nothing in the patch", async () => {
    const ws = await workspace();
    const failing = await executeTool(call("run_tests", {}), { workspace: ws });
    expect(failing.content).toMatch(/^Tests failed: 0 passed, 1 failed\./);
    await ws.writeFile("src/add.ts", "export const add = (a: number, b: number) => a + b;\n");
    const passing = await executeTool(call("run_tests", {}), { workspace: ws });
    expect(passing.content).toMatch(/^Tests passed: 1 passed, 0 failed\./);
    expect(Object.keys(await ws.diff())).toEqual(["src/add.ts"]);
    await ws.dispose();
  });

  it("uses an injected test runner", async () => {
    const ws = await workspace();
    const fake: TestRunResult = {
      status: "passed",
      passed: 9,
      failed: 0,
      durationMs: 1,
      output: "",
      isolation: "guard",
    };
    const runTests = vi.fn(async () => fake);
    const outcome = await executeTool(call("run_tests", {}), { workspace: ws, runTests });
    expect(runTests).toHaveBeenCalledOnce();
    expect(outcome.content).toContain("9 passed");
    await ws.dispose();
  });

  it("returns the finish summary", async () => {
    const ws = await workspace();
    expect(await executeTool(call("finish", { summary: "Fixed add." }), { workspace: ws })).toEqual(
      {
        content: "Finished.",
        isError: false,
        final: { summary: "Fixed add." },
      },
    );
    await ws.dispose();
  });

  it("turns bad input into errors the model can act on", async () => {
    const ws = await workspace();
    const ctx = { workspace: ws };
    expect(await executeTool(call("delete_repo", {}), ctx)).toMatchObject({
      isError: true,
      content: "Unknown tool: delete_repo",
    });
    expect(await executeTool(call("read_file", {}), ctx)).toMatchObject({ isError: true });
    expect(await executeTool(call("read_file", { path: "x", extra: 1 }), ctx)).toMatchObject({
      isError: true,
    });
    expect(await executeTool(call("write_file", { __invalid_json: "{" }), ctx)).toMatchObject({
      isError: true,
    });
    expect(await executeTool(call("read_file", { path: "../../etc/passwd" }), ctx)).toMatchObject({
      isError: true,
      content: expect.stringContaining("inside the repo"),
    });
    await ws.dispose();
  });

  it("rethrows unexpected errors", async () => {
    const ws = await workspace();
    const runTests = async () => {
      throw new Error("disk full");
    };
    await expect(executeTool(call("run_tests", {}), { workspace: ws, runTests })).rejects.toThrow(
      "disk full",
    );
    await ws.dispose();
  });
});
