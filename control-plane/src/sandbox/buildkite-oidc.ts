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

/**
 * Verifies Buildkite job OIDC tokens presented by runners on the tunnel
 * handshake. A token is accepted only when Buildkite signed it and its
 * audience, organization ID and slug, and pipeline ID and slug match a
 * configured Buildkite profile's resolved identity.
 */
export class BuildkiteOidcVerifier implements TunnelAuthenticator {
  constructor(
    private readonly profiles: () => Record<string, SandboxProfile>,
    private readonly resolveIdentity: (
      profile: BuildkiteProfile,
    ) => Promise<BuildkiteIdentity>,
    private readonly verifyJwt: BuildkiteJwtVerifier = defaultBuildkiteJwtVerifier(),
  ) {}

  async verify(token: string): Promise<boolean> {
    if (token.split(".").length !== 3) {
      return false;
    }
    const profiles = Object.values(this.profiles());
    if (profiles.every((profile) => profile.backend !== "buildkite")) {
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
    let matched = false;
    for (const profile of profiles) {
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
        resolved.organizationId === identity.organizationId &&
        resolved.pipelineId === identity.pipelineId
      ) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      return false;
    }
    // Re-read live settings: a profile removed or retargeted during the
    // awaits above must not authorize this tunnel.
    return Object.values(this.profiles()).some((current) =>
      profileMatches(current, identity),
    );
  }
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
