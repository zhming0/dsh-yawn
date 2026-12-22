import { JsonStateFile } from "../core/atomic-file.js";
import { isObject, isRecord } from "../core/validation.js";

import type { BuildkiteProfile } from "../core/types.js";

const API_URL = "https://api.buildkite.com/v2";

export interface BuildkiteIdentity {
  organizationId: string;
  pipelineId: string;
}

interface IdentityFile {
  version: 1;
  profiles: Record<string, BuildkiteIdentity>;
}

export interface BuildkiteIdentityResolverOptions {
  /** JSON state file holding IDs resolved from earlier runs. */
  path: string;
  /** Resolve the profile's Buildkite API token. */
  token: (profile: BuildkiteProfile) => Promise<string>;
  fetch?: typeof fetch;
}

/**
 * Resolves a Buildkite profile's immutable organization and pipeline UUIDs
 * when its configuration leaves either unset. Results are cached on disk by
 * organization and pipeline slug, so a later slug rename or reuse cannot
 * silently redirect an existing profile to a different pipeline.
 */
export class BuildkiteIdentityResolver {
  private readonly file: JsonStateFile<IdentityFile>;
  private readonly fetchImpl: typeof fetch;
  private state: IdentityFile = { version: 1, profiles: {} };
  private ready: Promise<void> | undefined;
  private readonly pending = new Map<string, Promise<BuildkiteIdentity>>();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly options: BuildkiteIdentityResolverOptions) {
    this.file = new JsonStateFile(options.path, parseIdentityFile, () => ({
      version: 1,
      profiles: {},
    }));
    this.fetchImpl = options.fetch ?? fetch;
  }

  initialize(): Promise<void> {
    this.ready ??= this.file.initialize().then((state) => {
      this.state = state;
    });
    return this.ready;
  }

  async resolve(profile: BuildkiteProfile): Promise<BuildkiteIdentity> {
    const explicitOrganization = profile.organizationId?.trim() ?? "";
    const explicitPipeline = profile.pipelineId?.trim() ?? "";
    if (explicitOrganization !== "" && explicitPipeline !== "") {
      return {
        organizationId: explicitOrganization,
        pipelineId: explicitPipeline,
      };
    }
    if (explicitOrganization === "" && explicitPipeline === "") {
      await this.initialize();
      const key = profileKey(profile);
      const cached = this.state.profiles[key];
      if (cached !== undefined) {
        return cached;
      }
      const inFlight = this.pending.get(key);
      if (inFlight !== undefined) {
        return inFlight;
      }
      const pending = this.fetchIdentity(profile, "", "")
        .then(async (identity) => {
          await this.persist(key, identity);
          return identity;
        })
        .finally(() => {
          this.pending.delete(key);
        });
      this.pending.set(key, pending);
      return pending;
    }
    await this.initialize();
    const key = partialKey(profile, explicitOrganization, explicitPipeline);
    const cached = this.state.profiles[key];
    if (cached !== undefined) {
      return cached;
    }
    const inFlight = this.pending.get(key);
    if (inFlight !== undefined) {
      return inFlight;
    }
    const pending = this.fetchIdentity(
      profile,
      explicitOrganization,
      explicitPipeline,
    )
      .then(async (identity) => {
        await this.persist(key, identity);
        return identity;
      })
      .finally(() => {
        this.pending.delete(key);
      });
    this.pending.set(key, pending);
    return pending;
  }

  /**
   * Fail before creating a build when the configured slug now points at a
   * different pipeline than the identity resolved and persisted for it.
   */
  async ensureBuildTarget(profile: BuildkiteProfile): Promise<void> {
    const pinned = await this.resolve(profile);
    const live = await this.fetchIdentity(profile, "", "");
    if (
      live.organizationId !== pinned.organizationId ||
      live.pipelineId !== pinned.pipelineId
    ) {
      throw new Error(
        `Buildkite profile ${profile.name} pins organization ${pinned.organizationId} and pipeline ${pinned.pipelineId}, but ${profile.organization}/${profile.pipeline} currently resolves to organization ${live.organizationId} and pipeline ${live.pipelineId}; refusing to create a build`,
      );
    }
  }

  private persist(key: string, identity: BuildkiteIdentity): Promise<void> {
    const operation = this.writeChain.then(async () => {
      const next: IdentityFile = {
        version: 1,
        profiles: { ...this.state.profiles, [key]: identity },
      };
      await this.file.write(next);
      this.state = next;
    });
    this.writeChain = operation.catch(() => undefined);
    return operation;
  }

  private async fetchIdentity(
    profile: BuildkiteProfile,
    explicitOrganization: string,
    explicitPipeline: string,
  ): Promise<BuildkiteIdentity> {
    const token = await this.options.token(profile);
    const headers = {
      authorization: `Bearer ${token}`,
      accept: "application/json",
    };
    const organization = encodeURIComponent(profile.organization);
    const pipeline = encodeURIComponent(profile.pipeline);
    const organizationId =
      explicitOrganization !== ""
        ? Promise.resolve(explicitOrganization)
        : this.get<{ id?: unknown }>(
            `/organizations/${organization}`,
            headers,
          ).then((body) => requireId(body.id, "organization"));
    const pipelineId =
      explicitPipeline !== ""
        ? Promise.resolve(explicitPipeline)
        : this.get<{ id?: unknown }>(
            `/organizations/${organization}/pipelines/${pipeline}`,
            headers,
          ).then((body) => requireId(body.id, "pipeline"));
    const [resolvedOrganization, resolvedPipeline] = await Promise.all([
      organizationId,
      pipelineId,
    ]);
    return {
      organizationId: resolvedOrganization,
      pipelineId: resolvedPipeline,
    };
  }

  private async get<T>(
    path: string,
    headers: Record<string, string>,
  ): Promise<T> {
    const response = await this.fetchImpl(`${API_URL}${path}`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(
        `Buildkite API ${path} answered ${response.status} ${response.statusText}`.trim(),
      );
    }
    return (await response.json()) as T;
  }
}

function profileKey(profile: BuildkiteProfile): string {
  return JSON.stringify([profile.organization, profile.pipeline]);
}

function partialKey(
  profile: BuildkiteProfile,
  organizationId: string,
  pipelineId: string,
): string {
  return `partial:${JSON.stringify([
    profile.organization,
    profile.pipeline,
    organizationId,
    pipelineId,
  ])}`;
}

function requireId(value: unknown, kind: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Buildkite API returned no ${kind} UUID`);
  }
  return value.trim();
}

function parseIdentityFile(value: unknown): IdentityFile {
  if (!isObject(value) || value.version !== 1 || !isRecord(value.profiles)) {
    throw new Error("Buildkite identity file has an unsupported format");
  }
  const profiles: Record<string, BuildkiteIdentity> = {};
  for (const [key, entry] of Object.entries(value.profiles)) {
    if (
      !isObject(entry) ||
      typeof entry.organizationId !== "string" ||
      typeof entry.pipelineId !== "string"
    ) {
      throw new Error("Buildkite identity file has an unsupported format");
    }
    profiles[key] = {
      organizationId: entry.organizationId,
      pipelineId: entry.pipelineId,
    };
  }
  return { version: 1, profiles };
}
