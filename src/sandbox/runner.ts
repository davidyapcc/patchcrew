// Runs a repo's tests in a child Node process with a timeout, a file-system allow list, no child
// processes and, where the OS allows it, no network. Model-written code runs here, so the runner
// never passes the parent's environment (API keys stay out) and caps the output it keeps.
import { spawn, spawnSync } from "node:child_process";
import { copyFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** How the run was cut off from the network: a fresh network namespace, or only the JS guard. */
export type NetworkIsolation = "netns" | "guard";

export type TestRunStatus = "passed" | "failed" | "timeout" | "error";

export interface TestRunResult {
  readonly status: TestRunStatus;
  readonly passed: number;
  readonly failed: number;
  readonly durationMs: number;
  /** The tail of stdout and stderr, at most `maxOutputChars` characters. */
  readonly output: string;
  readonly isolation: NetworkIsolation;
}

export interface RunTestsOptions {
  /** Test files relative to `dir`. Defaults to every `*.test.ts` under `dir/test`. */
  readonly files?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxOutputChars?: number;
  /** Force the JS guard only, even where a network namespace is available. */
  readonly forceGuardOnly?: boolean;
}

export const DEFAULT_TEST_TIMEOUT_MS = 20_000;
export const DEFAULT_MAX_OUTPUT_CHARS = 8_000;
const GUARD_FILE = "__patchcrew_guard.mjs";
const GUARD_SOURCE = fileURLToPath(new URL("./guard.mjs", import.meta.url));

let netnsProbe: boolean | undefined;

/**
 * Whether `unshare -rn` works here (an unprivileged user + network namespace). Linux only, and some
 * hosts (Ubuntu 24.04 runners with AppArmor, macOS) refuse it, so it is probed once and cached.
 */
export function netnsAvailable(): boolean {
  if (process.env.PATCHCREW_SANDBOX_NETNS === "off") return false;
  if (netnsProbe === undefined) {
    const probe = spawnSync("unshare", ["-rn", "true"], { stdio: "ignore", timeout: 5_000 });
    netnsProbe = probe.status === 0;
  }
  return netnsProbe;
}

/** Lists `*.test.ts` files under `dir/test`, relative to `dir`, sorted. */
export async function findTestFiles(dir: string): Promise<string[]> {
  const testDir = path.join(dir, "test");
  const entries = await readdir(testDir, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".test.ts"))
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

/** Runs the tests in `dir` (an already-prepared copy of a repo) and returns a summary. */
export async function runTests(dir: string, options: RunTestsOptions = {}): Promise<TestRunResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
  const maxOutputChars = options.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  const isolation: NetworkIsolation =
    !options.forceGuardOnly && netnsAvailable() ? "netns" : "guard";
  const files = options.files ?? (await findTestFiles(dir));
  const started = Date.now();

  if (files.length === 0) {
    return {
      status: "error",
      passed: 0,
      failed: 0,
      durationMs: 0,
      output: "No test files found.",
      isolation,
    };
  }

  await copyFile(GUARD_SOURCE, path.join(dir, GUARD_FILE));
  // --permission matches real paths only; macOS tmpdir is a symlink (/var -> /private/var).
  const realDir = await realpath(dir);
  const nodeArgs = [
    "--permission",
    `--allow-fs-read=${realDir}`,
    `--allow-fs-write=${realDir}`,
    "--import",
    `./${GUARD_FILE}`,
    "--test",
    // The default runs each file in its own child process, which --permission forbids.
    "--test-isolation=none",
    "--test-reporter=tap",
    ...files,
  ];
  const [command, args] =
    isolation === "netns"
      ? ["unshare", ["-rn", process.execPath, ...nodeArgs]]
      : [process.execPath, nodeArgs];

  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: dir,
      // No inherited environment: nothing secret reaches model-written code.
      env: { NODE_ENV: "test", NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let output = "";
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-maxOutputChars * 2);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);

    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        status: "error",
        passed: 0,
        failed: 0,
        durationMs: Date.now() - started,
        output: `Could not start the test process: ${error.message}`,
        isolation,
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      const { passed, failed } = parseTapSummary(output);
      const tail = output.slice(-maxOutputChars);
      const status: TestRunStatus = timedOut
        ? "timeout"
        : code === 0 && failed === 0 && passed > 0
          ? "passed"
          : passed + failed > 0
            ? "failed"
            : "error";
      resolve({
        status,
        passed,
        failed,
        durationMs: Date.now() - started,
        output: tail,
        isolation,
      });
    });
  });
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    // Negative pid = the whole process group (the child was started detached as its leader).
    process.kill(-pid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

/** Reads `# pass N` and `# fail N` from the end of a node:test TAP report. */
export function parseTapSummary(output: string): { passed: number; failed: number } {
  const count = (label: string) => {
    const matches = [...output.matchAll(new RegExp(`^# ${label} (\\d+)$`, "gm"))];
    const last = matches.at(-1);
    return last?.[1] === undefined ? 0 : Number(last[1]);
  };
  return { passed: count("pass"), failed: count("fail") };
}
