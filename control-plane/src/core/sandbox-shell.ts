import type { SandboxPlatform } from "./types.js";

export interface SandboxShellOptions {
  /** Use the platform's login shell flags when the command needs the profile. */
  login?: boolean;
}

const WINDOWS_UTF8_PREAMBLE =
  "[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false; " +
  "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false; " +
  "$OutputEncoding = New-Object System.Text.UTF8Encoding $false; ";

/**
 * Build the argv that runs one script inside a sandbox on the given platform.
 * Linux and macOS share bash today; a native Windows platform will select
 * PowerShell here instead of changing every caller.
 */
export function sandboxShellArgv(
  platform: SandboxPlatform,
  script: string,
  options: SandboxShellOptions = {},
): string[] {
  switch (platform) {
    case "linux":
    case "macos":
      return ["/bin/bash", options.login === true ? "-lc" : "-c", script];
    case "windows":
      return [
        "powershell.exe",
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        WINDOWS_UTF8_PREAMBLE + script,
      ];
  }
}
