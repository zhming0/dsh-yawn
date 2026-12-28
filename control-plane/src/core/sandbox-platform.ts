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

/** The path runners dial on the control plane's tunnel listener. */
export const CONTROL_PLANE_TUNNEL_PATH = "/tunnel";

/** The tunnel URL Docker runners dial by default on the control-plane host. */
export function dockerControlPlaneUrl(tunnelPort: number): string {
  return `ws://host.docker.internal:${tunnelPort}${CONTROL_PLANE_TUNNEL_PATH}`;
}

/**
 * The tunnel URL for a control plane opened at this web origin. A deployment
 * that routes `/tunnel` on the same host as the Web UI uses this for runners
 * outside the host; unusual layouts override it on the profile.
 */
export function tunnelUrlForWebOrigin(origin: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return undefined;
  }
  const protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${parsed.host}${CONTROL_PLANE_TUNNEL_PATH}`;
}

/**
 * The profile form's default for a profile that does not set a control-plane
 * URL: Docker reaches the host tunnel by its mapped hostname, while Buildkite
 * runners reach the tunnel through the same host users opened the Web UI at.
 * The field stays editable, so a deployment with another route overrides it.
 */
export function defaultControlPlaneUrl(
  backend: string,
  tunnelPort: number,
  webOrigin: string | undefined,
): string | undefined {
  if (backend === "docker") {
    return dockerControlPlaneUrl(tunnelPort);
  }
  if (backend === "buildkite" && webOrigin !== undefined) {
    return tunnelUrlForWebOrigin(webOrigin);
  }
  return undefined;
}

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
