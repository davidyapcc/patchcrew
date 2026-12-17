// A private copy of a task repo that agents read and edit through tools. Every path an agent sends
// is untrusted model output, so it is confined to the workspace root before any file operation.
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/** Files changed by an agent: repo-relative path to new full content. */
export type Patch = Readonly<Record<string, string>>;

export const MAX_FILE_BYTES = 200_000;

export class WorkspacePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspacePathError";
  }
}

/** Normalises a repo-relative path, or throws if it is absolute, escapes the root or is hidden. */
export function safeRelativePath(input: string): string {
  if (typeof input !== "string" || input.trim() === "") {
    throw new WorkspacePathError("Path must be a non-empty string.");
  }
  if (input.includes("\0")) throw new WorkspacePathError("Path must not contain NUL bytes.");
  if (path.isAbsolute(input) || /^[a-zA-Z]:[\\/]/.test(input)) {
    throw new WorkspacePathError(`Path must be relative to the repo root: ${input}`);
  }
  const normalised = path.posix.normalize(input.replaceAll("\\", "/"));
  const segments = normalised.split("/");
  if (normalised === "." || segments.includes("..")) {
    throw new WorkspacePathError(`Path must stay inside the repo: ${input}`);
  }
  if (segments.some((segment) => segment.startsWith(".") || segment === "node_modules")) {
    throw new WorkspacePathError(`Hidden files and node_modules are off limits: ${input}`);
  }
  return normalised;
}

export class Workspace {
  readonly root: string;
  readonly #original: Map<string, string>;

  private constructor(root: string, original: Map<string, string>) {
    this.root = root;
    this.#original = original;
  }

  /**
   * Copies `sourceDir` into a fresh temp directory, applies `overlay` (changes other agents already
   * made), and remembers the result as the baseline for diff().
   */
  static async fromDirectory(sourceDir: string, overlay: Patch = {}): Promise<Workspace> {
    const root = await mkdtemp(path.join(tmpdir(), "patchcrew-ws-"));
    await cp(sourceDir, root, { recursive: true });
    for (const [file, content] of Object.entries(overlay)) {
      const target = path.join(root, safeRelativePath(file));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }
    const original = new Map<string, string>();
    for (const file of await listRepoFiles(root)) {
      original.set(file, await readFile(path.join(root, file), "utf8"));
    }
    return new Workspace(root, original);
  }

  async listFiles(): Promise<string[]> {
    return listRepoFiles(this.root);
  }

  async readFile(relativePath: string): Promise<string> {
    const safe = safeRelativePath(relativePath);
    try {
      return await readFile(path.join(this.root, safe), "utf8");
    } catch {
      throw new WorkspacePathError(`No such file: ${safe}`);
    }
  }

  async writeFile(relativePath: string, content: string): Promise<void> {
    const safe = safeRelativePath(relativePath);
    if (Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) {
      throw new WorkspacePathError(`File is larger than ${MAX_FILE_BYTES} bytes: ${safe}`);
    }
    const target = path.join(this.root, safe);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }

  /** Every file whose content differs from the original copy, plus new files. */
  async diff(): Promise<Patch> {
    const patch: Record<string, string> = {};
    for (const file of await this.listFiles()) {
      const content = await readFile(path.join(this.root, file), "utf8");
      if (this.#original.get(file) !== content) patch[file] = content;
    }
    return patch;
  }

  async dispose(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }
}

/** Repo-relative paths of all regular files, skipping hidden entries and node_modules, sorted. */
export async function listRepoFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep))
    .filter((parts) => !parts.some((part) => part.startsWith(".") || part === "node_modules"))
    .map((parts) => parts.join("/"))
    .sort();
}
