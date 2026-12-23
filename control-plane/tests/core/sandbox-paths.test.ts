import { describe, expect, it } from "vitest";

import { artifactsDirectory } from "../../src/sandbox/artifacts.js";
import {
  isSandboxRoot,
  sandboxPathOps,
  trimSandboxTrailingSeparators,
} from "../../src/core/sandbox-paths.js";

describe("sandbox path operations", () => {
  it("uses POSIX rules for Linux and macOS", () => {
    const paths = sandboxPathOps("linux");
    expect(paths.dirname("/workspace/repository")).toBe("/workspace");
    expect(paths.join("/workspace", "artifacts")).toBe("/workspace/artifacts");
    expect(isSandboxRoot("/", "linux")).toBe(true);
    expect(isSandboxRoot("/workspace", "linux")).toBe(false);
    expect(trimSandboxTrailingSeparators("/workspace/repo\\", "linux")).toBe(
      "/workspace/repo\\",
    );
  });

  it("uses native drive paths for Windows", () => {
    const paths = sandboxPathOps("windows");
    expect(paths.isAbsolute("C:\\dsh-yawn\\repository")).toBe(true);
    expect(paths.isAbsolute("dsh-yawn\\repository")).toBe(false);
    expect(isSandboxRoot("C:\\", "windows")).toBe(true);
    expect(isSandboxRoot("C:\\dsh-yawn", "windows")).toBe(false);
    expect(
      trimSandboxTrailingSeparators(
        paths.normalize("C:\\dsh-yawn\\repository\\"),
        "windows",
      ),
    ).toBe("C:\\dsh-yawn\\repository");
    expect(paths.dirname("C:\\dsh-yawn\\repository")).toBe("C:\\dsh-yawn");
    expect(paths.join("C:\\dsh-yawn", "artifacts")).toBe(
      "C:\\dsh-yawn\\artifacts",
    );
  });

  it("resolves the artifacts folder beside the checkout per platform", () => {
    expect(artifactsDirectory("/workspace/repository")).toBe(
      "/workspace/artifacts",
    );
    expect(artifactsDirectory("C:\\dsh-yawn\\repository", "windows")).toBe(
      "C:\\dsh-yawn\\artifacts",
    );
  });
});
