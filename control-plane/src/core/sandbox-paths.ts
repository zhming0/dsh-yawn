import { posix, win32 } from "node:path";

import type { SandboxPlatform } from "./types.js";

/** Path operations for one platform's sandbox filesystem. */
export function sandboxPathOps(platform: SandboxPlatform): typeof posix {
  return platform === "windows" ? win32 : posix;
}

/** Remove trailing path separators, keeping the filesystem root spelling. */
export function trimSandboxTrailingSeparators(
  path: string,
  platform: SandboxPlatform,
): string {
  const ops = sandboxPathOps(platform);
  if (path === ops.parse(path).root) {
    return path;
  }
  return path.replace(platform === "windows" ? /[\\/]+$/ : /\/+$/, "");
}

/** Whether a sandbox path names the root of its filesystem or drive. */
export function isSandboxRoot(
  path: string,
  platform: SandboxPlatform,
): boolean {
  const ops = sandboxPathOps(platform);
  if (!ops.isAbsolute(path)) {
    return false;
  }
  const normalized = ops.normalize(path);
  return normalized === ops.parse(normalized).root;
}
