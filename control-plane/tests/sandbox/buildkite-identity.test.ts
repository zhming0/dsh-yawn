import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { JsonStateFile } from "../../src/core/atomic-file.js";
import { BuildkiteIdentityResolver } from "../../src/sandbox/buildkite-identity.js";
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

interface Call {
  url: string;
  authorization: string | null;
}

function fakeApi(responses: Record<string, unknown>): {
  calls: Call[];
  fetch: typeof fetch;
} {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    const headers = new Headers(init?.headers);
    calls.push({ url, authorization: headers.get("authorization") });
    if (!(url in responses)) {
      return new Response("not found", { status: 404 });
    }
    return new Response(JSON.stringify(responses[url]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetch: fetchImpl };
}

describe("BuildkiteIdentityResolver", () => {
  let directory = "";
  afterEach(async () => {
    if (directory !== "") {
      await rm(directory, { recursive: true, force: true });
      directory = "";
    }
  });

  it("resolves UUIDs through the Buildkite API and persists them", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const path = join(directory, "buildkite-identities.json");
    const api = fakeApi({
      "https://api.buildkite.com/v2/organizations/acme": {
        id: "org-uuid",
      },
      "https://api.buildkite.com/v2/organizations/acme/pipelines/dsh-yawn": {
        id: "pipeline-uuid",
      },
    });
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: api.fetch,
    });
    await expect(resolver.resolve(PROFILE)).resolves.toEqual({
      organizationId: "org-uuid",
      pipelineId: "pipeline-uuid",
    });
    expect(api.calls).toEqual([
      {
        url: "https://api.buildkite.com/v2/organizations/acme",
        authorization: "Bearer api-token",
      },
      {
        url: "https://api.buildkite.com/v2/organizations/acme/pipelines/dsh-yawn",
        authorization: "Bearer api-token",
      },
    ]);
    await expect(resolver.resolve(PROFILE)).resolves.toEqual({
      organizationId: "org-uuid",
      pipelineId: "pipeline-uuid",
    });
    expect(api.calls).toHaveLength(2);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      version: 1,
      profiles: {
        '["acme","dsh-yawn"]': {
          organizationId: "org-uuid",
          pipelineId: "pipeline-uuid",
        },
      },
    });

    const restarted = new BuildkiteIdentityResolver({
      path,
      token: async () => "unused",
      fetch: api.fetch,
    });
    await expect(restarted.resolve(PROFILE)).resolves.toEqual({
      organizationId: "org-uuid",
      pipelineId: "pipeline-uuid",
    });
    expect(api.calls).toHaveLength(2);
  });

  it("uses explicit UUIDs and fetches only missing ones", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const path = join(directory, "buildkite-identities.json");
    const api = fakeApi({
      "https://api.buildkite.com/v2/organizations/acme/pipelines/dsh-yawn": {
        id: "pipeline-uuid",
      },
    });
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: api.fetch,
    });
    await expect(
      resolver.resolve({ ...PROFILE, organizationId: "explicit-org" }),
    ).resolves.toEqual({
      organizationId: "explicit-org",
      pipelineId: "pipeline-uuid",
    });
    expect(api.calls).toEqual([
      {
        url: "https://api.buildkite.com/v2/organizations/acme/pipelines/dsh-yawn",
        authorization: "Bearer api-token",
      },
    ]);
    const apiWithExplicit = fakeApi({});
    const explicitResolver = new BuildkiteIdentityResolver({
      path: join(directory, "other.json"),
      token: async () => "unused",
      fetch: apiWithExplicit.fetch,
    });
    await expect(
      explicitResolver.resolve({
        ...PROFILE,
        organizationId: "org-uuid",
        pipelineId: "pipeline-uuid",
      }),
    ).resolves.toEqual({
      organizationId: "org-uuid",
      pipelineId: "pipeline-uuid",
    });
    expect(apiWithExplicit.calls).toEqual([]);
  });

  it("does not overwrite the shared cache with a partial explicit override", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const path = join(directory, "buildkite-identities.json");
    const api = fakeApi({
      "https://api.buildkite.com/v2/organizations/acme": {
        id: "org-a",
      },
      "https://api.buildkite.com/v2/organizations/acme/pipelines/dsh-yawn": {
        id: "pipeline-a",
      },
    });
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: api.fetch,
    });
    await expect(resolver.resolve(PROFILE)).resolves.toEqual({
      organizationId: "org-a",
      pipelineId: "pipeline-a",
    });
    await expect(
      resolver.resolve({ ...PROFILE, pipelineId: "pipeline-b" }),
    ).resolves.toEqual({
      organizationId: "org-a",
      pipelineId: "pipeline-b",
    });
    // The automatic profile keeps its pinned identity even after the partial
    // override resolved from the same slugs.
    await expect(resolver.resolve(PROFILE)).resolves.toEqual({
      organizationId: "org-a",
      pipelineId: "pipeline-a",
    });
    expect(api.calls).toHaveLength(3);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      version: 1,
      profiles: {
        '["acme","dsh-yawn"]': {
          organizationId: "org-a",
          pipelineId: "pipeline-a",
        },
        'partial:["acme","dsh-yawn","","pipeline-b"]': {
          organizationId: "org-a",
          pipelineId: "pipeline-b",
        },
      },
    });
  });

  it("persists a partial UUID override resolution across a restart", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const path = join(directory, "buildkite-identities.json");
    const pipelineUrl =
      "https://api.buildkite.com/v2/organizations/acme/pipelines/dsh-yawn";
    const responses: Record<string, unknown> = {
      "https://api.buildkite.com/v2/organizations/acme": {
        id: "org-a",
      },
      [pipelineUrl]: { id: "pipeline-a" },
    };
    const api = fakeApi(responses);
    const profile = { ...PROFILE, organizationId: "org-a" };
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: api.fetch,
    });
    await expect(resolver.resolve(profile)).resolves.toEqual({
      organizationId: "org-a",
      pipelineId: "pipeline-a",
    });
    expect(api.calls).toHaveLength(1);

    responses[pipelineUrl] = { id: "pipeline-replaced" };
    const restarted = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: api.fetch,
    });
    await expect(restarted.resolve(profile)).resolves.toEqual({
      organizationId: "org-a",
      pipelineId: "pipeline-a",
    });
    expect(api.calls).toHaveLength(1);
  });

  it("refuses a build target when the slug resolves to another pipeline", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const path = join(directory, "buildkite-identities.json");
    const pipelineUrl =
      "https://api.buildkite.com/v2/organizations/acme/pipelines/dsh-yawn";
    const responses: Record<string, unknown> = {
      "https://api.buildkite.com/v2/organizations/acme": {
        id: "org-a",
      },
      [pipelineUrl]: { id: "pipeline-a" },
    };
    const api = fakeApi(responses);
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: api.fetch,
    });
    await expect(resolver.resolve(PROFILE)).resolves.toEqual({
      organizationId: "org-a",
      pipelineId: "pipeline-a",
    });
    responses[pipelineUrl] = { id: "pipeline-replaced" };
    await expect(resolver.ensureBuildTarget(PROFILE)).rejects.toThrow(
      /currently resolves to organization org-a and pipeline pipeline-replaced; refusing to create a build/,
    );
  });

  it("checks the build target for explicitly pinned UUIDs", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const path = join(directory, "buildkite-identities.json");
    const pipelineUrl =
      "https://api.buildkite.com/v2/organizations/acme/pipelines/dsh-yawn";
    const responses: Record<string, unknown> = {
      "https://api.buildkite.com/v2/organizations/acme": {
        id: "org-pinned",
      },
      [pipelineUrl]: { id: "pipeline-pinned" },
    };
    const api = fakeApi(responses);
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: api.fetch,
    });
    const profile = {
      ...PROFILE,
      organizationId: "org-pinned",
      pipelineId: "pipeline-pinned",
    };
    await expect(resolver.ensureBuildTarget(profile)).resolves.toBeUndefined();
    responses[pipelineUrl] = { id: "pipeline-replaced" };
    await expect(resolver.ensureBuildTarget(profile)).rejects.toThrow(
      /currently resolves to organization org-pinned and pipeline pipeline-replaced; refusing to create a build/,
    );
  });

  it("retries a resolution after its cache write fails", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const path = join(directory, "buildkite-identities.json");
    const api = fakeApi({
      "https://api.buildkite.com/v2/organizations/acme": {
        id: "org-uuid",
      },
      "https://api.buildkite.com/v2/organizations/acme/pipelines/dsh-yawn": {
        id: "pipeline-uuid",
      },
    });
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: api.fetch,
    });
    const write = vi
      .spyOn(JsonStateFile.prototype, "write")
      .mockRejectedValueOnce(new Error("disk full"));
    await expect(resolver.resolve(PROFILE)).rejects.toThrow("disk full");
    write.mockRestore();
    await expect(resolver.resolve(PROFILE)).resolves.toEqual({
      organizationId: "org-uuid",
      pipelineId: "pipeline-uuid",
    });
    expect(api.calls).toHaveLength(4);
    const restarted = new BuildkiteIdentityResolver({
      path,
      token: async () => "unused",
      fetch: api.fetch,
    });
    await expect(restarted.resolve(PROFILE)).resolves.toEqual({
      organizationId: "org-uuid",
      pipelineId: "pipeline-uuid",
    });
    expect(api.calls).toHaveLength(4);
  });

  it("surfaces an API failure without caching a partial result", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const path = join(directory, "buildkite-identities.json");
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: fakeApi({}).fetch,
    });
    await expect(resolver.resolve(PROFILE)).rejects.toThrow("answered 404");
  });

  it("surfaces an organization lookup forbidden response", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const resolver = new BuildkiteIdentityResolver({
      path: join(directory, "buildkite-identities.json"),
      token: async () => "api-token",
      fetch: async () =>
        new Response("forbidden", {
          status: 403,
          statusText: "Forbidden",
        }),
    });
    await expect(resolver.resolve(PROFILE)).rejects.toThrow(
      "answered 403 Forbidden",
    );
  });

  it("fails closed when the identity cache is invalid", async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-identity-"));
    const path = join(directory, "buildkite-identities.json");
    await writeFile(path, "{broken");
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: fakeApi({}).fetch,
    });
    await expect(resolver.resolve(PROFILE)).rejects.toThrow();
  });
});
