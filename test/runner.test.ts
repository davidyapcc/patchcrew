import { symlink } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { findTestFiles, netnsAvailable, parseTapSummary, runTests } from "../src/sandbox/runner.ts";
import { makeRepo, testFile } from "./helpers.ts";

describe("runTests", () => {
  it("reports a passing suite", async () => {
    const dir = await makeRepo({
      "src/add.ts": "export const add = (a: number, b: number) => a + b;\n",
      "test/add.test.ts": testFile(
        `import { add } from "../src/add.ts";\ntest("adds", () => assert.equal(add(1, 2), 3));`,
      ),
    });
    const result = await runTests(dir);
    expect(result).toMatchObject({ status: "passed", passed: 1, failed: 0 });
  });

  it("runs a repo reached through a symlink (macOS tmpdir is /var -> /private/var)", async () => {
    const dir = await makeRepo({
      "test/a.test.ts": testFile(`test("ok", () => {});`),
    });
    const link = `${dir}-link`;
    await symlink(dir, link);
    expect(await runTests(link)).toMatchObject({ status: "passed", passed: 1 });
  });

  it("reports failures with counts", async () => {
    const dir = await makeRepo({
      "test/a.test.ts": testFile(`test("ok", () => {});\ntest("bad", () => assert.equal(1, 2));`),
    });
    const result = await runTests(dir);
    expect(result).toMatchObject({ status: "failed", passed: 1, failed: 1 });
    expect(result.output).toContain("not ok");
  });

  it("kills a run that goes past the timeout", async () => {
    const dir = await makeRepo({
      "test/loop.test.ts": testFile(`test("spin", () => { for (;;) {} });`),
    });
    const result = await runTests(dir, { timeoutMs: 1_000 });
    expect(result.status).toBe("timeout");
    expect(result.durationMs).toBeLessThan(10_000);
  });

  it("returns an error when there are no test files", async () => {
    const dir = await makeRepo({ "src/a.ts": "export {};\n" });
    expect((await runTests(dir)).status).toBe("error");
  });

  it("treats a file that crashes before any test as an error", async () => {
    const dir = await makeRepo({ "test/broken.test.ts": "this is not typescript (\n" });
    expect((await runTests(dir)).status).toMatch(/error|failed/);
  });

  it("does not pass the parent's environment to the tests", async () => {
    process.env.PATCHCREW_FAKE_SECRET = "sk-should-not-leak";
    const dir = await makeRepo({
      "test/env.test.ts": testFile(
        `test("no secret", () => assert.equal(process.env.PATCHCREW_FAKE_SECRET, undefined));`,
      ),
    });
    expect((await runTests(dir)).status).toBe("passed");
    delete process.env.PATCHCREW_FAKE_SECRET;
  });

  it("blocks file writes outside the repo and child processes", async () => {
    const dir = await makeRepo({
      "test/escape.test.ts": testFile(`
import { writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
test("no write outside", () => assert.throws(() => writeFileSync("/tmp/patchcrew-escape.txt", "x")));
test("no child process", () => assert.throws(() => execSync("echo hi")));`),
    });
    expect(await runTests(dir)).toMatchObject({ status: "passed", passed: 2 });
  });

  it.each([true, false])("blocks the network (guard only: %s)", async (forceGuardOnly) => {
    const dir = await makeRepo({
      "test/net.test.ts": testFile(`
import http from "node:http";
test("fetch", async () => { await assert.rejects(async () => fetch("http://example.com")); });
test("http", async () => {
  await assert.rejects(() => new Promise((resolve, reject) => {
    try { http.get("http://1.1.1.1", resolve).on("error", reject); } catch (e) { reject(e); }
  }));
});`),
    });
    const result = await runTests(dir, { forceGuardOnly });
    expect(result).toMatchObject({ status: "passed", passed: 2 });
    expect(result.isolation).toBe(forceGuardOnly || !netnsAvailable() ? "guard" : "netns");
  });

  it("keeps only the tail of long output", async () => {
    const dir = await makeRepo({
      "test/noisy.test.ts": testFile(`test("noisy", () => { console.log("x".repeat(50_000)); });`),
    });
    const result = await runTests(dir, { maxOutputChars: 500 });
    expect(result.output.length).toBeLessThanOrEqual(500);
    expect(result.status).toBe("passed");
  });
});

describe("findTestFiles", () => {
  it("finds nested test files, sorted and repo-relative", async () => {
    const dir = await makeRepo({
      "test/b.test.ts": "",
      "test/nested/a.test.ts": "",
      "test/helper.ts": "",
    });
    expect(await findTestFiles(dir)).toEqual(["test/b.test.ts", "test/nested/a.test.ts"]);
  });

  it("returns nothing when there is no test folder", async () => {
    expect(await findTestFiles(await makeRepo({ "a.ts": "" }))).toEqual([]);
  });
});

describe("parseTapSummary", () => {
  it("reads the last pass and fail counts", () => {
    expect(parseTapSummary("# pass 1\n# fail 0\n...\n# pass 3\n# fail 2\n")).toEqual({
      passed: 3,
      failed: 2,
    });
  });

  it("returns zeros when there is no summary", () => {
    expect(parseTapSummary("crash")).toEqual({ passed: 0, failed: 0 });
  });
});
