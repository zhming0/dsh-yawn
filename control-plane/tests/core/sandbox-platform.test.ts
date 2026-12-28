import { describe, expect, it } from "vitest";

import {
  CONTROL_PLANE_TUNNEL_PATH,
  DEFAULT_MACOS_WORKSPACE,
  DEFAULT_WINDOWS_WORKSPACE,
  SANDBOX_PLATFORM_OPTIONS,
  backendSupportsPlatform,
  defaultControlPlaneUrl,
  defaultWorkspaceForProfile,
  dockerControlPlaneUrl,
  tunnelUrlForWebOrigin,
  workspacePlaceholder,
} from "../../src/core/sandbox-platform.js";

describe("sandbox platform policy", () => {
  it("offers Linux and macOS, with blank meaning the Linux default", () => {
    expect(SANDBOX_PLATFORM_OPTIONS).toEqual([
      { value: "", label: "Default (Linux)" },
      { value: "linux", label: "Linux" },
      { value: "macos", label: "macOS" },
      { value: "windows", label: "Windows" },
    ]);
  });

  it("keeps macOS available only to Buildkite profiles", () => {
    for (const backend of ["buildkite", "docker", "kas"]) {
      expect(backendSupportsPlatform(backend, "linux")).toBe(true);
    }
    expect(backendSupportsPlatform("buildkite", "macos")).toBe(true);
    expect(backendSupportsPlatform("buildkite", "windows")).toBe(true);
    expect(backendSupportsPlatform("docker", "macos")).toBe(false);
    expect(backendSupportsPlatform("kas", "macos")).toBe(false);
    expect(backendSupportsPlatform("docker", "windows")).toBe(false);
    expect(backendSupportsPlatform("kas", "windows")).toBe(false);
  });

  it("defaults a Buildkite macOS workspace to its writable path", () => {
    expect(defaultWorkspaceForProfile("buildkite", "macos")).toBe(
      DEFAULT_MACOS_WORKSPACE,
    );
    expect(defaultWorkspaceForProfile("buildkite", "windows")).toBe(
      DEFAULT_WINDOWS_WORKSPACE,
    );
    expect(defaultWorkspaceForProfile("buildkite", "linux")).toBeUndefined();
    expect(defaultWorkspaceForProfile("docker", "macos")).toBeUndefined();
    expect(defaultWorkspaceForProfile("kas", "macos")).toBeUndefined();
  });

  it("shows the default workspace only where a platform default applies", () => {
    expect(workspacePlaceholder("macos", "buildkite")).toBe(
      DEFAULT_MACOS_WORKSPACE,
    );
    expect(workspacePlaceholder("windows", "buildkite")).toBe(
      DEFAULT_WINDOWS_WORKSPACE,
    );
    expect(workspacePlaceholder("macos", "docker")).toBe("default");
    expect(workspacePlaceholder("macos", "kas")).toBe("default");
    expect(workspacePlaceholder("windows", "docker")).toBe("default");
    expect(workspacePlaceholder("windows", "kas")).toBe("default");
    expect(workspacePlaceholder("linux", "buildkite")).toBe("default");
    expect(workspacePlaceholder(undefined)).toBe("default");
  });

  it("fills the Docker default with the host tunnel instead of the page", () => {
    expect(dockerControlPlaneUrl(8081)).toBe(
      `ws://host.docker.internal:8081${CONTROL_PLANE_TUNNEL_PATH}`,
    );
    expect(
      defaultControlPlaneUrl("docker", 9000, "https://dsh.example.com"),
    ).toBe("ws://host.docker.internal:9000/tunnel");
  });

  it("fills the Buildkite default from the page origin", () => {
    expect(tunnelUrlForWebOrigin("https://dsh.example.com")).toBe(
      "wss://dsh.example.com/tunnel",
    );
    expect(tunnelUrlForWebOrigin("http://localhost:3000")).toBe(
      "ws://localhost:3000/tunnel",
    );
    expect(
      defaultControlPlaneUrl("buildkite", 8081, "https://dsh.example.com"),
    ).toBe("wss://dsh.example.com/tunnel");
    expect(
      defaultControlPlaneUrl("buildkite", 8081, undefined),
    ).toBeUndefined();
    expect(tunnelUrlForWebOrigin("not a URL")).toBeUndefined();
    expect(defaultControlPlaneUrl("kas", 8081, "https://dsh.example.com")).toBe(
      undefined,
    );
  });
});
