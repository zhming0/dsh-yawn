import type { TypertContribution } from "@deepseek-ai/dsh-typert-registry/types";
import type { TypertRemoteContribution } from "@deepseek-ai/dsh-typert-protocol";

import type { SandboxInstructionsRemote } from "./instructions/instructions-remote.js";
import { sandboxInstructionsDescriptors } from "./instructions/instructions-remote.js";
import type { SandboxMcpRemote } from "./mcp/mcp-remote.js";
import { sandboxMcpDescriptors } from "./mcp/mcp-remote.js";
import type { RepositoryWorkspaceRemote } from "./workspaces/repository-workspace-remote.js";
import { repositoryWorkspaceDescriptors } from "./workspaces/repository-workspace-remote.js";
import type { SandboxSettingsRemote } from "./sandbox/sandbox-settings-remote.js";
import { sandboxSettingsDescriptors } from "./sandbox/sandbox-settings-remote.js";
import type { SandboxStatusRemote } from "./sandbox/sandbox-status-remote.js";
import { sandboxStatusDescriptors } from "./sandbox/sandbox-status-remote.js";
import type { SandboxSecretsRemote } from "./credentials/secrets-remote.js";
import { sandboxSecretsDescriptors } from "./credentials/secrets-remote.js";
import type { SessionMcpRemote } from "./mcp/session-mcp-remote.js";
import { sessionMcpDescriptors } from "./mcp/session-mcp-remote.js";
import type { SessionProfileRemote } from "./sandbox/session-profile-remote.js";
import { sessionProfileDescriptors } from "./sandbox/session-profile-remote.js";

/** Everything the sandboxManager service exposes to the browser. */
type SandboxManagerRemote = RepositoryWorkspaceRemote &
  SandboxSecretsRemote &
  SandboxInstructionsRemote &
  SandboxMcpRemote &
  SessionProfileRemote &
  SessionMcpRemote &
  SandboxStatusRemote &
  SandboxSettingsRemote;

type SandboxManagerRemoteMap = {
  [K in keyof SandboxManagerRemote as `sandboxManager/${K}`]: SandboxManagerRemote[K];
};

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface TypertRemoteNamespaceMap {
    sandboxManager: SandboxManagerRemote;
  }

  // The mapped keys are the full remote surface of this package.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface TypertRemoteMap extends SandboxManagerRemoteMap {}
}

// typert accepts one contribution per package face and one remote contribution
// per package, so every browser-facing invocation this package owns must be
// registered together.
const descriptors = [
  ...repositoryWorkspaceDescriptors,
  ...sandboxSecretsDescriptors,
  ...sandboxInstructionsDescriptors,
  ...sandboxMcpDescriptors,
  ...sessionProfileDescriptors,
  ...sessionMcpDescriptors,
  ...sandboxStatusDescriptors,
  ...sandboxSettingsDescriptors,
];

export const yawnHost: TypertContribution = {
  package: "@zhming0/dsh-yawn",
  face: "host",
  schemas: [],
  invocations: descriptors,
  model: { services: [], events: [], objects: [] },
};

export const yawnRemote: TypertRemoteContribution = {
  package: "@zhming0/dsh-yawn",
  descriptors,
};
