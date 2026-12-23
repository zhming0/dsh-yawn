import { describe, expect, it } from "vitest";

import {
  DEFAULT_MACOS_WORKSPACE,
  SANDBOX_PLATFORM_OPTIONS,
  backendSupportsPlatform,
  defaultWorkspaceForProfile,
  workspacePlaceholder,
} from "../../src/core/sandbox-platform.js";

describe("sandbox platform policy", () => {
  it("offers Linux and macOS, with blank meaning the Linux default", () => {
    expect(SANDBOX_PLATFORM_OPTIONS).toEqual([
      { value: "", label: "Default (Linux)" },
      { value: "linux", label: "Linux" },
      { value: "macos", label: "macOS" },
    ]);
  });

  it("keeps macOS available only to Buildkite profiles", () => {
    for (const backend of ["buildkite", "docker", "kas"]) {
      expect(backendSupportsPlatform(backend, "linux")).toBe(true);
      expect(backendSupportsPlatform(backend, "windows")).toBe(false);
    }
    expect(backendSupportsPlatform("buildkite", "macos")).toBe(true);
    expect(backendSupportsPlatform("docker", "macos")).toBe(false);
    expect(backendSupportsPlatform("kas", "macos")).toBe(false);
  });

  it("defaults a Buildkite macOS workspace to its writable path", () => {
    expect(defaultWorkspaceForProfile("buildkite", "macos")).toBe(
      DEFAULT_MACOS_WORKSPACE,
    );
    expect(defaultWorkspaceForProfile("buildkite", "linux")).toBeUndefined();
    expect(defaultWorkspaceForProfile("docker", "macos")).toBeUndefined();
    expect(defaultWorkspaceForProfile("kas", "macos")).toBeUndefined();
  });

  it("shows the default workspace only where a platform default applies", () => {
    expect(workspacePlaceholder("macos", "buildkite")).toBe(
      DEFAULT_MACOS_WORKSPACE,
    );
    expect(workspacePlaceholder("macos", "docker")).toBe("default");
    expect(workspacePlaceholder("macos", "kas")).toBe("default");
    expect(workspacePlaceholder("linux", "buildkite")).toBe("default");
    expect(workspacePlaceholder(undefined)).toBe("default");
  });
});
