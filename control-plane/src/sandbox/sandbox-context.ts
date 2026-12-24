/**
 * Sandbox truth for the model-facing system prompt.
 *
 * Sandboxed sessions work entirely in sandbox paths, but dsh's prompt
 * variables describe the host: `cwd` is a bookkeeping anchor that does not
 * exist inside the sandbox. This module:
 *
 * 1. shadows the `cwd` prompt variable with the sandbox workspace, so any
 *    prompt text that renders it names a path the model's tools actually
 *    resolve (dsh's own "Current working directory" line does not use the
 *    variable; `working-directory.ts` keeps that one in sandbox paths); and
 * 2. contributes a short environment section stating where tools run.
 *
 * dsh's host-only prompt text — the implementation checkout and the Web GUI
 * URL — comes from its `harness-dev-context` row, which the bundle patch
 * disables, so there is nothing here to remove.
 *
 * @module @zhming0/dsh-yawn/sandbox-context
 */

import { dirname } from "node:path";

import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";

import { artifactsDirectory } from "./artifacts.js";
import { platformCopy } from "./platform-copy.js";
import { AgentScopes } from "../tools/agent-scopes.js";
import type { BackendCapabilities, SandboxPlatform } from "../core/types.js";

/** Name of the environment section this module contributes. */
export const SANDBOX_ENVIRONMENT_SECTION = "environment:sandbox";

/**
 * The sentences both environment sections share. One carries the "this page
 * means the GUI" mapping from the Web GUI paragraph of dsh's disabled
 * `harness-dev-context` row: that mapping stays true for a sandboxed session
 * even though the GUI URL is unreachable from it.
 */
const HOST_SENTENCES =
  'There is no DeepSeek Harness source checkout inside the sandbox; the DeepSeek Harness web UI runs on the host machine and is unreachable from here. When the user says "this page", "this GUI", or "this app", they mean that web UI. {{preview}}';

/**
 * Build the environment section for a platform and whether the session has a
 * repository. Platform wording supplies the hook name and tool guidance; the
 * surrounding structure is shared.
 */
export function sandboxEnvironmentPrompt(
  platform: SandboxPlatform,
  withRepository: boolean,
): string {
  const copy = platformCopy(platform);
  return [
    withRepository
      ? "You are working inside an isolated sandbox: file and shell tools resolve paths inside this sandbox, and the repository checkout is at {{cwd}}."
      : "You are working inside an isolated sandbox: file and shell tools resolve paths inside this sandbox, and your working directory, {{cwd}}, started empty.",
    HOST_SENTENCES,
    withRepository ? "{{workspace_retention}}" : "{{workdir_retention}}",
    withRepository
      ? copy.repositoryToolSentence
      : copy.noRepositoryToolSentence,
    withRepository
      ? "Anything the user should keep but that does not belong in the repository — screenshots, recordings, reports — goes in {{artifacts}}, which always comes back."
      : "Anything the user should keep — screenshots, recordings, reports — goes in {{artifacts}}, which always comes back.",
  ].join(" ");
}

export const SANDBOX_ENVIRONMENT_PROMPT = sandboxEnvironmentPrompt(
  "linux",
  true,
);
export const NO_REPOSITORY_ENVIRONMENT_PROMPT = sandboxEnvironmentPrompt(
  "linux",
  false,
);

/**
 * What the model is told happens to the repository and its setup hook across
 * a sleep, according to what the backend actually keeps.
 */
function repositoryRetention(
  capabilities: BackendCapabilities | undefined,
  workspaceRoot: string,
  platform: SandboxPlatform,
): string {
  const hook = platformCopy(platform).setupHook;
  if (capabilities === undefined) {
    return `A sleep may replace this machine and run the repository's setup hook, \`${hook}\`, again, so what the repository installs is back.`;
  }
  if (!capabilities.supportsHibernate) {
    return `When a sleep releases this machine, the next machine receives the repository's Git work and the artifacts folder, and the repository's setup hook, \`${hook}\`, runs on it; files outside the repository and artifacts folder do not survive.`;
  }
  if (capabilities.wakeKeepsFilesystem === true) {
    return `A sleep keeps this machine's files; the repository's setup hook, \`${hook}\`, runs again when a new machine is built.`;
  }
  return `When a sleep rebuilds the machine, the new machine starts with what is under ${workspaceRoot} and the repository's setup hook, \`${hook}\`, runs again on it, so what the repository installs is back.`;
}

/**
 * What a session without a repository is told a sleep keeps of its working
 * directory, decided by the backend capabilities like `toolRetention`.
 */
function workdirRetention(
  capabilities: BackendCapabilities | undefined,
  workspaceRoot: string,
): string {
  if (capabilities === undefined) {
    return "A sleep may not keep your working directory.";
  }
  if (!capabilities.supportsHibernate) {
    return "A sleep replaces this machine and does not keep your working directory.";
  }
  return capabilities.wakeKeepsFilesystem === true
    ? "A sleep keeps your working directory: this sandbox stops and comes back with its files."
    : `When a sleep rebuilds the machine, the new machine starts with what is under ${workspaceRoot}, your working directory included.`;
}

/**
 * What the model is told about tools it installs under $HOME. The backend
 * capabilities decide it, so a session is not told its tools may vanish on a
 * backend that keeps them, or that they stay on one that rebuilds the
 * machine. The mechanisms behind the answer stay out of the prompt.
 */
function toolRetention(
  capabilities: BackendCapabilities | undefined,
  workspaceRoot: string,
): string {
  if (capabilities === undefined) {
    return "A sleep may not keep them, so reinstall what you need.";
  }
  if (!capabilities.supportsHibernate) {
    return "A sleep does not keep them, so reinstall what you need.";
  }
  return capabilities.wakeKeepsFilesystem === true
    ? "A sleep keeps them: this sandbox stops and comes back with its files."
    : `A sleep keeps them: files under ${workspaceRoot} come back with the new machine.`;
}

/** The systemPrompt surface this module needs, structural for testing. */
interface SystemPromptLike {
  getSectionOrder(name: string): number;
  section(section: {
    name: string;
    order: number;
    text: string | (() => string);
  }): unknown;
  variable(
    name: string,
    provider: (context: unknown) => string | undefined,
  ): unknown;
}

/**
 * Register the environment section and its variables on one agent's system
 * prompt scope: the sandbox `cwd` (shadowing the loop-supplied host cwd), the
 * artifacts folder beside it, and what this backend keeps across a sleep. The
 * providers resolve on each assembly, so a profile chosen after the agent
 * exists is reflected. The section text is fixed here: whether the session
 * has a repository follows from its cwd, which never changes.
 */
export function installSandboxContext(
  systemPrompt: SystemPromptLike,
  workspace: () => string,
  capabilities: () => BackendCapabilities | undefined,
  previewOrigin: () => string | undefined,
  withRepository = true,
  workspaceRoot: () => string = () => dirname(workspace()),
  platform: () => SandboxPlatform | undefined = () => "linux",
): void {
  systemPrompt.section({
    name: SANDBOX_ENVIRONMENT_SECTION,
    order: systemPrompt.getSectionOrder("DEPLOYMENT_PERSONA_PREFIX"),
    text: () => sandboxEnvironmentPrompt(platform() ?? "linux", withRepository),
  });
  systemPrompt.variable("cwd", () => workspace());
  systemPrompt.variable("workspace_root", () => workspaceRoot());
  systemPrompt.variable("artifacts", () =>
    artifactsDirectory(workspace(), platform() ?? "linux"),
  );
  systemPrompt.variable("workspace_retention", () =>
    repositoryRetention(capabilities(), workspaceRoot(), platform() ?? "linux"),
  );
  systemPrompt.variable("tool_retention", () =>
    toolRetention(capabilities(), workspaceRoot()),
  );
  if (!withRepository) {
    systemPrompt.variable("workdir_retention", () =>
      workdirRetention(capabilities(), workspaceRoot()),
    );
  }
  systemPrompt.variable("preview", () => previewSentence(previewOrigin()));
}

/**
 * The previews sentence, expanded per assembly. Without an origin — previews
 * unconfigured, or no sandbox yet — it is empty, so the prompt never promises
 * an address it cannot name.
 */
function previewSentence(origin: string | undefined): string {
  if (origin === undefined) {
    return "";
  }
  return `HTTP servers you leave running on a sandbox port are served to the user's browser at ${origin}, with PORT replaced by the port the server listens on: start such servers detached so they outlive the command, and give the user that address to open.`;
}

export const name = "sandbox-context";
export const inject = ["sandboxManager", "agents"];

export function apply(ctx: Context): void {
  const prompts = new AgentScopes("sandbox-context", (message) =>
    ctx.logger.warn(message),
  );
  const installPrompt = (agent: Agent): void => {
    prompts.install(agent, () =>
      agent.ctx.inject(["systemPrompt"], (scope) => {
        installSandboxContext(
          scope.systemPrompt,
          () => ctx.sandboxManager.workspaceForAgent(agent),
          () => ctx.sandboxManager.sandboxCapabilitiesFor(agent),
          () => ctx.sandboxManager.previewOriginFor(agent),
          !ctx.sandboxManager.inScratchWorkspace(agent),
          () => ctx.sandboxManager.retentionRootForAgent(agent),
          () => ctx.sandboxManager.platformForAgent(agent),
        );
      }),
    );
  };
  for (const agent of ctx.agents.list()) {
    installPrompt(agent);
  }
  ctx.on("agent/created", ({ agent }) => {
    installPrompt(agent);
    return undefined;
  });
  ctx.on("agent/disposed", ({ agent }) => {
    prompts.dispose(agent);
  });
  ctx.effect(
    () => async () => {
      await prompts.disposeAll();
    },
    "sandbox-context: disposal",
  );
}
