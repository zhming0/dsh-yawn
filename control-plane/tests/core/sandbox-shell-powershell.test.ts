import { spawn, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { sandboxShellArgv } from "../../src/core/sandbox-shell.js";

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

describeWithPowerShell("Windows sandbox shell", () => {
  it("passes non-ASCII command output through as UTF-8", async () => {
    const argv = sandboxShellArgv("windows", "Write-Output 'café'");
    expect(argv[0]).toBe("powershell.exe");
    const output = await new Promise<Buffer>((resolve, reject) => {
      const child = spawn(powershell!, argv.slice(1));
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
    });
    expect(output.toString("utf8").trim()).toBe("café");
  });
});
