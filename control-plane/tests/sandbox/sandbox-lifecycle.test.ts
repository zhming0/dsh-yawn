import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CredentialBroker } from "../../src/credentials/broker.js";
import {
  CheckpointStore,
  restoreEnvironment,
} from "../../src/sandbox/checkpoint.js";
import { SandboxLifecycle } from "../../src/sandbox/manager/sandbox-lifecycle.js";
import { ProfileRegistry } from "../../src/sandbox/manager/profile-registry.js";
import { RunnerAttachment } from "../../src/sandbox/manager/runner-attachment.js";
import { SessionStore } from "../../src/core/state-store.js";
import {
  SandboxNotFoundError,
  type SandboxProfile,
} from "../../src/core/types.js";
import {
  FakeBackend,
  gatewayFor,
  type FakeRunnerClient,
} from "../support/fakes.js";

const PROFILE: SandboxProfile = {
  name: "standard",
  backend: "docker",
  image: "runner:test",
  controlPlaneUrl: "ws://host.docker.internal:8081/tunnel",
};

const REPOSITORY = "https://github.com/example/repo.git";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

describe("sandbox lifecycle engine", () => {
  let directory: string;
  let store: SessionStore;
  let backend: FakeBackend;
  let engine: SandboxLifecycle;
  let warnings: string[];

  /** A new engine over the same store and backend: what a host restart sees. */
  async function engineFor(
    store: SessionStore,
    backend: FakeBackend,
    warn: (message: string) => void = () => {},
    profile: SandboxProfile = PROFILE,
    replacements: Record<string, FakeBackend> | undefined = {
      standard: backend,
    },
  ): Promise<SandboxLifecycle> {
    const broker = new CredentialBroker({
      path: join(directory, "broker.json"),
    });
    await broker.initialize();
    const registry = new ProfileRegistry(
      { standard: profile },
      replacements,
      "unused-token",
    );
    const attachment = new RunnerAttachment({
      gateway: gatewayFor(backend),
      broker,
      revision: "v1",
      workspaceFor: (record) => record.workspace ?? "/workspace/repository",
    });
    return new SandboxLifecycle({
      store,
      registry,
      pendingProfile: () => profile,
      workspaceForProfile: (configured) =>
        configured.workspace ?? "/workspace/repository",
      defaultWorkspace: "/workspace/repository",
      attachment,
      checkpoints: new CheckpointStore(join(directory, "checkpoints")),
      expiresAfterMs: 60_000,
      warn,
    });
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-lifecycle-"));
    store = new SessionStore(join(directory, "sessions.json"));
    backend = new FakeBackend();
    warnings = [];
    engine = await engineFor(store, backend, (message) =>
      warnings.push(message),
    );
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("provisions, serves from the cache, then wakes after hibernation", async () => {
    await engine.initialize();
    const restores: string[] = [];
    const wakes: Array<{ sessionId: string; keepsFilesystem: boolean }> = [];
    engine.addHooks({
      afterRestore: async ({ sessionId }) => {
        restores.push(sessionId);
      },
      afterWake: async ({ sessionId, keepsFilesystem }) => {
        wakes.push({ sessionId, keepsFilesystem });
      },
    });
    const first = await engine.ensureRunning(
      "session-one",
      async () => REPOSITORY,
    );
    expect(first).toBe(backend.client);
    expect(restores).toEqual([]);
    expect(wakes).toEqual([]);
    expect(backend.provisions).toBe(1);
    expect(store.get("session-one")?.state).toBe("running");

    await engine.ensureRunning("session-one", async () => REPOSITORY);
    expect(backend.provisions).toBe(1);
    expect(backend.client.setups).toBe(1);

    expect(await engine.hibernate("session-one")).toBe(true);
    expect(backend.hibernations).toBe(1);
    expect(store.get("session-one")?.state).toBe("hibernated");

    // A wake is not a checkpoint restore: the bundle seam stays quiet while
    // the wake seam names the machine the backend handed back.
    const woken = await engine.ensureRunning(
      "session-one",
      async () => REPOSITORY,
    );
    expect(woken).toBe(backend.client);
    expect(restores).toEqual([]);
    expect(wakes).toEqual([
      { sessionId: "session-one", keepsFilesystem: true },
    ]);
    expect(backend.wakes).toBe(1);
    expect(backend.provisions).toBe(1);
  });

  it("rejects a backend-type edit during delayed expiry cleanup", async () => {
    class DelayedDestroyBackend extends FakeBackend {
      private destroyStartedResolve!: () => void;
      readonly destroyStarted = new Promise<void>((resolve) => {
        this.destroyStartedResolve = resolve;
      });
      private releaseDestroyResolve!: () => void;
      readonly destroyGate = new Promise<void>((resolve) => {
        this.releaseDestroyResolve = resolve;
      });
      override async destroy() {
        this.destroyStartedResolve();
        await this.destroyGate;
        return super.destroy();
      }
      releaseDestroy(): void {
        this.releaseDestroyResolve();
      }
    }
    const kasProfile: SandboxProfile = {
      name: "standard",
      backend: "kas",
      namespace: "dsh-yawn",
      warmPool: "dsh-yawn-universal",
      workspace: "/workspace/repository",
      readyTimeoutMs: 3000,
    };
    let current: SandboxProfile = kasProfile;
    const oldBackend = new DelayedDestroyBackend();
    const registry = new ProfileRegistry(
      { standard: kasProfile },
      { standard: oldBackend },
      "unused-token",
    );
    const broker = new CredentialBroker({
      path: join(directory, "broker.json"),
    });
    await broker.initialize();
    const attachment = new RunnerAttachment({
      gateway: gatewayFor(oldBackend),
      broker,
      revision: "v1",
      workspaceFor: (record) => record.workspace ?? "/workspace/repository",
    });
    const engine = new SandboxLifecycle({
      store,
      registry,
      pendingProfile: () => current,
      workspaceForProfile: (profile) =>
        profile.workspace ?? "/workspace/repository",
      defaultWorkspace: "/workspace/repository",
      attachment,
      checkpoints: new CheckpointStore(join(directory, "checkpoints")),
      expiresAfterMs: 60_000,
      warn: () => {},
    });
    await engine.initialize();
    const now = new Date().toISOString();
    await store.set({
      sessionId: "session-one",
      backend: "fake",
      profile: "standard",
      workspace: "/workspace/repository",
      sandboxId: "sandbox-one",
      reference: { id: "one" },
      repositoryUrl: REPOSITORY,
      state: "hibernated",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
      createdAt: now,
      updatedAt: now,
    });
    const pending = engine.ensureRunning("session-one", async () => REPOSITORY);
    await oldBackend.destroyStarted;
    current = {
      name: "standard",
      backend: "docker",
      image: "runner:test",
      workspace: "/tmp/project/repository",
      controlPlaneUrl: "ws://host.docker.internal:8081/tunnel",
    };
    oldBackend.releaseDestroy();
    await expect(pending).rejects.toThrow(/changed while provisioning/);
    expect(store.get("session-one")).toBeUndefined();
    expect(oldBackend.provisions).toBe(0);
  });

  it("rejects a backend swap during a lost sandbox's delayed cleanup", async () => {
    class LostBackend extends FakeBackend {
      private destroyStartedResolve!: () => void;
      readonly destroyStarted = new Promise<void>((resolve) => {
        this.destroyStartedResolve = resolve;
      });
      private releaseDestroyResolve!: () => void;
      readonly destroyGate = new Promise<void>((resolve) => {
        this.releaseDestroyResolve = resolve;
      });
      override async wake(
        _reference: Parameters<FakeBackend["wake"]>[0],
      ): Promise<never> {
        throw new SandboxNotFoundError("sandbox is gone");
      }
      override async destroy() {
        this.destroyStartedResolve();
        await this.destroyGate;
        return super.destroy();
      }
      releaseDestroy(): void {
        this.releaseDestroyResolve();
      }
    }
    const lost = new LostBackend();
    const replacementBackend = new FakeBackend();
    const replacements: Record<string, FakeBackend> = { standard: lost };
    const profile = { ...PROFILE, workspace: "/tmp/project/repository" };
    const registry = new ProfileRegistry(
      { standard: profile },
      replacements,
      "unused-token",
    );
    const broker = new CredentialBroker({
      path: join(directory, "broker.json"),
    });
    await broker.initialize();
    const attachment = new RunnerAttachment({
      gateway: gatewayFor(lost),
      broker,
      revision: "v1",
      workspaceFor: (record) => record.workspace ?? "/workspace/repository",
    });
    const configured = new SandboxLifecycle({
      store,
      registry,
      pendingProfile: () => profile,
      workspaceForProfile: (configured) =>
        configured.workspace ?? "/workspace/repository",
      defaultWorkspace: "/workspace/repository",
      attachment,
      checkpoints: new CheckpointStore(join(directory, "checkpoints")),
      expiresAfterMs: 60_000,
      warn: () => {},
    });
    const now = new Date().toISOString();
    await store.initialize();
    await store.set({
      sessionId: "session-one",
      backend: "fake",
      profile: "standard",
      workspace: "/tmp/project/repository",
      sandboxId: "sandbox-one",
      reference: { id: "one" },
      repositoryUrl: REPOSITORY,
      state: "hibernated",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: now,
      updatedAt: now,
    });
    await configured.initialize();
    const pending = configured.ensureRunning(
      "session-one",
      async () => REPOSITORY,
    );
    await lost.destroyStarted;
    replacements.standard = replacementBackend;
    registry.update({
      standard: {
        name: "standard",
        backend: "kas",
        namespace: "dsh-yawn",
        warmPool: "dsh-yawn-universal",
        workspace: "/workspace/repository",
        readyTimeoutMs: 3000,
      },
    });
    expect(registry.backendOf("standard")).toBe(replacementBackend);
    lost.releaseDestroy();
    await expect(pending).rejects.toThrow(/changed while replacing/);
    expect(store.get("session-one")?.state).toBe("hibernated");
    expect(replacementBackend.provisions).toBe(0);
  });

  it("keeps the lost sandbox workspace visible while replacing its record", async () => {
    class LostBackend extends FakeBackend {
      override async wake(
        _reference: Parameters<FakeBackend["wake"]>[0],
      ): Promise<never> {
        throw new SandboxNotFoundError("sandbox is gone");
      }
    }
    const lost = new LostBackend();
    const profile = { ...PROFILE, workspace: "/workspace/repository" };
    const configured = await engineFor(store, lost, () => {}, profile, {
      standard: lost,
    });
    await configured.initialize();
    let markReleaseStarted!: () => void;
    const releaseStarted = new Promise<void>((resolve) => {
      markReleaseStarted = resolve;
    });
    let release!: () => void;
    const releaseGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    configured.addHooks({
      afterRelease: async (sessionId) => {
        expect(sessionId).toBe("session-one");
        markReleaseStarted();
        await releaseGate;
      },
    });
    const now = new Date().toISOString();
    await store.set({
      sessionId: "session-one",
      backend: "fake",
      profile: "standard",
      workspace: "/tmp/project/repository",
      sandboxId: "sandbox-one",
      reference: { id: "one" },
      repositoryUrl: REPOSITORY,
      state: "hibernated",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: now,
      updatedAt: now,
    });
    const pending = configured.ensureRunning(
      "session-one",
      async () => REPOSITORY,
    );
    await releaseStarted;
    expect(configured.pendingProvision("session-one")?.workspace).toBe(
      "/tmp/project/repository",
    );
    release();
    await pending;
    expect(lost.client.setupRequests.at(-1)?.workspace).toBe(
      "/tmp/project/repository",
    );
    expect(store.get("session-one")?.workspace).toBe("/tmp/project/repository");
  });

  it("rejects a profile backend change while repository resolution is pending", async () => {
    const registry = new ProfileRegistry(
      { standard: PROFILE },
      undefined,
      "unused-token",
    );
    const broker = new CredentialBroker({
      path: join(directory, "broker.json"),
    });
    await broker.initialize();
    const attachment = new RunnerAttachment({
      gateway: gatewayFor(backend),
      broker,
      revision: "v1",
      workspaceFor: (record) => record.workspace ?? "/workspace/repository",
    });
    const engine = new SandboxLifecycle({
      store,
      registry,
      pendingProfile: () => PROFILE,
      workspaceForProfile: (profile) =>
        profile.workspace ?? "/workspace/repository",
      defaultWorkspace: "/workspace/repository",
      attachment,
      checkpoints: new CheckpointStore(join(directory, "checkpoints")),
      expiresAfterMs: 60_000,
      warn: () => {},
    });
    await engine.initialize();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = engine.ensureRunning("session-one", async () => {
      markStarted();
      await gate;
      return REPOSITORY;
    });
    await started;
    expect(engine.pendingProvision("session-one")?.workspace).toBe(
      "/workspace/repository",
    );
    registry.update({
      standard: {
        name: "standard",
        backend: "kas",
        namespace: "dsh-yawn",
        warmPool: "dsh-yawn-universal",
        workspace: "/workspace/repository",
        readyTimeoutMs: 3000,
      },
    });
    release();
    await expect(pending).rejects.toThrow(/changed while provisioning/);
    expect(engine.pendingProvision("session-one")).toBeUndefined();
    expect(store.get("session-one")).toBeUndefined();
  });

  it("backfills legacy records from the top-level workspace and keeps them", async () => {
    await store.initialize();
    const now = new Date().toISOString();
    await store.set({
      sessionId: "legacy",
      backend: "fake",
      profile: "standard",
      sandboxId: "sandbox-one",
      reference: { id: "one" },
      repositoryUrl: REPOSITORY,
      state: "hibernated",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: now,
      updatedAt: now,
    });
    const profile = { ...PROFILE, workspace: "/tmp/dsh-yawn/repository" };
    const configured = await engineFor(store, backend, () => {}, profile);
    await configured.initialize();
    expect(store.get("legacy")?.workspace).toBe("/workspace/repository");
    await configured.ensureRunning("legacy", async () => REPOSITORY);
    expect(backend.client.setupRequests[0]?.workspace).toBe(
      "/workspace/repository",
    );
  });

  it("reports a wake that rebuilt the machine instead of reusing it", async () => {
    backend.capabilities.wakeKeepsFilesystem = false;
    const wakes: Array<{ sessionId: string; keepsFilesystem: boolean }> = [];
    engine.addHooks({
      afterWake: async ({ sessionId, keepsFilesystem }) => {
        wakes.push({ sessionId, keepsFilesystem });
      },
    });
    await engine.initialize();
    await engine.ensureRunning("session-one", async () => REPOSITORY);
    await engine.hibernate("session-one");
    await engine.ensureRunning("session-one", async () => REPOSITORY);
    expect(wakes).toEqual([
      { sessionId: "session-one", keepsFilesystem: false },
    ]);
  });

  it("says nothing when a wake only probes a backend that cannot hibernate", async () => {
    backend.capabilities.supportsHibernate = false;
    const announced: unknown[] = [];
    engine.addHooks({
      afterWake: async (context) => {
        announced.push(context);
      },
    });
    await engine.initialize();
    await engine.ensureRunning("session-one", async () => REPOSITORY);
    // The record says running and the runner is gone; the backend hands back
    // the same machine, which was never put away.
    backend.running = false;
    backend.client.healthy = false;
    await engine.ensureRunning("session-one", async () => REPOSITORY);
    expect(backend.wakes).toBe(1);
    expect(announced).toEqual([]);
  });

  it("recovers a dead runner by waking its sandbox", async () => {
    await engine.initialize();
    await engine.ensureRunning("session-one", async () => REPOSITORY);
    backend.running = false;
    backend.client.healthy = false;
    await engine.ensureRunning("session-one", async () => REPOSITORY);
    expect(backend.wakes).toBe(1);
    expect(backend.provisions).toBe(1);
  });

  it("releases a sandbox whose retention expired while the host was down", async () => {
    const released: string[] = [];
    engine.addHooks({
      afterRelease: async (sessionId) => {
        released.push(sessionId);
      },
    });
    await store.initialize();
    await store.set({
      sessionId: "stale",
      backend: "fake",
      profile: "standard",
      sandboxId: "sandbox-one",
      reference: { id: "one" },
      repositoryUrl: REPOSITORY,
      state: "hibernated",
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await engine.initialize();
    expect(store.get("stale")).toBeUndefined();
    expect(released).toEqual(["stale"]);
  });

  it("runs lifecycle hooks in registration order at the engine's seams", async () => {
    const order: string[] = [];
    engine.addHooks({
      beforeHibernate: async ({ sessionId }) => {
        order.push(`first:${sessionId}`);
      },
      afterRelease: async (sessionId) => {
        order.push(`first-release:${sessionId}`);
      },
    });
    engine.addHooks({
      beforeHibernate: async ({ sessionId }) => {
        order.push(`second:${sessionId}`);
      },
      beforeCheckpoint: async ({ sessionId }) => {
        order.push(`checkpoint:${sessionId}`);
      },
    });
    await engine.initialize();
    await engine.ensureRunning("session-one", async () => REPOSITORY);

    // A hibernating backend fires beforeHibernate only.
    expect(await engine.hibernate("session-one")).toBe(true);
    expect(order).toEqual(["first:session-one", "second:session-one"]);

    await engine.release("session-one");
    expect(order).toEqual([
      "first:session-one",
      "second:session-one",
      "first-release:session-one",
    ]);
  });

  it("leaves the session untouched when a guard refuses", async () => {
    await engine.initialize();
    await engine.ensureRunning("session-one", async () => REPOSITORY);

    expect(await engine.hibernate("session-one", () => false)).toBe(false);
    expect(store.get("session-one")?.state).toBe("running");
    await engine.release("session-one", () => false);
    expect(store.get("session-one")?.state).toBe("running");
  });

  describe("on a backend that cannot hibernate", () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const BUNDLE = encode("# v2 git bundle\nobjects");
    const SAVE_OUTPUT = new Uint8Array([
      ...encode(`feature\n${COMMIT}\n`),
      ...BUNDLE,
    ]);
    /**
     * A minimal complete tar: a header block with the POSIX magic, closed by
     * the two zero blocks the real save script's tar writes.
     */
    const TAR = (() => {
      const tar = new Uint8Array(2048);
      tar.set(encode("ustar"), 257);
      return tar;
    })();
    const ARTIFACTS_OUTPUT = new Uint8Array([...encode("1\n"), ...TAR]);
    const NO_ARTIFACTS_OUTPUT = encode("0\n");
    const artifactsPath = () =>
      join(directory, "checkpoints", "session-one.artifacts.tar");
    const bundlePath = () =>
      join(directory, "checkpoints", "session-one.bundle");

    /**
     * Queue one save's replies: the Git script prints first, then the
     * artifacts script. A save always runs both, so every test that idles a
     * session on this backend queues two.
     */
    function queueSave(
      client: FakeRunnerClient,
      git: string | Uint8Array = SAVE_OUTPUT,
      artifacts: string | Uint8Array = NO_ARTIFACTS_OUTPUT,
    ): void {
      client.execReplies.push({ stdout: git });
      client.execReplies.push({ stdout: artifacts });
    }

    beforeEach(() => {
      backend.capabilities.supportsHibernate = false;
    });

    it("uses the profile workspace for setup, checkpoint, and restore", async () => {
      const profile = {
        ...PROFILE,
        workspace: "/tmp/dsh-yawn/repository",
      };
      const configured = await engineFor(store, backend, () => {}, profile);
      await configured.initialize();
      await configured.ensureRunning("session-one", async () => REPOSITORY);
      expect(backend.client.setupRequests).toEqual([
        { revision: "v1", workspace: "/tmp/dsh-yawn/repository" },
      ]);
      expect(store.get("session-one")?.workspace).toBe(
        "/tmp/dsh-yawn/repository",
      );

      queueSave(backend.client);
      await configured.hibernate("session-one");
      expect(backend.client.execs[0]?.cwd).toBe("/tmp/dsh-yawn/repository");
      expect(backend.client.execs[1]?.env.DSH_YAWN_ARTIFACTS_DIR).toBe(
        "/tmp/dsh-yawn/artifacts",
      );
      await configured.ensureRunning("session-one", async () => REPOSITORY);
      expect(backend.client.setupRequests[1]).toEqual({
        revision: "v1",
        workspace: "/tmp/dsh-yawn/repository",
      });
      expect(backend.client.execs[2]?.cwd).toBe("/tmp/dsh-yawn/repository");
    });

    it("saves the tree on idle and restores it into a new sandbox", async () => {
      const client = backend.client;
      const restores: string[] = [];
      engine.addHooks({
        afterRestore: async ({ sessionId }) => {
          restores.push(sessionId);
        },
      });
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      expect(client.setupRequests).toEqual([
        { revision: "v1", workspace: "/workspace/repository" },
      ]);

      queueSave(client);
      expect(await engine.hibernate("session-one")).toBe(true);

      const checkpoint = { commit: COMMIT, branch: "feature" };
      expect(client.execs).toHaveLength(2);
      expect(client.execs[0]?.cwd).toBe("/workspace/repository");
      expect(client.execs[1]?.cwd).toBe("/workspace/repository");
      expect(client.execs[1]?.env.DSH_YAWN_ARTIFACTS_DIR).toBe(
        "/workspace/artifacts",
      );
      expect(backend.hibernations).toBe(0);
      expect(backend.destroys).toBe(1);
      expect(backend.expiries).toBe(0);
      const saved = store.get("session-one");
      if (saved?.state !== "checkpointed") {
        throw new Error("expected a checkpointed record");
      }
      expect(saved.checkpoint).toEqual(checkpoint);
      expect(saved.expiresAt).toBeDefined();
      expect(saved).not.toHaveProperty("sandboxId");
      expect(new Uint8Array(await readFile(bundlePath()))).toEqual(BUNDLE);
      expect(existsSync(artifactsPath())).toBe(false);

      // The restore turn is the one that fires the seam, once.
      const restored = await engine.ensureRunning(
        "session-one",
        async () => REPOSITORY,
      );
      expect(restored).toBe(backend.client);
      expect(restores).toEqual(["session-one"]);
      expect(backend.wakes).toBe(0);
      expect(backend.provisions).toBe(2);
      // The clone is the usual one; the restore brings the work in afterwards.
      expect(client.setupRequests[1]).toEqual({
        revision: "v1",
        workspace: "/workspace/repository",
      });
      expect(client.execs).toHaveLength(3);
      expect(client.execs[2]?.env).toEqual(
        restoreEnvironment(checkpoint, BUNDLE),
      );
      expect(new Uint8Array(client.execs[2]?.stdin ?? [])).toEqual(BUNDLE);
      const resumed = store.get("session-one");
      expect(resumed?.state).toBe("running");
      expect(resumed).not.toHaveProperty("checkpoint");
      expect(resumed).not.toHaveProperty("expiresAt");
      expect(existsSync(bundlePath())).toBe(false);

      // The next turn serves the restored sandbox and fires nothing.
      const again = await engine.ensureRunning(
        "session-one",
        async () => REPOSITORY,
      );
      expect(again).toBe(backend.client);
      expect(restores).toEqual(["session-one"]);
      expect(backend.provisions).toBe(2);
    });

    it("leaves the artifacts folder behind without failing the checkpoint", async () => {
      const client = backend.client;
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      // The artifacts script fails after the Git bundle is already out; the
      // Git work must still checkpoint.
      client.execReplies.push({ stdout: SAVE_OUTPUT });
      client.execReplies.push({ exitCode: 1 });

      expect(await engine.hibernate("session-one")).toBe(true);
      expect(backend.destroys).toBe(1);
      expect(existsSync(bundlePath())).toBe(true);
      expect(existsSync(artifactsPath())).toBe(false);
      const saved = store.get("session-one");
      if (saved?.state !== "checkpointed") {
        throw new Error("expected a checkpointed record");
      }
      expect(saved.checkpoint.artifactsDropped).toBe(true);
      // The warning names the failure, so a save that broke can be told from
      // a folder that was simply over the cap.
      expect(warnings).toEqual([
        expect.stringContaining(
          "the artifacts folder was not carried with the checkpoint",
        ),
      ]);
      expect(warnings[0]).toContain("failed with exit code 1");

      // The replacement still gets the Git work.
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      expect(client.execs).toHaveLength(3);
      expect(new Uint8Array(client.execs[2]?.stdin ?? [])).toEqual(BUNDLE);
      expect(store.get("session-one")?.state).toBe("running");
    });

    it("carries the artifacts folder into the replacement sandbox", async () => {
      const client = backend.client;
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      queueSave(client, SAVE_OUTPUT, ARTIFACTS_OUTPUT);
      await engine.hibernate("session-one");

      const saved = store.get("session-one");
      if (saved?.state !== "checkpointed") {
        throw new Error("expected a checkpointed record");
      }
      expect(saved.checkpoint.artifactsDropped).toBeUndefined();
      expect(new Uint8Array(await readFile(artifactsPath()))).toEqual(TAR);

      await engine.ensureRunning("session-one", async () => REPOSITORY);
      expect(client.execs).toHaveLength(4);
      expect(client.execs[3]?.env.DSH_YAWN_ARTIFACTS_DIR).toBe(
        "/workspace/artifacts",
      );
      expect(new Uint8Array(client.execs[3]?.stdin ?? [])).toEqual(TAR);
      expect(existsSync(artifactsPath())).toBe(false);
    });

    it("keeps the sandbox when the save fails", async () => {
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      backend.client.execReplies.push({ exitCode: 1 });
      await expect(engine.hibernate("session-one")).rejects.toThrow(
        /checkpoint script failed with exit code 1/,
      );
      expect(backend.destroys).toBe(0);
      expect(backend.running).toBe(true);
      expect(store.get("session-one")?.state).toBe("running");
      expect(existsSync(bundlePath())).toBe(false);
    });

    it("records the checkpoint before the destroy, so a lost destroy cannot lose the work", async () => {
      const client = backend.client;
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      queueSave(client);
      // The same durable state a host crash between the two steps leaves.
      backend.destroyFailure = new Error("backend unreachable");
      await expect(engine.hibernate("session-one")).rejects.toThrow(
        /backend unreachable/,
      );
      expect(backend.destroys).toBe(1);
      expect(store.get("session-one")?.state).toBe("checkpointed");
      expect(existsSync(bundlePath())).toBe(true);

      // The next turn restores from the bundle instead of cloning fresh.
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      expect(backend.provisions).toBe(2);
      expect(client.execs).toHaveLength(3);
      expect(client.execs[2]?.env.DSH_YAWN_CHECKPOINT_COMMIT).toBe(COMMIT);
      expect(store.get("session-one")?.state).toBe("running");
    });

    it("pins the saved workspace while a restore crosses expiry", async () => {
      class DelayedProvisionBackend extends FakeBackend {
        gate: Promise<void> | undefined;
        private startedResolve!: () => void;
        provisionStarted = new Promise<void>((resolve) => {
          this.startedResolve = resolve;
        });
        resetStarted(): void {
          this.provisionStarted = new Promise<void>((resolve) => {
            this.startedResolve = resolve;
          });
        }
        override async provision(
          spec: Parameters<FakeBackend["provision"]>[0],
        ) {
          this.startedResolve();
          if (this.gate !== undefined) {
            await this.gate;
          }
          return super.provision(spec);
        }
      }
      const delayed = new DelayedProvisionBackend();
      delayed.capabilities.supportsHibernate = false;
      const oldProfile = {
        ...PROFILE,
        workspace: "/tmp/dsh-yawn/old/repository",
      };
      const configured = await engineFor(store, delayed, () => {}, oldProfile);
      await configured.initialize();
      await configured.ensureRunning("session-one", async () => REPOSITORY);
      delayed.client.execReplies.push({ stdout: SAVE_OUTPUT });
      delayed.client.execReplies.push({ stdout: NO_ARTIFACTS_OUTPUT });
      await configured.hibernate("session-one");
      const saved = store.get("session-one");
      if (saved?.state !== "checkpointed") {
        throw new Error("expected a checkpointed record");
      }
      await store.set({
        ...saved,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      let release!: () => void;
      delayed.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      delayed.resetStarted();
      const restarted = await engineFor(store, delayed, () => {}, {
        ...PROFILE,
        workspace: "/tmp/dsh-yawn/new/repository",
      });
      await restarted.initialize();
      const pending = restarted.ensureRunning(
        "session-one",
        async () => REPOSITORY,
      );
      await delayed.provisionStarted;
      await store.set({
        ...saved,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      });
      expect(restarted.pendingProvision("session-one")?.workspace).toBe(
        "/tmp/dsh-yawn/old/repository",
      );
      release();
      await pending;
      expect(delayed.client.setupRequests[1]?.workspace).toBe(
        "/tmp/dsh-yawn/old/repository",
      );
      expect(store.get("session-one")?.workspace).toBe(
        "/tmp/dsh-yawn/old/repository",
      );
    });

    it("pins the saved workspace while a wake crosses expiry", async () => {
      class DelayedWakeBackend extends FakeBackend {
        private startedResolve!: () => void;
        readonly wakeStarted = new Promise<void>((resolve) => {
          this.startedResolve = resolve;
        });
        private releaseWakeResolve!: () => void;
        readonly wakeGate = new Promise<void>((resolve) => {
          this.releaseWakeResolve = resolve;
        });
        releaseWake(): void {
          this.releaseWakeResolve();
        }
        override async wake(reference: Parameters<FakeBackend["wake"]>[0]) {
          this.startedResolve();
          await this.wakeGate;
          return super.wake(reference);
        }
      }
      const delayed = new DelayedWakeBackend();
      const configured = await engineFor(store, delayed, () => {}, {
        ...PROFILE,
        workspace: "/tmp/dsh-yawn/new/repository",
      });
      await configured.initialize();
      const now = new Date().toISOString();
      await store.set({
        sessionId: "session-one",
        backend: "fake",
        profile: "standard",
        workspace: "/tmp/dsh-yawn/old/repository",
        sandboxId: "sandbox-one",
        reference: { id: "one" },
        repositoryUrl: REPOSITORY,
        state: "hibernated",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        createdAt: now,
        updatedAt: now,
      });
      const pending = configured.ensureRunning(
        "session-one",
        async () => REPOSITORY,
      );
      await delayed.wakeStarted;
      const record = store.get("session-one");
      if (record?.state !== "hibernated") {
        throw new Error("expected a hibernated record");
      }
      await store.set({
        ...record,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      });
      expect(configured.pendingProvision("session-one")?.workspace).toBe(
        "/tmp/dsh-yawn/old/repository",
      );
      delayed.releaseWake();
      await pending;
      expect(delayed.client.setupRequests[0]?.workspace).toBe(
        "/tmp/dsh-yawn/old/repository",
      );
      expect(store.get("session-one")?.workspace).toBe(
        "/tmp/dsh-yawn/old/repository",
      );
    });

    it("restores a checkpoint in its saved workspace after a profile edit", async () => {
      const oldProfile = {
        ...PROFILE,
        workspace: "/tmp/dsh-yawn/old/repository",
      };
      const configured = await engineFor(store, backend, () => {}, oldProfile);
      await configured.initialize();
      await configured.ensureRunning("session-one", async () => REPOSITORY);
      queueSave(backend.client);
      await configured.hibernate("session-one");
      const saved = store.get("session-one");
      expect(saved?.workspace).toBe("/tmp/dsh-yawn/old/repository");

      const newProfile = {
        ...PROFILE,
        workspace: "/tmp/dsh-yawn/new/repository",
      };
      const restarted = await engineFor(store, backend, () => {}, newProfile);
      await restarted.initialize();
      await restarted.ensureRunning("session-one", async () => REPOSITORY);
      expect(backend.client.setupRequests[1]?.workspace).toBe(
        "/tmp/dsh-yawn/old/repository",
      );
      expect(backend.client.execs[2]?.cwd).toBe("/tmp/dsh-yawn/old/repository");
      expect(store.get("session-one")?.workspace).toBe(
        "/tmp/dsh-yawn/old/repository",
      );
    });

    it("keeps the checkpoint intact when the profile changed backend", async () => {
      const configured = await engineFor(store, backend, () => {}, {
        ...PROFILE,
        workspace: "/tmp/dsh-yawn/repository",
      });
      await configured.initialize();
      await configured.ensureRunning("session-one", async () => REPOSITORY);
      queueSave(backend.client);
      await configured.hibernate("session-one");
      expect(store.get("session-one")?.state).toBe("checkpointed");

      const kas = Object.assign(new FakeBackend(), { name: "kas" });
      const restarted = await engineFor(store, kas, () => {}, {
        name: "standard",
        backend: "kas",
        namespace: "dsh-yawn",
        warmPool: "dsh-yawn-universal",
        workspace: "/workspace/repository",
        readyTimeoutMs: 3000,
      });
      await restarted.initialize();
      await expect(
        restarted.ensureRunning("session-one", async () => REPOSITORY),
      ).rejects.toThrow(/no longer configured/);
      expect(store.get("session-one")?.state).toBe("checkpointed");
      expect(existsSync(bundlePath())).toBe(true);
      expect(kas.provisions).toBe(0);
    });

    it("keeps the checkpoint intact when the backend changes during a delayed restore", async () => {
      const oldProfile = {
        ...PROFILE,
        workspace: "/tmp/project/repository",
      };
      backend.capabilities.supportsHibernate = false;
      const replacements: Record<string, FakeBackend> = {
        standard: backend,
      };
      const registry = new ProfileRegistry(
        { standard: oldProfile },
        replacements,
        "unused-token",
      );
      const broker = new CredentialBroker({
        path: join(directory, "broker.json"),
      });
      await broker.initialize();
      const attachment = new RunnerAttachment({
        gateway: gatewayFor(backend),
        broker,
        revision: "v1",
        workspaceFor: (record) => record.workspace ?? "/workspace/repository",
      });
      const checkpoints = new CheckpointStore(join(directory, "checkpoints"));
      const load = checkpoints.load.bind(checkpoints);
      let markLoadStarted!: () => void;
      const loadStarted = new Promise<void>((resolve) => {
        markLoadStarted = resolve;
      });
      let releaseLoad!: () => void;
      const loadGate = new Promise<void>((resolve) => {
        releaseLoad = resolve;
      });
      checkpoints.load = async (sessionId) => {
        markLoadStarted();
        await loadGate;
        return load(sessionId);
      };
      const configured = new SandboxLifecycle({
        store,
        registry,
        pendingProfile: () => oldProfile,
        workspaceForProfile: (profile) =>
          profile.workspace ?? "/workspace/repository",
        defaultWorkspace: "/workspace/repository",
        attachment,
        checkpoints,
        expiresAfterMs: 60_000,
        warn: () => {},
      });
      await configured.initialize();
      await configured.ensureRunning("session-one", async () => REPOSITORY);
      backend.client.execReplies.push({ stdout: SAVE_OUTPUT });
      backend.client.execReplies.push({ stdout: NO_ARTIFACTS_OUTPUT });
      await configured.hibernate("session-one");
      expect(store.get("session-one")?.state).toBe("checkpointed");

      const pending = configured.ensureRunning(
        "session-one",
        async () => REPOSITORY,
      );
      await loadStarted;
      const kasBackend = Object.assign(new FakeBackend(), { name: "kas" });
      replacements.standard = kasBackend;
      registry.update({
        standard: {
          name: "standard",
          backend: "kas",
          namespace: "dsh-yawn",
          warmPool: "dsh-yawn-universal",
          workspace: "/workspace/repository",
          readyTimeoutMs: 3000,
        },
      });
      releaseLoad();
      await expect(pending).rejects.toThrow(/changed while provisioning/);
      expect(kasBackend.provisions).toBe(0);
      expect(store.get("session-one")?.state).toBe("checkpointed");
      expect(existsSync(bundlePath())).toBe(true);
    });

    it("writes the running record only once the restore has succeeded", async () => {
      const client = backend.client;
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      queueSave(client);
      await engine.hibernate("session-one");

      // How many runner commands had run when each record was written: the
      // running record must come after the restore (the last exec), so a
      // crash mid-restore still finds a checkpointed record and the bundle.
      const writes: Array<{ state: string; execs: number }> = [];
      const set = store.set.bind(store);
      store.set = async (record) => {
        writes.push({ state: record.state, execs: client.execs.length });
        await set(record);
      };
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      expect(writes).toEqual([{ state: "running", execs: 3 }]);
      expect(existsSync(bundlePath())).toBe(false);
    });

    it("gives the sandbox up when the restore fails and retries on the next turn", async () => {
      const client = backend.client;
      const restores: string[] = [];
      engine.addHooks({
        afterRestore: async ({ sessionId }) => {
          restores.push(sessionId);
        },
      });
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      queueSave(client);
      await engine.hibernate("session-one");
      const saved = store.get("session-one");
      if (saved?.state !== "checkpointed") {
        throw new Error("expected a checkpointed record");
      }

      // The restore script fails in the replacement sandbox; nothing is
      // announced, because there is nothing to tell the model yet.
      client.execReplies.push({ exitCode: 1 });
      await expect(
        engine.ensureRunning("session-one", async () => REPOSITORY),
      ).rejects.toThrow(/checkpoint script failed/);
      expect(restores).toEqual([]);
      expect(backend.provisions).toBe(2);
      expect(backend.destroys).toBe(2);
      expect(store.get("session-one")).toMatchObject({
        state: "checkpointed",
        checkpoint: saved.checkpoint,
      });
      expect(existsSync(bundlePath())).toBe(true);

      // The next turn provisions again and restores from the same bundle.
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      expect(restores).toEqual(["session-one"]);
      expect(backend.provisions).toBe(3);
      expect(client.execs).toHaveLength(4);
      expect(client.execs[3]?.env.DSH_YAWN_CHECKPOINT_COMMIT).toBe(COMMIT);
      expect(new Uint8Array(client.execs[3]?.stdin ?? [])).toEqual(BUNDLE);
      expect(store.get("session-one")?.state).toBe("running");
    });

    it("fails the turn without provisioning when the bundle is gone", async () => {
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      queueSave(backend.client);
      await engine.hibernate("session-one");
      await rm(bundlePath());

      await expect(
        engine.ensureRunning("session-one", async () => REPOSITORY),
      ).rejects.toThrow(/checkpoint of session session-one is missing/);
      expect(backend.provisions).toBe(1);
      expect(store.get("session-one")?.state).toBe("checkpointed");
    });

    it("reconnects to the runner after a host restart so hooks and the save both see it", async () => {
      const seen: string[] = [];
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);

      const restarted = await engineFor(store, backend);
      restarted.addHooks({
        beforeHibernate: async () => {
          seen.push("hibernate");
        },
        beforeCheckpoint: async ({ client }) => {
          seen.push(
            `checkpoint:${String((client as unknown) === backend.client)}`,
          );
        },
      });
      queueSave(backend.client, `\n${COMMIT}\n`);
      await restarted.hibernate("session-one");
      // Only the checkpoint hook fires, with the reconnected runner.
      expect(seen).toEqual(["checkpoint:true"]);
      expect(backend.client.execs).toHaveLength(2);
      expect(store.get("session-one")).toMatchObject({
        state: "checkpointed",
        checkpoint: { commit: COMMIT },
      });
      // A commit the remote already has needs no bundle; the file still marks
      // the checkpoint as complete.
      expect((await readFile(bundlePath())).byteLength).toBe(0);
    });

    it("drops the record when the sandbox vanished before the save", async () => {
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      // A host restart forgets the runner client; the build has since ended.
      backend.running = false;
      const restarted = await engineFor(store, backend);
      await restarted.hibernate("session-one");
      expect(backend.client.execs).toHaveLength(0);
      expect(store.get("session-one")).toBeUndefined();
    });

    it("never touches the backend again for a checkpointed record", async () => {
      await engine.initialize();
      await engine.ensureRunning("session-one", async () => REPOSITORY);
      queueSave(backend.client, `\n${COMMIT}\n`);
      await engine.hibernate("session-one");
      expect(backend.destroys).toBe(1);

      // Boot: no deadline to set on a sandbox that no longer exists.
      const restarted = await engineFor(store, backend);
      await restarted.initialize();
      expect(backend.expiries).toBe(0);
      expect(store.get("session-one")?.state).toBe("checkpointed");

      // Expiry: the record and its bundle go, without a second destroy.
      const record = store.get("session-one");
      if (record?.state !== "checkpointed") {
        throw new Error("expected a checkpointed record");
      }
      await store.set({ ...record, expiresAt: new Date(0).toISOString() });
      const expired = await engineFor(store, backend);
      await expired.initialize();
      expect(store.get("session-one")).toBeUndefined();
      expect(backend.destroys).toBe(1);
      expect(existsSync(bundlePath())).toBe(false);
    });
  });
});
