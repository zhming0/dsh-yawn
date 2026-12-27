import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";

import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import { afterEach, beforeEach } from "vitest";

import { CredentialBroker } from "../../src/credentials/broker.js";
import { FileType } from "../../src/gen/dsh/yawn/v1/runner_pb.js";
import type { RunnerClient } from "../../src/core/runner-client.js";
import type { RunnerGateway } from "../../src/core/tunnel.js";
import type {
  BackendReference,
  SandboxBackend,
  SandboxSpec,
} from "../../src/core/types.js";

/** Test doubles shared by the test suites. */
export class FakeWorkspaceRegistry {
  readonly creates: Array<{ path: string; title?: string }> = [];
  readonly archivedSessionIds: string[] = [];
  private readonly rows: Array<{
    id: string;
    title: string;
    defaultEnvironmentId: string;
    path: string;
    sessionIds: string[];
  }> = [];
  private next = 0;

  readonly environments = {
    mainDirectory: (id: string): string => {
      const row = this.rows.find((entry) => entry.defaultEnvironmentId === id);
      if (row === undefined) {
        throw new Error(`unknown environment ${id}`);
      }
      return row.path;
    },
  };

  async create(path: string, title?: string) {
    this.creates.push(title === undefined ? { path } : { path, title });
    const existing = this.rows.find((row) => row.path === path);
    if (existing !== undefined) {
      return this.entity(existing);
    }
    const row = {
      id: `workspace-${this.next}`,
      title: title ?? path,
      defaultEnvironmentId: `environment-${this.next}`,
      path,
      sessionIds: [],
    };
    this.next += 1;
    this.rows.push(row);
    return this.entity(row);
  }

  get(id: string) {
    const row = this.rows.find((entry) => entry.id === id);
    return row === undefined ? undefined : this.entity(row);
  }

  list() {
    return this.rows.map((row) => this.entity(row));
  }

  private entity(row: {
    id: string;
    title: string;
    defaultEnvironmentId: string;
    sessionIds: string[];
  }) {
    return {
      id: row.id,
      title: row.title,
      defaultEnvironmentId: row.defaultEnvironmentId,
      sessionIds: row.sessionIds,
    };
  }
}

export interface FakeExec {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: Uint8Array;
}

export class FakeRunnerClient {
  setups = 0;
  healthy = true;
  secrets: Record<string, string> = {};
  readonly treeRequests: unknown[] = [];
  /** Every exec request, in order. */
  readonly execs: FakeExec[] = [];
  /** Replies for exec calls, consumed in order; the default succeeds silently. */
  readonly execReplies: Array<{
    stdout?: string | Uint8Array;
    exitCode?: number;
  }> = [];
  readonly setupRequests: Array<{ revision: string; workspace: string }> = [];
  /** The clone URL of each setup call, in order. */
  readonly setupRepositoryUrls: string[] = [];
  /** Every resolvePath request, in order. */
  readonly resolveRequests: Array<{ path: string; cwd: string }> = [];
  /** Every terminal request message, in order. */
  readonly terminalRequests: unknown[] = [];
  readonly terminals: {
    terminal: (
      requests: AsyncIterable<{
        control?: { case?: string; value?: unknown };
      }>,
    ) => AsyncIterable<{ event: { case: string; value: unknown } }>;
  };

  constructor() {
    const terminalRequests = this.terminalRequests;
    this.terminals = {
      terminal: async function* (requests) {
        for await (const message of requests) {
          terminalRequests.push(message);
          if (message.control?.case === "start") {
            yield { event: { case: "started", value: { pid: 7n } } };
            yield {
              event: { case: "exited", value: { exitCode: 0, signal: "" } },
            };
            yield { event: { case: "closed", value: {} } };
          }
        }
      },
    };
  }

  async health() {
    if (!this.healthy) {
      throw new Error("runner is unavailable");
    }
    return { sandboxId: "sandbox-one", setupComplete: this.setups > 0 };
  }

  /** What the machine reports for the Sandbox tab. */
  async sandboxStatus() {
    return {
      sandboxId: "sandbox-one",
      hostname: "sandbox-one-host",
      osName: "Debian GNU/Linux 13 (trixie)",
      kernelVersion: "6.8.0",
      architecture: "amd64",
      cpuCount: 4,
      memoryTotalBytes: 2n * 1024n ** 3n,
      workspaceDiskUsedBytes: 1024n ** 3n,
      workspaceDiskTotalBytes: 8n * 1024n ** 3n,
      filesystemDiskUsedBytes: 3n * 1024n ** 3n,
      filesystemDiskTotalBytes: 16n * 1024n ** 3n,
      uptimeSeconds: 90n,
    };
  }

  async resolvePath(request: { path: string; cwd: string }) {
    this.resolveRequests.push({ path: request.path, cwd: request.cwd });
    return {
      canonicalPath: posix.resolve(request.cwd, request.path),
      displayPath: request.path,
    };
  }

  async setSecrets(secrets: Record<string, string>) {
    this.secrets = secrets;
  }
  /** Every credential push, in order, as the control plane resolved them. */
  readonly gitCredentials: Array<{
    host: string;
    username: string;
    password: string;
  }> = [];
  async setGitCredentials(
    credentials: {
      host: string;
      username: string;
      password: string;
    }[],
  ) {
    this.gitCredentials.push(...credentials);
  }

  async setup(request: {
    repositoryUrl: string;
    revision: string;
    workspace: string;
  }) {
    this.setups += 1;
    this.setupRepositoryUrls.push(request.repositoryUrl);
    this.setupRequests.push({
      revision: request.revision,
      workspace: request.workspace,
    });
    return { ran: this.setups === 1 };
  }

  async tree(request: unknown) {
    this.treeRequests.push(request);
    return {
      entries: [
        { relativePath: "src", type: FileType.DIRECTORY },
        { relativePath: "src/index.ts", type: FileType.REGULAR },
        { relativePath: "link", type: FileType.UNSPECIFIED },
      ],
      truncated: false,
    };
  }

  async *exec(request: FakeExec) {
    this.execs.push(request);
    const reply = this.execReplies.shift() ?? {};
    yield { event: { case: "started" as const, value: { pid: 1n } } };
    if (reply.stdout !== undefined) {
      yield {
        event: {
          case: "stdout" as const,
          value:
            typeof reply.stdout === "string"
              ? new TextEncoder().encode(reply.stdout)
              : reply.stdout,
        },
      };
    }
    yield {
      event: {
        case: "exited" as const,
        value: { exitCode: reply.exitCode ?? 0, signal: "" },
      },
    };
  }
}

export class FakeBackend implements SandboxBackend {
  readonly name: string = "fake";
  readonly capabilities = {
    supportsHibernate: true,
    wakeKeepsFilesystem: true,
  };
  readonly client = new FakeRunnerClient();
  provisions = 0;
  hibernations = 0;
  wakes = 0;
  destroys = 0;
  expiries = 0;
  running = false;
  /** Thrown by the next wake, then cleared. */
  wakeFailure: Error | undefined;
  /** Thrown by the next destroy, then cleared. */
  destroyFailure: Error | undefined;
  readonly repositoryUrls: string[] = [];
  /** How many times the manager started this backend's early work. */
  preparations = 0;

  async provision(spec: SandboxSpec) {
    this.provisions += 1;
    this.repositoryUrls.push(spec.repositoryUrl);
    this.running = true;
    return { sandboxId: "sandbox-one", reference: { id: "one" } };
  }

  async prepare() {
    this.preparations += 1;
  }

  async hibernate() {
    this.hibernations += 1;
    this.running = false;
  }

  async wake(reference: BackendReference) {
    if (this.wakeFailure !== undefined) {
      const failure = this.wakeFailure;
      this.wakeFailure = undefined;
      throw failure;
    }
    this.wakes += 1;
    this.running = true;
    this.client.healthy = true;
    return { sandboxId: "sandbox-one", reference };
  }

  async destroy() {
    this.destroys += 1;
    if (this.destroyFailure !== undefined) {
      const failure = this.destroyFailure;
      this.destroyFailure = undefined;
      throw failure;
    }
    this.running = false;
  }

  async expireAt() {
    this.expiries += 1;
  }

  async health() {
    return this.running;
  }
}

/**
 * A fake backend whose destroy waits until the test releases it, so a test
 * can act while cleanup is in flight.
 */
export class DelayedDestroyBackend extends FakeBackend {
  private readonly started = deferred();
  private readonly gate = deferred();
  readonly destroyStarted = this.started.promise;
  readonly destroyGate = this.gate.promise;
  override async destroy() {
    this.started.resolve();
    await this.destroyGate;
    return super.destroy();
  }
  releaseDestroy(): void {
    this.gate.resolve();
  }
}

/** A promise whose resolution is controlled by the test. */
export function deferred(): {
  promise: Promise<void>;
  resolve(): void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** A minimal live agent; `session` fields can be extended per test. */
export function fakeAgent(
  id = "session-one",
  options: {
    header?: Record<string, unknown>;
    session?: Record<string, unknown>;
    extra?: Record<string, unknown>;
  } = {},
): Agent {
  return {
    ...options.extra,
    id,
    session: {
      header: options.header ?? {},
      ...options.session,
    },
  } as unknown as Agent;
}

/** Stands in for the tunnel: every wait resolves to the fake runner. */
export function gatewayFor(backend: FakeBackend): RunnerGateway {
  return {
    waitFor: async () => backend.client as unknown as RunnerClient,
    drop() {},
  };
}

/**
 * Remove a test's state directory, retrying while a write the manager started
 * in the background (a frozen MCP choice, for one) is still landing.
 */
export async function removeDirectory(directory: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt === 4) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** Let queued microtasks and immediates run. */
export function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** A broker over one file, already loaded. */
export async function openBroker(path: string): Promise<CredentialBroker> {
  const broker = new CredentialBroker({ path });
  await broker.initialize();
  return broker;
}

/** A fake agent whose injected tools scope records registrations. */
export function toolsAgent(
  options: {
    id?: string;
    header?: Record<string, unknown>;
  } = {},
): { agent: Agent; registered: string[] } {
  const registered: string[] = [];
  const agent = {
    id: options.id ?? "session-1",
    session: { header: options.header ?? {} },
    ctx: {
      inject: (_services: string[], callback: (scope: unknown) => void) => {
        const effects: Array<() => void> = [];
        const scopedTools = {
          register: (definition: ToolDefinition) => {
            registered.push(definition.name);
            return () => {
              const index = registered.indexOf(definition.name);
              if (index >= 0) {
                registered.splice(index, 1);
              }
            };
          },
        };
        callback({
          tools: scopedTools,
          effect: (factory: () => () => void) => {
            effects.push(factory());
          },
        });
        return {
          dispose: () => {
            for (const dispose of effects.splice(0)) {
              dispose();
            }
          },
        };
      },
    },
  } as unknown as Agent;
  return { agent, registered };
}

/**
 * Register beforeEach/afterEach hooks that give each test its own directory.
 * Call it before any other hooks in the suite; `assign` stores the path.
 */
export function useTempDirectory(
  prefix: string,
  assign: (directory: string) => void,
): void {
  let directory = "";
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), prefix));
    assign(directory);
  });
  afterEach(async () => {
    await removeDirectory(directory);
  });
}

/** A factory for tests that create one or more temp directories per test. */
export function tempDirectoryFactory(prefix: string): () => Promise<string> {
  const directories: string[] = [];
  afterEach(async () => {
    for (const directory of directories.splice(0)) {
      await rm(directory, { recursive: true, force: true });
    }
  });
  return async () => {
    const directory = await mkdtemp(join(tmpdir(), prefix));
    directories.push(directory);
    return directory;
  };
}
