import { describe, expect, it } from "vitest";

import { BuildkiteOidcVerifier } from "../../src/sandbox/buildkite-oidc.js";
import type { BuildkiteProfile } from "../../src/core/types.js";

const PROFILE: BuildkiteProfile = {
  name: "hosted",
  backend: "buildkite",
  organization: "acme",
  pipeline: "dsh-yawn",
  image: "ghcr.io/zhming0/dsh-yawn-runner:test",
  controlPlaneUrl: "wss://dsh.example.com/tunnel",
  readyTimeoutMs: 600_000,
};

const IDENTITY = {
  organizationId: "org-uuid",
  pipelineId: "pipeline-uuid",
};

const CLAIMS = {
  aud: "wss://dsh.example.com/tunnel",
  organization_slug: "acme",
  organization_id: "org-uuid",
  pipeline_slug: "dsh-yawn",
  pipeline_id: "pipeline-uuid",
};

describe("BuildkiteOidcVerifier", () => {
  it("accepts a token whose claims match the profile's resolved identity", async () => {
    let resolved = 0;
    const verifier = new BuildkiteOidcVerifier(
      () => ({ hosted: PROFILE }),
      async () => {
        resolved += 1;
        return IDENTITY;
      },
      async () => CLAIMS,
    );
    expect(await verifier.verify("a.b.c")).toBe(true);
    expect(resolved).toBe(1);

    const arrayAudience = new BuildkiteOidcVerifier(
      () => ({ hosted: PROFILE }),
      async () => IDENTITY,
      async () => ({ ...CLAIMS, aud: ["other", PROFILE.controlPlaneUrl] }),
    );
    expect(await arrayAudience.verify("a.b.c")).toBe(true);

    const mismatched = new BuildkiteOidcVerifier(
      () => ({ hosted: PROFILE }),
      async () => ({ ...IDENTITY, pipelineId: "other-pipeline-uuid" }),
      async () => CLAIMS,
    );
    expect(await mismatched.verify("a.b.c")).toBe(false);

    const unavailable = new BuildkiteOidcVerifier(
      () => ({ hosted: PROFILE }),
      async () => {
        throw new Error("Buildkite API unavailable");
      },
      async () => CLAIMS,
    );
    expect(await unavailable.verify("a.b.c")).toBe(false);
  });

  it("rejects non-JWTs, verifier failures, and unrelated claims", async () => {
    let called = false;
    const verifier = new BuildkiteOidcVerifier(
      () => ({ hosted: PROFILE }),
      async () => IDENTITY,
      async () => {
        called = true;
        throw new Error("bad signature");
      },
    );
    expect(await verifier.verify("shared-registration-token")).toBe(false);
    expect(called).toBe(false);
    expect(await verifier.verify("a.b.c")).toBe(false);
    expect(called).toBe(true);

    const claims = [
      { ...CLAIMS, organization_slug: "other" },
      { ...CLAIMS, pipeline_slug: "other" },
      { ...CLAIMS, organization_id: "other-org-uuid" },
      { ...CLAIMS, pipeline_id: "other-pipeline-uuid" },
      { ...CLAIMS, aud: "wss://elsewhere.example/tunnel" },
      { ...CLAIMS, aud: [] },
      { organization_slug: "acme" },
    ];
    for (const claim of claims) {
      const unmatched = new BuildkiteOidcVerifier(
        () => ({ hosted: PROFILE }),
        async () => IDENTITY,
        async () => claim,
      );
      expect(await unmatched.verify("a.b.c")).toBe(false);
    }
  });

  it("does not verify JWTs when no Buildkite profile is configured", async () => {
    let called = false;
    const verifier = new BuildkiteOidcVerifier(
      () => ({
        standard: {
          name: "standard",
          backend: "docker",
          image: "runner",
          controlPlaneUrl: "wss://dsh.example.com/tunnel",
        },
      }),
      async () => {
        called = true;
        return IDENTITY;
      },
      async () => {
        called = true;
        return CLAIMS;
      },
    );
    expect(await verifier.verify("a.b.c")).toBe(false);
    expect(called).toBe(false);
  });

  it("rechecks live profiles after awaiting verification", async () => {
    let profiles: Record<string, BuildkiteProfile> = { hosted: PROFILE };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const verifier = new BuildkiteOidcVerifier(
      () => profiles,
      async () => IDENTITY,
      async () => {
        await gate;
        return CLAIMS;
      },
    );
    const pending = verifier.verify("a.b.c");
    profiles = {};
    release();
    expect(await pending).toBe(false);
  });
});
