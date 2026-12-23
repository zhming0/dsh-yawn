import { isAbsolute, relative, sep } from "node:path";

import { isSandboxRoot, sandboxPathOps } from "../core/sandbox-paths.js";
import type { SandboxPlatform } from "../core/types.js";

/**
 * The two path frames a sandbox call translates between: the session workspace
 * callers speak, and the sandbox workspace the same directory has inside the
 * sandbox.
 */
export interface PathFrames {
  readonly sessionWorkspace: string | undefined;
  readonly sandboxWorkspace: string;
  readonly platform?: SandboxPlatform;
}

/**
 * Translate a path from the dsh session workspace to the matching path inside
 * its sandbox. Paths already inside the sandbox or outside the session
 * workspace are unchanged.
 */
export function pathInSandbox(
  path: string,
  sessionWorkspace: string | undefined,
  sandboxWorkspace: string,
  platform: SandboxPlatform = "linux",
): string {
  if (
    sessionWorkspace === undefined ||
    !isAbsolute(path) ||
    isInsideSandboxWorkspace(path, sandboxWorkspace, platform)
  ) {
    return path;
  }

  const childPath = relative(sessionWorkspace, path);
  if (childPath === "") {
    return sandboxWorkspace;
  }
  if (
    childPath === ".." ||
    childPath.startsWith(`..${sep}`) ||
    isAbsolute(childPath)
  ) {
    return path;
  }

  const paths = sandboxPathOps(platform);
  return paths.join(sandboxWorkspace, ...childPath.split(sep));
}

export function isInsideSandboxWorkspace(
  path: string,
  sandboxWorkspace: string,
  platform: SandboxPlatform = "linux",
): boolean {
  if (isSandboxRoot(sandboxWorkspace, platform)) {
    return false;
  }
  const paths = sandboxPathOps(platform);
  if (!paths.isAbsolute(path)) {
    return false;
  }
  const childPath = paths.relative(sandboxWorkspace, path);
  return (
    childPath === "" ||
    (childPath !== ".." &&
      !childPath.startsWith(`..${paths.sep}`) &&
      !paths.isAbsolute(childPath))
  );
}
