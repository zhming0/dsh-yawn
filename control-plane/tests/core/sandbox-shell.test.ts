import { describe, expect, it } from "vitest";

import { sandboxShellArgv } from "../../src/core/sandbox-shell.js";
import type { SandboxPlatform } from "../../src/core/types.js";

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

  it("fails loudly for a platform without a shell integration", () => {
    expect(() =>
      sandboxShellArgv("windows" as SandboxPlatform, "echo hi"),
    ).toThrow("unsupported sandbox platform: windows");
  });
});
