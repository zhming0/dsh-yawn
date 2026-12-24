import type { SandboxPlatform } from "./types.js";

/** The platforms a profile can select, in display order. */
export const SANDBOX_PLATFORMS: readonly SandboxPlatform[] = [
  "linux",
  "macos",
  "windows",
];

export interface SandboxPlatformOption {
  value: "" | SandboxPlatform;
  label: string;
}

/** The profile form's platform choices; blank inherits Linux. */
export const SANDBOX_PLATFORM_OPTIONS: readonly SandboxPlatformOption[] = [
  { value: "", label: "Default (Linux)" },
  { value: "linux", label: "Linux" },
  { value: "macos", label: "macOS" },
  { value: "windows", label: "Windows" },
];

export const DEFAULT_WORKSPACE = "/workspace/repository";
export const DEFAULT_MACOS_WORKSPACE = "/tmp/dsh-yawn/repository";
export const DEFAULT_WINDOWS_WORKSPACE = "C:\\dsh-yawn\\repository";

/** Whether a backend can run a profile on the given platform. */
export function backendSupportsPlatform(
  backend: string,
  platform: SandboxPlatform,
): boolean {
  if (platform === "linux") {
    return true;
  }
  return backend === "buildkite";
}

/** The workspace a profile uses when its own workspace is unset. */
export function defaultWorkspaceForProfile(
  backend: string,
  platform: SandboxPlatform,
): string | undefined {
  if (!backendSupportsPlatform(backend, platform)) {
    return undefined;
  }
  switch (platform) {
    case "macos":
      return DEFAULT_MACOS_WORKSPACE;
    case "windows":
      return DEFAULT_WINDOWS_WORKSPACE;
    case "linux":
      return undefined;
  }
}

/** Placeholder for the profile form's empty workspace field. */
export function workspacePlaceholder(
  platform: string | undefined,
  backend?: string,
): string {
  if (backend === undefined || backend === "" || platform === undefined) {
    return "default";
  }
  if (platform !== "macos" && platform !== "windows") {
    return "default";
  }
  return backendSupportsPlatform(backend, platform)
    ? (defaultWorkspaceForProfile(backend, platform) ?? "default")
    : "default";
}
