import { describe, expect, it } from "vitest";
import {
  MAX_FILE_BYTES,
  safeRelativePath,
  Workspace,
  WorkspacePathError,
} from "../src/sandbox/workspace.ts";
import { makeRepo } from "./helpers.ts";

describe("safeRelativePath", () => {
  it.each([
    ["src/a.ts", "src/a.ts"],
    ["./src/../src/a.ts", "src/a.ts"],
    ["src\\a.ts", "src/a.ts"],
  ])("normalises %s", (input, expected) => {
    expect(safeRelativePath(input)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "/etc/passwd",
    "C:\\Windows\\x",
    "../outside.ts",
    "src/../../outside.ts",
    ".",
    ".env",
    "src/.secret",
    "node_modules/x/index.js",
    "a\0b",
  ])("rejects %j", (input) => {
    expect(() => safeRelativePath(input)).toThrow(WorkspacePathError);
  });
});

describe("Workspace", () => {
  it("copies the repo, reads, writes and diffs only what changed", async () => {
    const source = await makeRepo({ "src/a.ts": "a\n", "src/b.ts": "b\n", ".git/config": "x" });
    const ws = await Workspace.fromDirectory(source);
    expect(await ws.listFiles()).toEqual(["src/a.ts", "src/b.ts"]);
    expect(await ws.readFile("src/a.ts")).toBe("a\n");
    await ws.writeFile("src/a.ts", "changed\n");
    await ws.writeFile("src/b.ts", "b\n");
    await ws.writeFile("src/new/c.ts", "c\n");
    expect(await ws.diff()).toEqual({ "src/a.ts": "changed\n", "src/new/c.ts": "c\n" });
    await ws.dispose();
  });

  it("rejects missing files, escapes and oversized writes", async () => {
    const ws = await Workspace.fromDirectory(await makeRepo({ "src/a.ts": "" }));
    await expect(ws.readFile("src/missing.ts")).rejects.toThrow("No such file");
    await expect(ws.readFile("../x")).rejects.toThrow(WorkspacePathError);
    await expect(ws.writeFile("src/big.ts", "x".repeat(MAX_FILE_BYTES + 1))).rejects.toThrow(
      "larger than",
    );
    await ws.dispose();
  });
});
