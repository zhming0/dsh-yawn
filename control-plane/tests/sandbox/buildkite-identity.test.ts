import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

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

  it("resolves UUIDs through the Buildkite API and caches them by slug", async () => {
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
    const resolver = new BuildkiteIdentityResolver({
      path,
      token: async () => "api-token",
      fetch: fakeApi(responses).fetch,
    });
    await expect(resolver.ensureBuildTarget(PROFILE)).resolves.toBeUndefined();
    responses[pipelineUrl] = { id: "pipeline-replaced" };
    await expect(resolver.ensureBuildTarget(PROFILE)).rejects.toThrow(
      /currently resolves to organization org-a and pipeline pipeline-replaced; refusing to create a build/,
    );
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
    await expect(readFile(path, "utf8")).rejects.toThrow();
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
