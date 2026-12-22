import type { Context } from "@deepseek-ai/cordis";

import type { Checkpoint } from "../sandbox/checkpoint.js";

export type BackendReference = Record<string, unknown>;
export type SandboxPlatform = "linux" | "macos";

/** The agentPresets fields this package reads; dsh owns the service surface. */
export interface AgentPresetsLike {
  /** The preset a live agent runs, or undefined when it runs none. */
  composedPreset(ctx: Context): string | undefined;
}

/** The defined string entries of a subprocess environment. */
export function definedEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env ?? {}).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

/**
 * One operator-defined way to run a sandbox: a backend and everything that
 * backend needs, fully resolved. A profile is self-contained, so two profiles
 * on the same backend may point at different clusters or Docker hosts.
 */
export type SandboxProfile = DockerProfile | KasProfile | BuildkiteProfile;

export interface DockerProfile {
  name: string;
  backend: "docker";
  /** Runner image; its size limits are whatever Docker gives a container. */
  image: string;
  binary?: string;
  /** Sandbox workspace path; unset uses the top-level workspace default. */
  workspace?: string;
  /** Environment reported to the model; unset means Linux. */
  platform?: SandboxPlatform;
  /** The tunnel endpoint runners dial, such as ws://host.docker.internal:8081/tunnel. */
  controlPlaneUrl: string;
  /** Idle delay before hibernating; unset uses the top-level idleMs. */
  idleMs?: number;
}

export interface KasProfile {
  name: string;
  backend: "kas";
  namespace: string;
  /** Warm pool to claim from; its template fixes the pod resources. */
  warmPool: string;
  /** Sandbox workspace path; unset uses the top-level workspace default. */
  workspace?: string;
  /** Environment reported to the model; unset means Linux. */
  platform?: SandboxPlatform;
  readyTimeoutMs: number;
  kubeconfig?: string;
  /** Idle delay before hibernating; unset uses the top-level idleMs. */
  idleMs?: number;
}

export interface BuildkiteProfile {
  name: string;
  backend: "buildkite";
  organization: string;
  /** Immutable organization UUID; resolved from the API when unset. */
  organizationId?: string;
  /** Pipeline whose single job runs the runner; one build is one sandbox. */
  pipeline: string;
  /** Immutable pipeline UUID; resolved from the API when unset. */
  pipelineId?: string;
  /** Runner image the job should run; passed to the build as DSH_YAWN_RUNNER_IMAGE. */
  image: string;
  /** Sandbox workspace path; unset uses the top-level workspace default. */
  workspace?: string;
  /** Environment reported to the model; unset means Linux. */
  platform?: SandboxPlatform;
  /** The tunnel endpoint runners dial; Buildkite agents are never local. */
  controlPlaneUrl: string;
  readyTimeoutMs: number;
  /** Idle delay before hibernating; unset uses the top-level idleMs. */
  idleMs?: number;
  /**
   * Credential reference holding the API token. Unset uses the name derived
   * from the profile, so a rename can keep pointing at the old reference.
   */
  tokenCredential?: string;
}

/**
 * Whether this backend provisions the sandbox from a runner image. Docker and
 * Buildkite name one; Kubernetes takes the image from the warm pool's pod
 * template, so a profile that answers true is also one whose `image` may be
 * shown to a user.
 */
export function provisionsFromImage(
  profile: SandboxProfile,
): profile is DockerProfile | BuildkiteProfile {
  return "image" in profile;
}

export interface SandboxSpec {
  sessionId: string;
  /** Empty for a session in the Scratch Workspace, which has no repository. */
  repositoryUrl: string;
}

export interface SandboxHandle {
  sandboxId: string;
  reference: BackendReference;
}

export interface BackendCapabilities {
  supportsHibernate: boolean;
  /**
   * Declared only by a backend that hibernates: whether waking returns the
   * machine that stopped (Docker starts the container it stopped) or builds a
   * new one around the surviving workspace (Kubernetes recreates the pod). A
   * backend that cannot hibernate never wakes from one, so it leaves this out.
   * A hibernating backend that leaves it out is read as `false`, the
   * cautious answer.
   */
  wakeKeepsFilesystem?: boolean;
}

export class SandboxNotFoundError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SandboxNotFoundError";
  }
}

/**
 * The session has no sandbox yet: only its first prompt starts one. A browser
 * read must not provision a sandbox, so it answers with this instead. The
 * filesystem keeps the message, which tells the user what to do, rather than
 * reporting the sandbox as unavailable.
 */
export class SandboxNotStartedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SandboxNotStartedError";
  }
}

/**
 * A backend owns sandbox acquisition and lifecycle, not transport: runners
 * dial the host tunnel themselves, so there is no connect() here.
 */
export interface SandboxBackend {
  readonly name: string;
  readonly capabilities: BackendCapabilities;
  provision(spec: SandboxSpec): Promise<SandboxHandle>;
  hibernate(reference: BackendReference): Promise<void>;
  wake(reference: BackendReference): Promise<SandboxHandle>;
  destroy(reference: BackendReference): Promise<void>;
  expireAt(reference: BackendReference, deadline: Date): Promise<void>;
  health(reference: BackendReference): Promise<boolean>;
  /**
   * Work to start as soon as the backend is created, before any session. The
   * Kubernetes backend stores the runner token here so the warm pool's pods
   * can start. A failure is only logged: the backend retries before a
   * session needs it.
   */
  prepare?(): Promise<void>;
}

interface SessionRecordBase {
  sessionId: string;
  backend: string;
  /** Profile the sandbox was provisioned with. */
  profile: string;
  /**
   * Sandbox workspace resolved when this sandbox was provisioned. Optional on
   * older records, which fall back to the profile's workspace or the host's
   * default workspace.
   */
  workspace?: string;
  /**
   * Sandbox platform resolved when this sandbox was provisioned. Optional on
   * older records, which fall back to the profile matching their backend.
   */
  platform?: SandboxPlatform;
  /**
   * The repository cloned into the sandbox workspace. Empty for a session in
   * the Scratch Workspace: its workspace starts empty, it gets global secrets
   * and instructions only, and a checkpoint carries only its artifacts folder.
   */
  repositoryUrl: string;
  /**
   * When the current sandbox incarnation was provisioned, as opposed to
   * `updatedAt`, which every transition rewrites. A wake keeps it, because a
   * wake returns the same machine; a restore from a checkpoint resets it,
   * because that provisioned a fresh one.
   */
  createdAt: string;
  updatedAt: string;
}

/** A live sandbox. */
export interface RunningRecord extends SessionRecordBase {
  state: "running";
  sandboxId: string;
  reference: BackendReference;
}

/** A suspended sandbox that the backend keeps until `expiresAt`. */
export interface HibernatedRecord extends SessionRecordBase {
  state: "hibernated";
  sandboxId: string;
  reference: BackendReference;
  expiresAt: string;
}

/**
 * No sandbox exists: the backend could not hibernate, so the work was saved
 * as a git bundle on the host (or, without a repository, only the artifacts
 * folder) and the sandbox destroyed. The next turn provisions a fresh one and
 * restores it, until `expiresAt`.
 */
export interface CheckpointedRecord extends SessionRecordBase {
  state: "checkpointed";
  checkpoint: Checkpoint;
  expiresAt: string;
}

export type SessionRecord =
  | RunningRecord
  | HibernatedRecord
  | CheckpointedRecord;

/** Whether the session's sandbox holds a clone; false in the Scratch Workspace. */
export function hasRepository(record: { repositoryUrl: string }): boolean {
  return record.repositoryUrl !== "";
}

/** Normalize a runner exit event's signal string into a Node-style outcome. */
export function exitOutcome(exit: { exitCode: number; signal: string }): {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
} {
  return exit.signal === ""
    ? { exitCode: exit.exitCode, signal: null }
    : { exitCode: null, signal: exit.signal as NodeJS.Signals };
}
