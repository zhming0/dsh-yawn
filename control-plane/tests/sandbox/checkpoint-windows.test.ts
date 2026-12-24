import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { describe, expect, it } from "vitest";

import {
  checkpointScripts,
  parseSaveOutput,
  type GitCheckpoint,
} from "../../src/sandbox/checkpoint.js";

const exec = promisify(execFile);

function findPowerShell(): string | undefined {
  const candidates =
    process.platform === "win32"
      ? ["powershell.exe", "pwsh"]
      : ["pwsh", "powershell"];
  for (const candidate of candidates) {
    const probe = spawnSync(
      candidate,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "exit 0"],
      { stdio: "ignore" },
    );
    if (!probe.error && probe.status === 0) {
      return candidate;
    }
  }
  return undefined;
}

const powershell = findPowerShell();
const describeWithPowerShell =
  powershell === undefined ? describe.skip : describe;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd });
  return stdout;
}

function runPowerShellScript(
  executable: string,
  cwd: string,
  script: string,
  environment: Record<string, string> = {},
  stdin: string | Uint8Array = "",
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        script,
      ],
      { cwd, env: { ...process.env, ...environment } },
    );
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout));
      } else {
        reject(
          new Error(
            `PowerShell exited ${code}: ${Buffer.concat(stderr).toString()}`,
          ),
        );
      }
    });
    child.stdin.end(stdin);
  });
}

function restoreEnvironment(saved: GitCheckpoint): Record<string, string> {
  return {
    DSH_YAWN_CHECKPOINT_COMMIT: saved.checkpoint.commit,
    DSH_YAWN_CHECKPOINT_BRANCH: saved.checkpoint.branch ?? "",
    DSH_YAWN_CHECKPOINT_HAS_BUNDLE: saved.bundle.byteLength > 0 ? "1" : "0",
  };
}

async function initializeRepositories(directory: string) {
  const origin = join(directory, "origin.git");
  const work = join(directory, "work");
  const replacement = join(directory, "replacement");
  await git(directory, "init", "-q", "--bare", "-b", "main", origin);
  await git(directory, "clone", "-q", origin, work);
  await git(work, "config", "user.name", "test");
  await git(work, "config", "user.email", "test@localhost");
  await git(work, "config", "core.autocrlf", "false");
  await writeFile(join(work, "README.md"), "hello\n");
  await git(work, "add", "-A");
  await git(work, "commit", "-q", "-m", "init");
  await git(work, "push", "-q", "origin", "HEAD:main");
  await git(work, "remote", "set-head", "origin", "--auto");
  return { origin, work, replacement };
}

describeWithPowerShell("Windows checkpoint scripts", () => {
  it("saves with no origin/HEAD instead of failing the optional probe", async () => {
    const directory = await mkdtemp(join(tmpdir(), "win-ck-"));
    try {
      const { origin, work, replacement } =
        await initializeRepositories(directory);
      await git(work, "remote", "set-head", "origin", "--delete");
      await writeFile(join(work, "new.ts"), "export {};\n");
      const scripts = checkpointScripts("windows");
      const raw = await runPowerShellScript(powershell!, work, scripts.save);
      const saved = parseSaveOutput(new Uint8Array(raw));
      expect(saved.checkpoint.branch).toBe("main");
      expect(saved.bundle.byteLength).toBeGreaterThan(0);

      await git(directory, "clone", "-q", origin, replacement);
      await git(replacement, "config", "core.autocrlf", "false");
      await runPowerShellScript(
        powershell!,
        replacement,
        scripts.restore,
        restoreEnvironment(saved),
        saved.bundle,
      );
      expect(await git(replacement, "status", "--porcelain")).toBe(
        "?? new.ts\n",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("restores a local-only branch when its upstream is missing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "win-ck-"));
    try {
      const { origin, work, replacement } =
        await initializeRepositories(directory);
      await git(work, "checkout", "-q", "-b", "feature/café");
      await writeFile(join(work, "feature.txt"), "feature\n");
      await git(work, "add", "feature.txt");
      await git(work, "commit", "-q", "-m", "add feature");
      const local = (await git(work, "rev-parse", "HEAD")).trim();
      await writeFile(join(work, "dirty.txt"), "dirty\n");

      const scripts = checkpointScripts("windows");
      const raw = await runPowerShellScript(powershell!, work, scripts.save);
      const saved = parseSaveOutput(new Uint8Array(raw));
      expect(saved.checkpoint.branch).toBe("feature/café");
      expect(saved.bundle.byteLength).toBeGreaterThan(0);

      await git(directory, "clone", "-q", origin, replacement);
      await git(replacement, "config", "core.autocrlf", "false");
      await runPowerShellScript(
        powershell!,
        replacement,
        scripts.restore,
        restoreEnvironment(saved),
        saved.bundle,
      );
      expect(
        (await git(replacement, "symbolic-ref", "--short", "HEAD")).trim(),
      ).toBe("feature/café");
      expect((await git(replacement, "rev-parse", "HEAD")).trim()).toBe(local);
      expect(await git(replacement, "status", "--porcelain")).toBe(
        "?? dirty.txt\n",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
