import { createRemoteJWKSet, jwtVerify } from "jose";

import type { BuildkiteProfile, SandboxProfile } from "../core/types.js";
import type { TunnelAuthenticator } from "../core/tunnel-auth.js";
import type { BuildkiteIdentity } from "./buildkite-identity.js";

/** Buildkite signs every job OIDC token with this issuer. */
export const BUILDKITE_OIDC_ISSUER = "https://agent.buildkite.com";
/** Buildkite publishes the signing keys at this JWKS endpoint. */
export const BUILDKITE_OIDC_JWKS_URL =
  "https://agent.buildkite.com/.well-known/jwks";

export type BuildkiteJwtVerifier = (
  token: string,
) => Promise<Record<string, unknown>>;

export type BuildkiteIdentityLookup = (
  profile: BuildkiteProfile,
) => Promise<BuildkiteIdentity>;

/**
 * Verifies Buildkite job OIDC tokens presented by runners on the tunnel
 * handshake. A token is accepted only when Buildkite signed it and its
 * audience, organization ID and slug, and pipeline ID and slug match a
 * configured Buildkite profile.
 */
export class BuildkiteOidcVerifier implements TunnelAuthenticator {
  private readonly verifyJwt: BuildkiteJwtVerifier;

  constructor(
    private readonly profiles: () => Record<string, SandboxProfile>,
    verifyJwt: BuildkiteJwtVerifier = defaultBuildkiteJwtVerifier(),
    private readonly resolveIdentity: BuildkiteIdentityLookup = explicitIdentity,
  ) {
    this.verifyJwt = verifyJwt;
  }

  async verify(token: string): Promise<boolean> {
    if (token.split(".").length !== 3) {
      return false;
    }
    if (
      !Object.values(this.profiles()).some(
        (profile) => profile.backend === "buildkite",
      )
    ) {
      return false;
    }
    let claims: Record<string, unknown>;
    try {
      claims = await this.verifyJwt(token);
    } catch {
      return false;
    }
    const identity = claimIdentity(claims);
    if (identity === undefined) {
      return false;
    }
    for (const profile of Object.values(this.profiles())) {
      if (!profileMatches(profile, identity)) {
        continue;
      }
      let resolved: BuildkiteIdentity;
      try {
        resolved = await this.resolveIdentity(profile);
      } catch {
        continue;
      }
      if (
        resolved.organizationId !== identity.organizationId ||
        resolved.pipelineId !== identity.pipelineId
      ) {
        continue;
      }
      const current = Object.values(this.profiles()).find(
        (entry) => entry.name === profile.name && entry.backend === "buildkite",
      );
      if (
        current === undefined ||
        !profileMatches(current, identity) ||
        current.organizationId !== profile.organizationId ||
        current.pipelineId !== profile.pipelineId
      ) {
        continue;
      }
      return true;
    }
    return false;
  }
}

async function explicitIdentity(
  profile: BuildkiteProfile,
): Promise<BuildkiteIdentity> {
  return {
    organizationId: profile.organizationId ?? "",
    pipelineId: profile.pipelineId ?? "",
  };
}

function defaultBuildkiteJwtVerifier(): BuildkiteJwtVerifier {
  const jwks = createRemoteJWKSet(new URL(BUILDKITE_OIDC_JWKS_URL), {
    timeoutDuration: 5_000,
    cooldownDuration: 30_000,
    cacheMaxAge: 10 * 60_000,
  });
  return async (token) => {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: BUILDKITE_OIDC_ISSUER,
      algorithms: ["RS256"],
      clockTolerance: 60,
    });
    return payload;
  };
}

/** Whether a job token's claims belong to one of the configured Buildkite profiles. */
export function allowedByProfiles(
  claims: Record<string, unknown>,
  profiles: readonly SandboxProfile[],
): boolean {
  const identity = claimIdentity(claims);
  if (identity === undefined) {
    return false;
  }
  return profiles.some(
    (profile) =>
      profileMatches(profile, identity) &&
      profile.organizationId === identity.organizationId &&
      profile.pipelineId === identity.pipelineId,
  );
}

interface ClaimIdentity {
  audiences: string[];
  organizationSlug: string;
  pipelineSlug: string;
  organizationId: string;
  pipelineId: string;
}

function claimIdentity(
  claims: Record<string, unknown>,
): ClaimIdentity | undefined {
  const audiences = claimAudiences(claims.aud);
  const organizationSlug = claims.organization_slug;
  const pipelineSlug = claims.pipeline_slug;
  const organizationId = claims.organization_id;
  const pipelineId = claims.pipeline_id;
  if (
    audiences.length === 0 ||
    typeof organizationSlug !== "string" ||
    typeof pipelineSlug !== "string" ||
    typeof organizationId !== "string" ||
    typeof pipelineId !== "string"
  ) {
    return undefined;
  }
  return {
    audiences,
    organizationSlug,
    pipelineSlug,
    organizationId,
    pipelineId,
  };
}

function profileMatches(
  profile: SandboxProfile,
  identity: ClaimIdentity,
): profile is BuildkiteProfile {
  return (
    profile.backend === "buildkite" &&
    identity.audiences.includes(profile.controlPlaneUrl) &&
    profile.organization === identity.organizationSlug &&
    profile.pipeline === identity.pipelineSlug
  );
}

function claimAudiences(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  return [];
}
