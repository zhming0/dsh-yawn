import type {
  InvocationDescriptor,
  RemoteResult,
  TypertSchema,
} from "@deepseek-ai/dsh-typert-protocol";

import { describeRemote } from "../core/typert.js";
import { isObject } from "../core/validation.js";

/** What the host knows about a session's sandbox without asking it anything. */
export interface SandboxHostFacts {
  backend: string;
  profile: string;
  /** The profile's runner image, when its backend provisions one from an image. */
  image?: string;
  /** Absent for a checkpointed session, whose sandbox was destroyed. */
  sandboxId?: string;
  state: "running" | "hibernated" | "checkpointed";
  repositoryUrl: string;
  startedAt: string;
  /** Present once the sandbox has a deletion deadline: hibernated or checkpointed. */
  expiresAt?: string;
  /**
   * The host name serving this sandbox's previews,
   * `<sandboxId>-p<port>.<domain>`, present when previews are configured and
   * the sandbox still exists. It names a host, not a URL: the browser picks
   * the scheme (its own), which keeps previews working behind any TLS
   * termination.
   */
  previewHost?: string;
}

/**
 * What the sandbox machine says about itself. Absent whenever no live runner
 * is attached, which includes every sandbox that is not running: reading a
 * status never provisions, wakes, or counts as activity, so a hibernated
 * session answers with its host facts alone.
 */
export interface SandboxLiveFacts {
  hostname: string;
  osName: string;
  kernelVersion: string;
  architecture: string;
  cpuCount: number;
  memoryTotalBytes: number;
  workspaceDiskUsedBytes: number;
  workspaceDiskTotalBytes: number;
  filesystemDiskUsedBytes: number;
  filesystemDiskTotalBytes: number;
  uptimeSeconds: number;
  /** The sandbox's listening TCP ports, the servers a session started. */
  listeningPorts: number[];
}

/**
 * The wait a live turn spends before its runner can serve it. "starting"
 * means the session has no sandbox record yet; "setup" means the record
 * exists but no runner is attached, so the sandbox is being connected and the
 * repository's `.agents/setup` is running.
 */
export type SandboxPhase = "starting" | "setup";

export interface SandboxStatusView {
  /** Absent until the sandbox has been provisioned. */
  sandbox?: SandboxHostFacts;
  live?: SandboxLiveFacts;
  /**
   * The current provisioning wait, only while a turn is live and the runner
   * cannot serve it yet. Absent once the sandbox is ready, and outside a turn
   * so a hibernated session never claims to be starting.
   */
  phase?: SandboxPhase;
  /**
   * The configured preview domain. Present — with or without a sandbox —
   * whenever previews are enabled, so the Preview tab can explain what is
   * missing before anything is provisioned.
   */
  previewDomain?: string;
  /**
   * The session's preset mounts no file or shell tool, so no sandbox is ever
   * coming for it. Present only while the session has none; the tab then says
   * so instead of promising one at the first prompt.
   */
  withoutSandbox?: boolean;
}

/** The namespace map declaration lives in remote-contributions.ts. */
export interface SandboxStatusRemote {
  getSandboxStatus(sessionId: string): Promise<RemoteResult<SandboxStatusView>>;
}

const hostFactsSchema: TypertSchema<SandboxHostFacts> = {
  parse(value: unknown): SandboxHostFacts {
    if (
      !isObject(value) ||
      typeof value.backend !== "string" ||
      typeof value.profile !== "string" ||
      !isOptionalString(value.image) ||
      !isOptionalString(value.sandboxId) ||
      (value.state !== "running" &&
        value.state !== "hibernated" &&
        value.state !== "checkpointed") ||
      typeof value.repositoryUrl !== "string" ||
      typeof value.startedAt !== "string" ||
      !isOptionalString(value.expiresAt) ||
      !isOptionalString(value.previewHost)
    ) {
      throw new TypeError("expected sandbox host facts");
    }
    return value as unknown as SandboxHostFacts;
  },
};

const liveFactsSchema: TypertSchema<SandboxLiveFacts> = {
  parse(value: unknown): SandboxLiveFacts {
    if (
      !isObject(value) ||
      typeof value.hostname !== "string" ||
      typeof value.osName !== "string" ||
      typeof value.kernelVersion !== "string" ||
      typeof value.architecture !== "string" ||
      !isNonNegativeNumber(value.cpuCount) ||
      !isNonNegativeNumber(value.memoryTotalBytes) ||
      !isNonNegativeNumber(value.workspaceDiskUsedBytes) ||
      !isNonNegativeNumber(value.workspaceDiskTotalBytes) ||
      !isNonNegativeNumber(value.filesystemDiskUsedBytes) ||
      !isNonNegativeNumber(value.filesystemDiskTotalBytes) ||
      !isNonNegativeNumber(value.uptimeSeconds) ||
      !Array.isArray(value.listeningPorts) ||
      !value.listeningPorts.every(isPort)
    ) {
      throw new TypeError("expected sandbox live facts");
    }
    return value as unknown as SandboxLiveFacts;
  },
};

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPort(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 65_535
  );
}

const viewSchema: TypertSchema<SandboxStatusView> = {
  parse(value: unknown): SandboxStatusView {
    const view = value as SandboxStatusView | null;
    if (
      !isObject(view) ||
      (view.phase !== undefined &&
        view.phase !== "starting" &&
        view.phase !== "setup") ||
      (view.previewDomain !== undefined &&
        typeof view.previewDomain !== "string") ||
      (view.withoutSandbox !== undefined &&
        typeof view.withoutSandbox !== "boolean")
    ) {
      throw new TypeError("expected a sandbox status view");
    }
    if (view.sandbox !== undefined) {
      hostFactsSchema.parse(view.sandbox);
    }
    if (view.live !== undefined) {
      liveFactsSchema.parse(view.live);
    }
    return view;
  },
};

export const sandboxStatusDescriptors: InvocationDescriptor[] = [
  describeRemote("getSandboxStatus", ["sessionId"], viewSchema),
];
