import { BuildkiteBackend } from "../backends/buildkite.js";
import { DockerBackend } from "../backends/docker.js";
import { KasBackend } from "../backends/kas.js";
import { resolveBuildkiteToken } from "../../credentials/buildkite-token.js";
import type {
  BuildkiteProfile,
  SandboxBackend,
  SandboxProfile,
  SessionRecord,
} from "../../core/types.js";

/**
 * The configured sandbox profiles and the backends built from them. Answers
 * "which backend owns this record" in one place: a profile that was removed,
 * or renamed onto another backend, cannot interpret the record's reference.
 */
export class ProfileRegistry {
  private backends: Map<string, SandboxBackend>;
  private profiles: Record<string, SandboxProfile>;
  /**
   * Docker backends whose profile is temporarily missing (for example while
   * an edit is invalid). They are not selectable or provisionable, but keeping
   * them lets a correction with the same backend configuration reuse the
   * instance and cancel any expiry timers it armed.
   */
  private dormant: Map<string, { identity: string; backend: SandboxBackend }>;

  constructor(
    profiles: Record<string, SandboxProfile>,
    /** Replacement backends by profile name; a missing one gets built here. */
    private readonly replacements: Record<string, SandboxBackend> | undefined,
    /** The tunnel token every runner this control plane starts receives. */
    private readonly registrationToken: string,
    /** Buildkite token resolution; defaults to the process environment. */
    private readonly buildkiteToken: (
      profile: BuildkiteProfile,
    ) => Promise<string> = (profile) =>
      resolveBuildkiteToken(profile, undefined),
    /** Resolve and pin profile UUIDs before building a sandbox. */
    private readonly buildkiteIdentity: (
      profile: BuildkiteProfile,
    ) => Promise<unknown> = async () => undefined,
  ) {
    this.profiles = profiles;
    this.backends = new Map(
      Object.entries(profiles).map(([name, profile]) => [
        name,
        replacements?.[name] ??
          createBackend(
            profile,
            registrationToken,
            buildkiteToken,
            buildkiteIdentity,
          ),
      ]),
    );
    this.dormant = new Map();
  }

  /**
   * Swap in the next resolved profiles, keeping a backend whose profile is
   * unchanged — backends hold clients and in-flight work — and building fresh
   * ones for profiles that were added or edited. Removed profiles drop out;
   * their sessions become orphaned records, as they do across a restart.
   *
   * Atomic: a profile whose backend cannot be built throws before anything is
   * swapped, so the previous set keeps serving.
   */
  update(profiles: Record<string, SandboxProfile>): void {
    const backends = new Map<string, SandboxBackend>();
    const dormant = new Map(this.dormant);
    for (const [name, profile] of Object.entries(profiles)) {
      const identity = backendIdentity(profile);
      const existing = this.backends.get(name);
      // Profiles are plain data built in a fixed field order, so JSON
      // comparison is equality; an unchanged profile keeps its backend.
      const unchanged =
        existing !== undefined &&
        this.profiles[name] !== undefined &&
        backendIdentity(this.profiles[name]) === identity;
      const parked = dormant.get(name);
      if (unchanged) {
        backends.set(name, existing);
      } else if (parked !== undefined && parked.identity === identity) {
        backends.set(name, parked.backend);
      } else {
        backends.set(
          name,
          this.replacements?.[name] ??
            createBackend(
              profile,
              this.registrationToken,
              this.buildkiteToken,
              this.buildkiteIdentity,
            ),
        );
      }
      dormant.delete(name);
    }
    for (const [name, backend] of this.backends) {
      const previous = this.profiles[name];
      if (
        profiles[name] === undefined &&
        previous !== undefined &&
        previous.backend === "docker"
      ) {
        dormant.set(name, {
          identity: backendIdentity(previous),
          backend,
        });
      }
    }
    this.profiles = profiles;
    this.backends = backends;
    this.dormant = dormant;
  }

  /** The resolved profile of one name, if it is still configured. */
  profile(name: string): SandboxProfile | undefined {
    return this.profiles[name];
  }

  /** The backend built for one profile name, if it is still configured. */
  backendOf(name: string): SandboxBackend | undefined {
    return this.backends.get(name);
  }

  /** Every built backend, for work that is not tied to one session. */
  allBackends(): SandboxBackend[] {
    return [...this.backends.values()];
  }

  /** The backend that owns a record's sandbox, or undefined when orphaned. */
  findBackend(record: SessionRecord): SandboxBackend | undefined {
    const backend = this.backends.get(record.profile);
    return backend?.name === record.backend ? backend : undefined;
  }

  /** findBackend, but a record this registry cannot serve fails loudly. */
  backendFor(record: SessionRecord): SandboxBackend {
    const backend = this.findBackend(record);
    if (backend === undefined) {
      throw new Error(orphanedRecordMessage(record));
    }
    return backend;
  }
}

/**
 * The profile fields that determine the backend instance. Manager-owned
 * workspace and platform changes do not need a new backend, and replacing one
 * would lose its expiry timers and in-flight work.
 */
function backendIdentity(profile: SandboxProfile): string {
  const { workspace: _workspace, platform: _platform, ...backend } = profile;
  return JSON.stringify(backend);
}

function createBackend(
  profile: SandboxProfile,
  registrationToken: string,
  buildkiteToken: (profile: BuildkiteProfile) => Promise<string>,
  buildkiteIdentity: (profile: BuildkiteProfile) => Promise<unknown>,
): SandboxBackend {
  if (profile.backend === "docker") {
    return new DockerBackend({
      ...backendOptions(profile),
      registrationToken,
    });
  }
  if (profile.backend === "buildkite") {
    // The token resolves per request from the host credential service or the
    // process environment. It is not a broker secret: it must never reach a
    // runner.
    return new BuildkiteBackend({
      ...backendOptions(profile),
      token: () => buildkiteToken(profile),
      ensureIdentity: () => buildkiteIdentity(profile),
    });
  }
  return new KasBackend({ ...backendOptions(profile), registrationToken });
}

/** A profile's backend options, dropping the manager-owned fields. */
function backendOptions<T extends SandboxProfile>(
  profile: T,
): Omit<T, "name" | "backend" | "workspace"> {
  const {
    name: _name,
    backend: _backend,
    workspace: _workspace,
    ...options
  } = profile;
  return options;
}

/** What an operator sees for a record whose profile this registry cannot serve. */
export function orphanedRecordMessage(record: SessionRecord): string {
  return `session ${record.sessionId} has a ${record.backend} sandbox from profile ${record.profile}, which is no longer configured on that backend`;
}

/** Internals the test suite reaches into. */
export const testing = {
  createBackend: (
    profile: SandboxProfile,
    registrationToken: string,
    buildkiteIdentity: (
      profile: BuildkiteProfile,
    ) => Promise<unknown> = async () => undefined,
  ) =>
    createBackend(
      profile,
      registrationToken,
      (p) => resolveBuildkiteToken(p, undefined),
      buildkiteIdentity,
    ),
};
