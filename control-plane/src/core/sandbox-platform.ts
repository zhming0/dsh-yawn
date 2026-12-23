import type { SandboxPlatform } from "./types.js";

/** The platforms a profile can select, in display order. */
export const SANDBOX_PLATFORMS: readonly SandboxPlatform[] = ["linux", "macos"];

export interface SandboxPlatformOption {
  value: "" | SandboxPlatform;
  label: string;
}

/** The profile form's platform choices; blank inherits Linux. */
export const SANDBOX_PLATFORM_OPTIONS: readonly SandboxPlatformOption[] = [
  { value: "", label: "Default (Linux)" },
  { value: "linux", label: "Linux" },
  { value: "macos", label: "macOS" },
];

export const DEFAULT_WORKSPACE = "/workspace/repository";
export const DEFAULT_MACOS_WORKSPACE = "/tmp/dsh-yawn/repository";

/** Whether a backend can run a profile on the given platform. */
export function backendSupportsPlatform(
  backend: string,
  platform: SandboxPlatform,
): boolean {
  if (platform === "linux") {
    return true;
  }
  if (platform === "macos") {
    return backend === "buildkite";
  }
  return false;
}

/** The workspace a profile uses when its own workspace is unset. */
export function defaultWorkspaceForProfile(
  backend: string,
  platform: SandboxPlatform,
): string | undefined {
  return backendSupportsPlatform(backend, "macos") && platform === "macos"
    ? DEFAULT_MACOS_WORKSPACE
    : undefined;
}

/** Placeholder for the profile form's empty workspace field. */
export function workspacePlaceholder(
  platform: string | undefined,
  backend?: string,
): string {
  return platform === "macos" &&
    backend !== undefined &&
    backendSupportsPlatform(backend, "macos")
    ? DEFAULT_MACOS_WORKSPACE
    : "default";
}
