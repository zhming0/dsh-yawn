import type { SandboxPlatform } from "../core/types.js";

/**
 * Platform-facing words shared by model prompts and lifecycle notices: the
 * setup hook name, temporary-file wording, and tool-install guidance. The
 * templates that compose these into full sentences live with their owners
 * (`sandbox-context.ts` and `sandbox-notices.ts`).
 */
export interface SandboxPlatformCopy {
  readonly setupHook: string;
  readonly tempDirectory: string;
  readonly repositoryToolSentence: string;
  readonly noRepositoryToolSentence: string;
}

const LINUX_TOOL_SENTENCE =
  "The sandbox user has passwordless sudo, so system package managers can install software, but what you install yourself outside $HOME lasts only as long as this machine. Prefer the preinstalled managers for project tools: `mise use -g` for toolchains, `uv tool install` for Python tools, and `npm install -g` for Node tools. Those write under $HOME. {{tool_retention}}";

const MACOS_TOOL_SENTENCE =
  "This sandbox runs natively on macOS. Do not assume passwordless sudo or the Linux runner image's preinstalled package managers; install project tools through the repository's `.agents/setup` hook or under `$HOME` (or a Git-ignored directory) rather than into tracked workspace files. {{tool_retention}}";
const MACOS_NO_REPOSITORY_TOOL_SENTENCE =
  "This sandbox runs natively on macOS. Do not assume passwordless sudo or the Linux runner image's preinstalled package managers; install project tools under `$HOME` or into your working directory. {{tool_retention}}";

const WINDOWS_TOOL_SENTENCE =
  "This sandbox runs natively on Windows. Shell commands run in Windows PowerShell, so use PowerShell syntax and native Windows paths. Do not assume Linux package managers or the Linux runner image's preinstalled tools; install project tools through the repository's `.agents/setup.ps1` hook or under `$HOME` (or a Git-ignored directory) rather than into tracked workspace files. {{tool_retention}}";
const WINDOWS_NO_REPOSITORY_TOOL_SENTENCE =
  "This sandbox runs natively on Windows. Shell commands run in Windows PowerShell, so use PowerShell syntax and native Windows paths. Do not assume Linux package managers or the Linux runner image's preinstalled tools; install project tools under `$HOME` or into your working directory. {{tool_retention}}";

const PLATFORM_COPY: Record<SandboxPlatform, SandboxPlatformCopy> = {
  linux: {
    setupHook: ".agents/setup",
    tempDirectory: "/tmp",
    repositoryToolSentence: LINUX_TOOL_SENTENCE,
    noRepositoryToolSentence: LINUX_TOOL_SENTENCE,
  },
  macos: {
    setupHook: ".agents/setup",
    tempDirectory: "/tmp",
    repositoryToolSentence: MACOS_TOOL_SENTENCE,
    noRepositoryToolSentence: MACOS_NO_REPOSITORY_TOOL_SENTENCE,
  },
  windows: {
    setupHook: ".agents/setup.ps1",
    tempDirectory: "temporary files",
    repositoryToolSentence: WINDOWS_TOOL_SENTENCE,
    noRepositoryToolSentence: WINDOWS_NO_REPOSITORY_TOOL_SENTENCE,
  },
};

export function platformCopy(platform: SandboxPlatform): SandboxPlatformCopy {
  return PLATFORM_COPY[platform];
}
