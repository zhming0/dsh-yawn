import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  GLOBAL_SECRET_SCOPE,
  normalizeRepositoryUrl,
  type SecretScope,
} from "../../src/credentials/broker.js";
import { openBroker, useTempDirectory } from "../support/fakes.js";

/** One workspace scope, as the manager builds it from a registered anchor. */
function workspace(repositoryUrl: string): SecretScope {
  return { kind: "workspace", repositoryUrl };
}

function githubCredential(password: string) {
  return { host: "github.com", username: "x-access-token", password };
}

const FORGE_REPO = "https://git.fml128.ch/FML128/repo";

describe("credential broker", () => {
  let directory = "";
  useTempDirectory("dsh-yawn-control-plane-", (value) => {
    directory = value;
  });
  const open = (path = join(directory, "broker.json")) => openBroker(path);
  async function seed(contents: unknown): Promise<string> {
    const path = join(directory, "broker.json");
    await writeFile(path, `${JSON.stringify(contents)}\n`, "utf8");
    return path;
  }

  it("still refreshes after a failed write", async () => {
    const stateDirectory = join(directory, "state");
    const broker = await open(join(stateDirectory, "broker.json"));
    await rm(stateDirectory, { recursive: true, force: true });
    await writeFile(stateDirectory, "block the state directory");
    await expect(
      broker.setSecret(GLOBAL_SECRET_SCOPE, "API_KEY", "value"),
    ).rejects.toThrow();

    await rm(stateDirectory);
    await mkdir(stateDirectory);
    await expect(broker.refresh()).resolves.toBeUndefined();
  });

  it("stores secret names without exposing values in listings", async () => {
    const broker = await open();
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "API_KEY", "secret-value");
    expect(broker.secretNames(GLOBAL_SECRET_SCOPE)).toEqual(["API_KEY"]);
    expect(broker.secrets(GLOBAL_SECRET_SCOPE)).toEqual({
      API_KEY: "secret-value",
    });
    await expect(
      broker.setSecret(GLOBAL_SECRET_SCOPE, "not-valid-name", "x"),
    ).rejects.toThrow("invalid");
  });

  it("serves a GITHUB_TOKEN secret as the github.com git credential", async () => {
    const broker = await open();

    // No GITHUB_TOKEN secret: no credential.
    expect(
      await broker.gitCredentials("https://github.com/example/repo.git"),
    ).toEqual([]);

    await broker.setSecret(GLOBAL_SECRET_SCOPE, "GITHUB_TOKEN", "pat-value");
    expect(
      await broker.gitCredentials("https://github.com/example/repo.git"),
    ).toEqual([githubCredential("pat-value")]);

    // A workspace hosted elsewhere still gets the github.com credential.
    expect(
      await broker.gitCredentials("https://gitlab.com/example/repo.git"),
    ).toEqual([githubCredential("pat-value")]);
  });

  it("serves the global credential without a repository and the workspace one with it", async () => {
    const broker = await open();
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "GITHUB_TOKEN", "global-pat");
    await broker.setSecret(
      workspace("https://github.com/example/repo.git"),
      "GITHUB_TOKEN",
      "workspace-pat",
    );

    expect(broker.globalGitCredentials()).toEqual([
      githubCredential("global-pat"),
    ]);
    expect(
      await broker.gitCredential(
        "github.com",
        "https://github.com/example/repo.git/",
      ),
    ).toEqual(githubCredential("workspace-pat"));
    expect(await broker.gitCredential("GitHub.com:443")).toEqual(
      githubCredential("global-pat"),
    );
    await expect(broker.gitCredential("gitlab.com")).resolves.toBeUndefined();
  });

  it("case-folds an SCP host when matching a workspace override", async () => {
    const broker = await open();
    await broker.setSecret(
      workspace("git@gitlab.com:example/repo"),
      "FORGE_TOKEN",
      "workspace-pat",
    );
    await broker.setGitHost("gitlab.com", "oauth2", "FORGE_TOKEN");

    await expect(
      broker.gitCredential("gitlab.com", "git@GitLab.com:example/repo.git/"),
    ).resolves.toEqual({
      host: "gitlab.com",
      username: "oauth2",
      password: "workspace-pat",
    });
  });

  it("distinguishes an unset Git host row by returning no credential", async () => {
    const broker = await open();
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "GITHUB_TOKEN", "global-pat");
    await broker.setGitHost("github.com", "x-access-token", "MISSING_TOKEN");

    await expect(broker.gitCredential("github.com")).resolves.toBeUndefined();
  });

  it("scopes secrets per workspace with same-name override", async () => {
    const broker = await open();
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "API_KEY", "global");
    await broker.setSecret(
      workspace("https://github.com/a/x"),
      "API_KEY",
      "workspace",
    );
    await broker.setSecret(
      workspace("https://github.com/a/x"),
      "EXTRA",
      "workspace-only",
    );

    expect(broker.secretNames(GLOBAL_SECRET_SCOPE)).toEqual(["API_KEY"]);
    expect(broker.secretNames(workspace("https://github.com/a/x"))).toEqual([
      "API_KEY",
      "EXTRA",
    ]);
    expect(broker.secretNames(workspace("https://github.com/a/y"))).toEqual([]);
    expect(broker.secrets(GLOBAL_SECRET_SCOPE)).toEqual({ API_KEY: "global" });
    expect(broker.secrets(workspace("https://github.com/a/x"))).toEqual({
      API_KEY: "workspace",
      EXTRA: "workspace-only",
    });
    expect(broker.secrets(workspace("https://github.com/a/y"))).toEqual({
      API_KEY: "global",
    });
    await expect(
      broker.setSecret(workspace("https://github.com/a/x"), "not-valid!", "x"),
    ).rejects.toThrow("invalid");

    // Deleting the last workspace secret drops the workspace section.
    await broker.deleteSecret(workspace("https://github.com/a/x"), "EXTRA");
    await broker.deleteSecret(workspace("https://github.com/a/x"), "API_KEY");
    expect(broker.secretNames(workspace("https://github.com/a/x"))).toEqual([]);
    expect(broker.secretNames(GLOBAL_SECRET_SCOPE)).toEqual(["API_KEY"]);
    const saved = JSON.parse(
      await readFile(join(directory, "broker.json"), "utf8"),
    ) as { workspaces: Record<string, unknown> };
    expect(saved.workspaces).toEqual({});
  });

  it("keys a workspace by the repository, not by a clone-URL spelling", async () => {
    const broker = await open();
    await broker.setSecret(
      workspace("git@github.com:a/x.git"),
      "TOKEN",
      "scp-spelling",
    );

    // Reads through any spelling of the same repository see the same scope.
    for (const spelling of [
      "https://github.com/a/x",
      "https://github.com/a/x.git",
      "https://github.com/a/x/",
      "ssh://git@github.com/a/x.git",
      "https://GitHub.com/a/x?tab=readme",
    ]) {
      expect(broker.secrets(workspace(spelling))).toMatchObject({
        TOKEN: "scp-spelling",
      });
      expect(broker.secretNames(workspace(spelling))).toEqual(["TOKEN"]);
    }
    expect(broker.secrets(workspace("https://github.com/a/y"))).toEqual({});

    // A write through one spelling lands in the one stored scope.
    await broker.setSecret(
      workspace("https://github.com/a/x.git"),
      "NEXT",
      "1",
    );
    const saved = JSON.parse(
      await readFile(join(directory, "broker.json"), "utf8"),
    ) as { workspaces: Record<string, Record<string, string>> };
    expect(Object.keys(saved.workspaces)).toEqual(["https://github.com/a/x"]);
    expect(saved.workspaces["https://github.com/a/x"]).toEqual({
      TOKEN: "scp-spelling",
      NEXT: "1",
    });
  });

  it("prefers a workspace GITHUB_TOKEN for that workspace's clones", async () => {
    const broker = await open();
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "GITHUB_TOKEN", "global-pat");
    await broker.setSecret(
      workspace("https://github.com/example/repo"),
      "GITHUB_TOKEN",
      "workspace-pat",
    );

    expect(
      await broker.gitCredentials("https://github.com/example/repo"),
    ).toEqual([githubCredential("workspace-pat")]);
    expect(
      await broker.gitCredentials("https://github.com/other/repo"),
    ).toEqual([githubCredential("global-pat")]);
  });

  it("serves a configured host from the secret it names", async () => {
    const broker = await open();
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "FORGE_TOKEN", "forge-pat");
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "GITLAB_TOKEN", "gitlab-pat");
    await broker.setGitHost("git.fml128.ch", "oauth2", "FORGE_TOKEN");
    await broker.setGitHost("gitlab.com", "oauth2", "GITLAB_TOKEN");
    await broker.setGitHost(
      "git.example.com:8443",
      "x-token-auth",
      "FORGE_TOKEN",
    );

    expect(await broker.gitCredentials(FORGE_REPO)).toEqual([
      { host: "git.fml128.ch", username: "oauth2", password: "forge-pat" },
      { host: "gitlab.com", username: "oauth2", password: "gitlab-pat" },
      {
        host: "git.example.com:8443",
        username: "x-token-auth",
        password: "forge-pat",
      },
    ]);
  });

  it("skips a configured host until its secret exists", async () => {
    const broker = await open();
    await broker.setGitHost("git.fml128.ch", "oauth2", "FORGE_TOKEN");

    expect(await broker.gitCredentials(FORGE_REPO)).toEqual([]);

    await broker.setSecret(GLOBAL_SECRET_SCOPE, "FORGE_TOKEN", "forge-pat");
    expect(await broker.gitCredentials(FORGE_REPO)).toEqual([
      { host: "git.fml128.ch", username: "oauth2", password: "forge-pat" },
    ]);
  });

  it("uses the workspace value of the named secret", async () => {
    const broker = await open();
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "FORGE_TOKEN", "global");
    await broker.setSecret(workspace(FORGE_REPO), "FORGE_TOKEN", "workspace");
    await broker.setGitHost("git.fml128.ch", "oauth2", "FORGE_TOKEN");

    expect(await broker.gitCredentials(FORGE_REPO)).toEqual([
      { host: "git.fml128.ch", username: "oauth2", password: "workspace" },
    ]);
    expect(
      await broker.gitCredentials("https://git.fml128.ch/other/repo"),
    ).toEqual([
      { host: "git.fml128.ch", username: "oauth2", password: "global" },
    ]);
  });

  it("lets an explicit github.com row replace the built-in entry", async () => {
    const broker = await open();
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "GITHUB_TOKEN", "built-in");
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "GH_PAT", "explicit");
    await broker.setGitHost("github.com", "oauth2", "GH_PAT");

    expect(
      await broker.gitCredentials("https://github.com/example/repo"),
    ).toEqual([
      { host: "github.com", username: "oauth2", password: "explicit" },
    ]);
  });

  it("does not fall back when a github.com row has no secret", async () => {
    const broker = await open();
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "GITHUB_TOKEN", "built-in");
    await broker.setGitHost("github.com", "oauth2", "MISSING");

    expect(
      await broker.gitCredentials("https://github.com/example/repo"),
    ).toEqual([]);
  });

  it("stores the Git host table across a reload and deletes a row", async () => {
    const broker = await open();
    await broker.setGitHost("Git.FML128.CH", "oauth2", "FORGE_TOKEN");
    expect(broker.gitHosts()).toEqual([
      { host: "git.fml128.ch", username: "oauth2", secret: "FORGE_TOKEN" },
    ]);

    await broker.setGitHost("git.fml128.ch", "x-token-auth", "OTHER_TOKEN");
    expect(broker.gitHosts()).toEqual([
      {
        host: "git.fml128.ch",
        username: "x-token-auth",
        secret: "OTHER_TOKEN",
      },
    ]);

    const reloaded = await open();
    expect(reloaded.gitHosts()).toEqual(broker.gitHosts());

    await reloaded.deleteGitHost("GIT.FML128.CH");
    expect(reloaded.gitHosts()).toEqual([]);
  });

  it("rejects an invalid Git host row", async () => {
    const broker = await open();

    await expect(
      broker.setGitHost("https://git.example.com", "oauth2", "TOKEN"),
    ).rejects.toThrow("host name");
    await expect(
      broker.setGitHost("git.example.com", "bad\nuser", "TOKEN"),
    ).rejects.toThrow("username");
    await expect(
      broker.setGitHost("git.example.com", "oauth2", "not-valid"),
    ).rejects.toThrow("secret name");
  });

  it("reads a version 1 file as global-only and writes version 3", async () => {
    const path = await seed({
      version: 1,
      secrets: { LEGACY: "kept" },
    });
    const broker = await open(path);

    expect(broker.secretNames(GLOBAL_SECRET_SCOPE)).toEqual(["LEGACY"]);
    expect(broker.secrets(workspace("https://github.com/a/x"))).toEqual({
      LEGACY: "kept",
    });
    expect(broker.gitHosts()).toEqual([]);
    await broker.setSecret(GLOBAL_SECRET_SCOPE, "NEW", "value");
    const saved = JSON.parse(await readFile(path, "utf8")) as {
      version: number;
      workspaces: Record<string, unknown>;
      gitHosts: unknown[];
    };
    expect(saved.version).toBe(3);
    expect(saved.workspaces).toEqual({});
    expect(saved.gitHosts).toEqual([]);
  });

  it("reads a version 2 file as having no Git hosts", async () => {
    const path = await seed({
      version: 2,
      secrets: { LEGACY: "kept" },
      workspaces: {
        "https://github.com/a/x": { API_KEY: "workspace" },
      },
    });
    const broker = await open(path);

    expect(broker.secretNames(GLOBAL_SECRET_SCOPE)).toEqual(["LEGACY"]);
    expect(broker.secrets(workspace("https://github.com/a/x"))).toEqual({
      LEGACY: "kept",
      API_KEY: "workspace",
    });
    expect(broker.secretNames(workspace("https://github.com/a/x"))).toEqual([
      "API_KEY",
    ]);
    expect(broker.gitHosts()).toEqual([]);
  });

  it("normalizes and deduplicates Git host rows on load", async () => {
    const path = await seed({
      version: 3,
      secrets: {},
      workspaces: {},
      gitHosts: [
        { host: "Git.Example.COM", username: " oauth2 ", secret: " TOKEN " },
        {
          host: "git.example.com",
          username: "x-token-auth",
          secret: "OTHER",
        },
      ],
    });
    const broker = await open(path);

    expect(broker.gitHosts()).toEqual([
      { host: "git.example.com", username: "x-token-auth", secret: "OTHER" },
    ]);
    // The stored host is canonical, so the normalized input deletes it.
    await broker.deleteGitHost("GIT.EXAMPLE.COM");
    expect(broker.gitHosts()).toEqual([]);
  });

  it("rejects a v3 file with an invalid Git host row", async () => {
    const path = await seed({
      version: 3,
      secrets: {},
      workspaces: {},
      gitHosts: [
        {
          host: "https://git.example.com",
          username: "oauth2",
          secret: "TOKEN",
        },
      ],
    });
    await expect(open(path)).rejects.toThrow("unsupported format");
  });

  it("normalizes clone URLs", () => {
    expect(normalizeRepositoryUrl("git@github.com:example/repo.git")).toBe(
      "https://github.com/example/repo.git",
    );
  });
});
