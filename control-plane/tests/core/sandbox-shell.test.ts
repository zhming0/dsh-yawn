import { describe, expect, it } from "vitest";

import { sandboxShellArgv } from "../../src/core/sandbox-shell.js";

describe("sandbox shell argv", () => {
  it("runs Linux and macOS scripts in bash", () => {
    for (const platform of ["linux", "macos"] as const) {
      expect(sandboxShellArgv(platform, "echo hi")).toEqual([
        "/bin/bash",
        "-c",
        "echo hi",
      ]);
      expect(sandboxShellArgv(platform, "echo hi", { login: true })).toEqual([
        "/bin/bash",
        "-lc",
        "echo hi",
      ]);
    }
  });

  it("runs Windows scripts in Windows PowerShell with UTF-8 output", () => {
    const argv = sandboxShellArgv("windows", "Get-ChildItem");
    expect(argv.slice(0, -1)).toEqual([
      "powershell.exe",
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
    ]);
    expect(argv.at(-1)).toContain("System.Text.UTF8Encoding $false");
    expect(argv.at(-1)?.endsWith("Get-ChildItem")).toBe(true);
  });
});
