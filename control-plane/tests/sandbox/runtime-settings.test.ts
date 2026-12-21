import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Volatile } from "@deepseek-ai/cosmokit";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  resolveDegradingRuntime,
  type ProfileConfig,
  type RuntimeConfig,
} from "../../src/sandbox/config.js";
import { SandboxManager } from "../../src/sandbox/manager/index.js";
import { ProfileRegistry } from "../../src/sandbox/manager/profile-registry.js";
import { RuntimeSettings } from "../../src/sandbox/manager/runtime-settings.js";
import { FakeBackend, gatewayFor } from "../support/fakes.js";

/** A stand-in for the Loader's volatile reference over one field. */
function setting<T>(initial: T | undefined): {
  ref: Volatile<T | undefined>;
  set(value: T | undefined): void;
} {
  let current = initial;
  return {
    ref: { get: () => current } as Volatile<T | undefined>,
    set(value) {
      current = value;
    },
  };
}

/**
 * The runtime settings slice over the row's volatile config: the settings
 * form writes through the Loader's volatile update, so a write is a new
 * value behind the same references, and the manager sees it on its next
 * read.
 */
describe("sandbox-manager settings", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-settings-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("does not describe the live profile backend while a cached runner remains", async () => {
    class NamedFakeBackend extends FakeBackend {
      constructor(readonly name: string) {
        super();
      }
    }
    const ctx = new Context();
    const oldBackend = new NamedFakeBackend("kas");
    oldBackend.capabilities.supportsHibernate = true;
    oldBackend.capabilities.wakeKeepsFilesystem = false;
    const newBackend = new NamedFakeBackend("docker");
    newBackend.capabilities.supportsHibernate = true;
    newBackend.capabilities.wakeKeepsFilesystem = true;
    const backends: Record<string, FakeBackend> = { standard: oldBackend };
    const credentials = { resolve: async () => undefined };
    const profiles = setting<Record<string, ProfileConfig>>({
      standard: {
        backend: "kas",
        namespace: "dsh-yawn",
        warmPool: "dsh-yawn-universal",
        workspace: "/workspace/repository",
        readyTimeoutMs: 3000,
      },
    });
    const manager = new SandboxManager(
      ctx,
      {
        profiles: profiles.ref,
        defaultProfile: setting<string>(undefined).ref,
        idleMs: setting<number>(60_000).ref,
        expiresAfterMs: setting<number>(60_000).ref,
        stateDir: directory,
        repository: "https://github.com/example/public.git",
      },
      {
        backends,
        gateway: gatewayFor(oldBackend),
        credentials,
      },
    );
    const agent = {
      id: "session-one",
      session: { header: {} },
    } as unknown as Agent;
    const first = await manager.ensureRunning(agent);
    expect(manager.sandboxCapabilitiesFor(agent)?.wakeKeepsFilesystem).toBe(
      false,
    );

    profiles.set({
      standard: { backend: "docker", workspace: "/workspace/repository" },
    });
    backends.standard = newBackend;
    const cached = await manager.ensureRunning(agent);
    expect(cached).toBe(first);
    expect(oldBackend.provisions).toBe(1);
    expect(newBackend.provisions).toBe(0);
    expect(manager.sandboxCapabilitiesFor(agent)).toBeUndefined();
  });

  it("keeps the provisioned platform across a profile platform edit", async () => {
    const ctx = new Context();
    const backend = new FakeBackend();
    const credentials = { resolve: async () => undefined };
    const profiles = setting<Record<string, ProfileConfig>>({
      standard: { backend: "docker", workspace: "/workspace/repository" },
    });
    const manager = new SandboxManager(
      ctx,
      {
        profiles: profiles.ref,
        defaultProfile: setting<string>(undefined).ref,
        idleMs: setting<number>(60_000).ref,
        expiresAfterMs: setting<number>(60_000).ref,
        stateDir: directory,
        repository: "https://github.com/example/public.git",
      },
      {
        backends: { standard: backend },
        gateway: gatewayFor(backend),
        credentials,
      },
    );
    const agent = {
      id: "session-one",
      session: { header: {} },
    } as unknown as Agent;
    await manager.ensureRunning(agent);
    expect(manager.platformForAgent(agent)).toBe("linux");

    profiles.set({
      standard: {
        backend: "docker",
        workspace: "/workspace/repository",
        platform: "macos",
      },
    });
    await manager.ensureRunning(agent);
    expect(manager.platformForAgent(agent)).toBe("linux");

    const newAgent = {
      id: "session-two",
      session: { header: {} },
    } as unknown as Agent;
    await manager.ensureRunning(newAgent);
    expect(manager.platformForAgent(newAgent)).toBe("macos");
  });

  it("does not keep an invalid backend change selectable for fresh sessions", async () => {
    const ctx = new Context();
    const backend = new FakeBackend();
    const credentials = { resolve: async () => undefined };
    const profiles = setting<Record<string, ProfileConfig>>({
      standard: {
        backend: "buildkite",
        organization: "acme",
        pipeline: "dsh-yawn",
        controlPlaneUrl: "wss://dsh.example.com/tunnel",
        workspace: "/tmp/dsh-yawn/repository",
      },
    });
    const manager = new SandboxManager(
      ctx,
      {
        profiles: profiles.ref,
        defaultProfile: setting<string>(undefined).ref,
        idleMs: setting<number>(60_000).ref,
        expiresAfterMs: setting<number>(60_000).ref,
        stateDir: directory,
        repository: "https://github.com/example/public.git",
      },
      {
        backends: { standard: backend },
        gateway: gatewayFor(backend),
        credentials,
      },
    );
    expect(
      (await manager.getSessionProfile("session-one")).profiles.map(
        (profile) => profile.name,
      ),
    ).toEqual(["standard"]);

    profiles.set({
      standard: {
        backend: "kas",
        namespace: "dsh-yawn",
        warmPool: "dsh-yawn-universal",
        readyTimeoutMs: 3000,
        workspace: "/tmp/dsh-yawn/repository",
      },
    });
    expect(
      (await manager.getSessionProfile("session-two")).profiles.map(
        (profile) => profile.name,
      ),
    ).toEqual([]);
    const agent = {
      id: "session-two",
      session: { header: {} },
    } as unknown as Agent;
    await expect(manager.ensureRunning(agent)).rejects.toThrow(
      /no sandbox profile is configured/,
    );
    expect(backend.provisions).toBe(0);
  });

  it("pins the workspace while a sandbox is provisioning", async () => {
    class DelayedBackend extends FakeBackend {
      private startedResolve!: () => void;
      readonly started = new Promise<void>((resolve) => {
        this.startedResolve = resolve;
      });
      private releaseResolve!: () => void;
      readonly release = new Promise<void>((resolve) => {
        this.releaseResolve = resolve;
      });
      override async provision(spec: Parameters<FakeBackend["provision"]>[0]) {
        this.startedResolve();
        await this.release;
        return super.provision(spec);
      }
      unblock(): void {
        this.releaseResolve();
      }
    }
    const ctx = new Context();
    const backend = new DelayedBackend();
    const credentials = { resolve: async () => undefined };
    const profiles = setting<Record<string, ProfileConfig>>({
      standard: {
        backend: "docker",
        workspace: "/tmp/old/repository",
      },
    });
    const manager = new SandboxManager(
      ctx,
      {
        profiles: profiles.ref,
        defaultProfile: setting<string>(undefined).ref,
        idleMs: setting<number>(60_000).ref,
        expiresAfterMs: setting<number>(60_000).ref,
        stateDir: directory,
        repository: "https://github.com/example/public.git",
      },
      {
        backends: { standard: backend },
        gateway: gatewayFor(backend),
        credentials,
      },
    );
    const agent = {
      id: "session-one",
      session: { header: {} },
    } as unknown as Agent;
    const running = manager.ensureRunning(agent);
    await backend.started;
    profiles.set({
      standard: {
        backend: "docker",
        workspace: "/tmp/new/repository",
      },
    });
    expect(manager.workspaceForSession("session-one")).toBe(
      "/tmp/old/repository",
    );
    backend.unblock();
    await running;
    expect(backend.client.setupRequests[0]?.workspace).toBe(
      "/tmp/old/repository",
    );
    expect(manager.workspaceForSession("session-one")).toBe(
      "/tmp/old/repository",
    );
  });

  it("applies a profile added through the settings form without a restart", async () => {
    const ctx = new Context();
    const standard = new FakeBackend();
    // An empty credential store: Buildkite tokens resolve per request, so a
    // profile can be added and applied before its token is entered.
    const credentials = { resolve: async () => undefined };
    const profiles = setting<Record<string, ProfileConfig>>({
      standard: { backend: "docker" },
    });
    const manager = new SandboxManager(
      ctx,
      {
        profiles: profiles.ref,
        defaultProfile: setting<string>(undefined).ref,
        idleMs: setting<number>(60_000).ref,
        expiresAfterMs: setting<number>(60_000).ref,
        stateDir: directory,
      },
      { backends: { standard }, gateway: gatewayFor(standard), credentials },
    );

    const names = async () =>
      (await manager.getSessionProfile("session-one")).profiles
        .map((profile) => profile.name)
        .sort();
    expect(await names()).toEqual(["standard"]);

    profiles.set({
      standard: { backend: "docker" },
      large: { backend: "docker", image: "dsh-runner:dev" },
    });
    expect(await names()).toEqual(["large", "standard"]);
    const view = await manager.getSessionProfile("session-one");
    expect(view.selected).toBe("standard");
  });
});

describe("ProfileRegistry.update", () => {
  it("keeps a backend whose profile is unchanged and rebuilds the rest", () => {
    const kept = new FakeBackend();
    const standard = {
      name: "standard",
      backend: "docker" as const,
      image: "default-image",
      controlPlaneUrl: "ws://host.docker.internal:8081/tunnel",
    };
    const registry = new ProfileRegistry(
      { standard },
      { standard: kept },
      "token",
    );

    registry.update({
      standard,
      large: { ...standard, name: "large", image: "dsh-runner:dev" },
    });
    expect(registry.backendOf("standard")).toBe(kept);
    const built = registry.backendOf("large");
    expect(built).toBeDefined();

    // An edited profile gets a rebuilt backend — the replacement for
    // `standard` stays authoritative for its name, so prove the rebuild on
    // `large`, which this registry builds itself.
    registry.update({
      standard,
      large: { ...standard, name: "large", image: "dsh-runner:next" },
    });
    expect(registry.backendOf("standard")).toBe(kept);
    expect(registry.backendOf("large")).not.toBe(built);

    registry.update({ standard });
    expect(registry.backendOf("large")).toBeUndefined();
  });
});

describe("ProfileRegistry backend identity", () => {
  it("keeps the Docker backend alive across a workspace edit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dsh-yawn-registry-"));
    try {
      const commandLog = join(directory, "docker-commands.jsonl");
      const docker = join(directory, "fake-docker.mjs");
      await writeFile(
        docker,
        `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(commandLog)}, JSON.stringify(args) + "\\n");
if (args[0] === "run") process.stdout.write("container-one\\n");
`,
        { mode: 0o700 },
      );
      const profile = {
        backend: "docker" as const,
        image: "runner:test",
        binary: docker,
        controlPlaneUrl: "ws://host.docker.internal:8081/tunnel",
        workspace: "/tmp/old/repository",
      };
      let source: RuntimeConfig = { profiles: { standard: profile } };
      const initial = resolveDegradingRuntime(source, 8081).runtime;
      const holder = new RuntimeSettings(initial, [], () => source, 8081);
      const registry = new ProfileRegistry(
        initial.profiles,
        undefined,
        "token",
      );
      const backend = registry.backendOf("standard");
      if (backend === undefined) {
        throw new Error("missing backend");
      }
      const handle = await backend.provision({
        sessionId: "session-one",
        repositoryUrl: "https://example.invalid/repo.git",
      });
      await backend.hibernate(handle.reference);
      await backend.expireAt(handle.reference, new Date(Date.now() + 100));

      source = {
        profiles: {
          standard: { ...profile, workspace: "relative/path" },
        },
      };
      expect(holder.profiles.standard).toBeUndefined();
      registry.update(holder.profiles);
      expect(registry.profile("standard")).toBeUndefined();
      expect(registry.backendOf("standard")).toBeUndefined();

      source = {
        profiles: {
          standard: { ...profile, workspace: "/tmp/new/repository" },
        },
      };
      registry.update(holder.profiles);
      expect(registry.profile("standard")?.workspace).toBe(
        "/tmp/new/repository",
      );
      expect(registry.backendOf("standard")).toBe(backend);
      await backend.wake(handle.reference);
      await new Promise((resolve) => setTimeout(resolve, 180));
      const commands = (await readFile(commandLog, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]);
      expect(commands.some((args) => args[0] === "rm")).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("ProfileRegistry dormant backends", () => {
  it("rebuilds a KAS backend when its profile is removed and re-added", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dsh-yawn-kas-registry-"));
    try {
      const kubeconfig = join(directory, "kubeconfig.yaml");
      await writeFile(
        kubeconfig,
        `apiVersion: v1
kind: Config
clusters:
- name: test
  cluster:
    server: https://127.0.0.1:6443
contexts:
- name: test
  context:
    cluster: test
    user: test
current-context: test
users:
- name: test
  user:
    token: dummy
`,
      );
      const profile = {
        name: "cluster",
        backend: "kas" as const,
        namespace: "dsh-yawn",
        warmPool: "dsh-yawn-universal",
        workspace: "/workspace/repository",
        readyTimeoutMs: 3000,
        kubeconfig,
      };
      const registry = new ProfileRegistry(
        { cluster: profile },
        undefined,
        "token",
      );
      const first = registry.backendOf("cluster");
      expect(first?.name).toBe("kas");
      registry.update({});
      expect(registry.backendOf("cluster")).toBeUndefined();
      registry.update({ cluster: profile });
      const again = registry.backendOf("cluster");
      expect(again?.name).toBe("kas");
      expect(again).not.toBe(first);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("RuntimeSettings", () => {
  it("re-resolves on every read", () => {
    const initial = resolveDegradingRuntime(
      { profiles: {}, idleMs: 60_000, expiresAfterMs: 604_800_000 },
      8081,
    ).runtime;
    let source: RuntimeConfig = { ...initial, idleMs: 120_000 };
    const holder = new RuntimeSettings(initial, [], () => source, 8081);
    expect(holder.idleMs).toBe(120_000);
    expect(holder.expiresAfterMs).toBe(604_800_000);
    source = { ...initial, idleMs: 240_000 };
    expect(holder.idleMs).toBe(240_000);
  });

  it("degrades one broken piece without freezing the rest of the slice", () => {
    const initial = resolveDegradingRuntime(
      { profiles: { standard: { backend: "docker" } }, idleMs: 60_000 },
      8081,
    ).runtime;
    let source: RuntimeConfig = {
      profiles: {
        standard: { backend: "docker" },
        broken: {
          backend: "docker",
          controlPlaneUrl: "not a WebSocket URL",
        },
      },
      idleMs: 120_000,
    };
    const warnings: string[][] = [];
    const holder = new RuntimeSettings(
      initial,
      [],
      () => source,
      8081,
      (batch) => warnings.push(batch),
    );

    // The broken profile drops alone; the valid pieces of the same slice,
    // including the new timer, still apply. Boot resolves the same way.
    expect(Object.keys(holder.profiles)).toEqual(["standard"]);
    expect(holder.idleMs).toBe(120_000);
    expect(warnings).toEqual([
      [expect.stringContaining("ignoring sandbox profile broken")],
    ]);

    // A later valid edit lands even while the broken profile stays put, and
    // reads do not repeat the warning.
    source = { ...source, idleMs: 240_000 };
    expect(holder.idleMs).toBe(240_000);
    expect(warnings).toHaveLength(1);

    // A clean slice clears the warning state, so a new bad piece warns again.
    source = { profiles: {}, idleMs: 300_000 };
    expect(holder.idleMs).toBe(300_000);
    expect(warnings).toHaveLength(1);
    source = { profiles: {}, idleMs: -1 };
    // Boot parity: a bad timer restores its default rather than the previous
    // value, exactly what a restart would come up with.
    expect(holder.idleMs).toBe(600_000);
    expect(warnings).toHaveLength(2);
  });

  it("seeds the warning state from boot so the same slice is not logged twice", () => {
    const initial = resolveDegradingRuntime({ profiles: {} }, 8081).runtime;
    const source: RuntimeConfig = {
      profiles: {
        broken: {
          backend: "docker",
          controlPlaneUrl: "not a WebSocket URL",
        },
      },
    };
    // What boot logged for this exact slice, derived the same way.
    const bootWarnings = resolveDegradingRuntime(source, 8081).warnings;
    expect(bootWarnings).toHaveLength(1);
    const warnings: string[][] = [];
    const holder = new RuntimeSettings(
      initial,
      bootWarnings,
      () => source,
      8081,
      (batch) => warnings.push(batch),
    );
    expect(Object.keys(holder.profiles)).toEqual([]);
    expect(warnings).toHaveLength(0);
  });
});
