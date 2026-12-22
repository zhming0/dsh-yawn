import { describe, expect, it } from "vitest";

import {
  BuildkiteOidcVerifier,
  allowedByProfiles,
} from "../../src/sandbox/buildkite-oidc.js";
import type { BuildkiteProfile } from "../../src/core/types.js";

const PROFILE: BuildkiteProfile = {
  name: "hosted",
  backend: "buildkite",
  organization: "acme",
  organizationId: "org-uuid",
  pipeline: "dsh-yawn",
  pipelineId: "pipeline-uuid",
  image: "ghcr.io/zhming0/dsh-yawn-runner:test",
  controlPlaneUrl: "wss://dsh.example.com/tunnel",
  readyTimeoutMs: 600_000,
};

const CLAIMS = {
  aud: "wss://dsh.example.com/tunnel",
  organization_slug: "acme",
  organization_id: "org-uuid",
  pipeline_slug: "dsh-yawn",
  pipeline_id: "pipeline-uuid",
};

describe("Buildkite OIDC claims", () => {
  it("accepts a job token for a configured Buildkite profile", () => {
    expect(allowedByProfiles(CLAIMS, [PROFILE])).toBe(true);
    expect(
      allowedByProfiles(
        { ...CLAIMS, aud: ["other", "wss://dsh.example.com/tunnel"] },
        [PROFILE],
      ),
    ).toBe(true);
  });

  it("rejects another organization, pipeline, or audience", () => {
    expect(
      allowedByProfiles({ ...CLAIMS, organization_slug: "other" }, [PROFILE]),
    ).toBe(false);
    expect(
      allowedByProfiles({ ...CLAIMS, pipeline_slug: "other" }, [PROFILE]),
    ).toBe(false);
    expect(
      allowedByProfiles({ ...CLAIMS, aud: "wss://elsewhere.example/tunnel" }, [
        PROFILE,
      ]),
    ).toBe(false);
    expect(
      allowedByProfiles({ ...CLAIMS, pipeline_id: "other-pipeline-uuid" }, [
        PROFILE,
      ]),
    ).toBe(false);
    expect(
      allowedByProfiles({ ...CLAIMS, organization_id: "other-org-uuid" }, [
        PROFILE,
      ]),
    ).toBe(false);
  });

  it("requires immutable IDs and ignores other backends", () => {
    expect(allowedByProfiles({ ...CLAIMS, pipeline_id: "" }, [PROFILE])).toBe(
      false,
    );
    expect(
      allowedByProfiles(
        { ...CLAIMS, pipeline_slug: "other", pipeline_id: "pipeline-uuid" },
        [PROFILE],
      ),
    ).toBe(false);
    expect(
      allowedByProfiles(CLAIMS, [
        {
          name: "docker",
          backend: "docker",
          image: "runner",
          controlPlaneUrl: "wss://dsh.example.com/tunnel",
        },
      ]),
    ).toBe(false);
  });
});

describe("BuildkiteOidcVerifier", () => {
  it("verifies a JWT and checks its claims", async () => {
    const verifier = new BuildkiteOidcVerifier(
      () => ({ hosted: PROFILE }),
      async () => CLAIMS,
    );
    expect(await verifier.verify("a.b.c")).toBe(true);
  });

  it("resolves missing profile UUIDs and matches the token against them", async () => {
    const profileWithoutIds: BuildkiteProfile = {
      name: "hosted",
      backend: "buildkite",
      organization: "acme",
      pipeline: "dsh-yawn",
      image: "ghcr.io/zhming0/dsh-yawn-runner:test",
      controlPlaneUrl: "wss://dsh.example.com/tunnel",
      readyTimeoutMs: 600_000,
    };
    let resolved = 0;
    const verifier = new BuildkiteOidcVerifier(
      () => ({ hosted: profileWithoutIds }),
      async () => CLAIMS,
      async () => {
        resolved += 1;
        return { organizationId: "org-uuid", pipelineId: "pipeline-uuid" };
      },
    );
    expect(await verifier.verify("a.b.c")).toBe(true);
    expect(resolved).toBe(1);

    const mismatched = new BuildkiteOidcVerifier(
      () => ({ hosted: profileWithoutIds }),
      async () => CLAIMS,
      async () => ({
        organizationId: "org-uuid",
        pipelineId: "other-pipeline-uuid",
      }),
    );
    expect(await mismatched.verify("a.b.c")).toBe(false);

    const failing = new BuildkiteOidcVerifier(
      () => ({ hosted: profileWithoutIds }),
      async () => CLAIMS,
      async () => {
        throw new Error("Buildkite API unavailable");
      },
    );
    expect(await failing.verify("a.b.c")).toBe(false);
  });

  it("rejects non-JWTs, verifier failures, and unmatched claims", async () => {
    let called = false;
    const verifier = new BuildkiteOidcVerifier(
      () => ({ hosted: PROFILE }),
      async () => {
        called = true;
        throw new Error("bad signature");
      },
    );
    expect(await verifier.verify("shared-registration-token")).toBe(false);
    expect(called).toBe(false);
    expect(await verifier.verify("a.b.c")).toBe(false);
    expect(called).toBe(true);

    const unmatched = new BuildkiteOidcVerifier(
      () => ({ hosted: PROFILE }),
      async () => ({ ...CLAIMS, pipeline_slug: "other" }),
    );
    expect(await unmatched.verify("a.b.c")).toBe(false);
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
        return CLAIMS;
      },
    );
    expect(await verifier.verify("a.b.c")).toBe(false);
    expect(called).toBe(false);
  });

  it("rechecks current profiles after signature verification", async () => {
    let profiles: Record<string, BuildkiteProfile> = { hosted: PROFILE };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const verifier = new BuildkiteOidcVerifier(
      () => profiles,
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

  it("rejects a profile whose explicit override changes during resolution", async () => {
    const base: BuildkiteProfile = {
      name: "hosted",
      backend: "buildkite",
      organization: "acme",
      pipeline: "dsh-yawn",
      image: "ghcr.io/zhming0/dsh-yawn-runner:test",
      controlPlaneUrl: "wss://dsh.example.com/tunnel",
      readyTimeoutMs: 600_000,
    };
    let profiles: Record<string, BuildkiteProfile> = {
      hosted: { ...base, pipelineId: "override-pipeline" },
    };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const verifier = new BuildkiteOidcVerifier(
      () => profiles,
      async () => ({ ...CLAIMS, pipeline_id: "override-pipeline" }),
      async () => {
        started();
        await gate;
        return {
          organizationId: "org-uuid",
          pipelineId: "override-pipeline",
        };
      },
    );
    const pending = verifier.verify("a.b.c");
    await waiting;
    profiles = { hosted: base };
    release();
    expect(await pending).toBe(false);
  });
});
