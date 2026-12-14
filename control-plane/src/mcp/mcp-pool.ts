import type { Context } from "@deepseek-ai/cordis";
import * as mcpClient from "@deepseek-ai/dsh-mcp-client";
import type { ToolsService } from "@deepseek-ai/dsh-tools";

import type { McpServerView, McpTestResult } from "./mcp-remote.js";
import type { McpServerEntry, McpServerStore } from "./mcp-store.js";
import { isToolOfServer, validateMcpServerEntry } from "./mcp-store.js";

/** A connection test may wait this long for the MCP handshake. */
const testTimeoutMs = 15_000;

/**
 * Reported when a mount settled and later lost every tool. The mcp-client
 * unregisters a server's tools once its reconnect budget runs out, and its
 * fiber never settles again, so the registry is the only signal left.
 */
const noToolsRegistered =
  "no tools are registered — the connection was lost or the server advertises none";

export type McpClientConfig = mcpClient.StreamableHttpConfig;

/** The part of a Cordis fiber this pool uses: startup settlement and disposal. */
export interface McpMount {
  settled: PromiseLike<void>;
  dispose(): Promise<void>;
}

export interface McpPoolOptions {
  ctx: Context;
  store: McpServerStore;
  warn: (message: string) => void;
  /** Replacement client mount for tests; defaults to a real Cordis fiber. */
  mount?: (config: McpClientConfig) => McpMount;
}

interface LiveMount {
  entry: McpServerEntry;
  token: string | undefined;
  /**
   * Every fiber this entry started, in start order. A failed first mount can
   * be replaced by a reconnect mount, so the entry has to keep the first one
   * to dispose rather than dropping it in favour of its replacement.
   */
  fibers: Set<McpMount>;
  status: "starting" | "connected" | "error";
  error?: string;
  /** Set the moment the entry stops being wanted, before any await. */
  retired: boolean;
}

/**
 * Owns the live mcp-client mounts for the stored servers. One mount is one
 * Cordis fiber; reconciling against the store mounts, disposes, and remounts
 * as the configuration changes, without ever blocking on a server handshake.
 */
export class McpPool {
  private readonly ctx: Context;
  private readonly store: McpServerStore;
  private readonly warn: (message: string) => void;
  private readonly mount: (config: McpClientConfig) => McpMount;
  private readonly mounts = new Map<string, LiveMount>();
  /** Probe names in flight; they are not store entries, so sync ignores them. */
  private readonly probes = new Set<string>();
  /** Serializes mount changes; see {@link serialize}. */
  private chain: Promise<unknown> = Promise.resolve();
  private probeCount = 0;

  constructor(options: McpPoolOptions) {
    this.ctx = options.ctx;
    this.store = options.store;
    this.warn = options.warn;
    this.mount =
      options.mount ?? ((config) => mountClient(options.ctx, config));
  }

  /** Reconcile every live mount with the stored configuration. */
  async sync(): Promise<void> {
    await this.serialize(() => this.reconcile());
  }

  /**
   * Run one mount-changing operation at a time. Callers reconcile on every
   * list, and the Web page polls while a mount settles, so two runs could
   * otherwise interleave a dispose with a mount for the same server.
   */
  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async reconcile(): Promise<void> {
    await this.store.refresh();
    const wanted = new Map(
      this.store.list().map((entry) => [entry.serverName, entry]),
    );
    for (const [serverName, live] of [...this.mounts]) {
      const entry = wanted.get(serverName);
      // `mountable` rather than `enabled`: a server switched to OAuth before
      // its first sign-in keeps the token it had (none), so only this tells
      // the old credential-less mount to go.
      if (
        entry === undefined ||
        !this.mountable(entry) ||
        live.entry.url !== entry.url ||
        live.token !== this.store.tokenFor(serverName)
      ) {
        await this.unmount(serverName);
      }
    }
    for (const entry of wanted.values()) {
      if (!this.mountable(entry) || this.mounts.has(entry.serverName)) {
        continue;
      }
      this.mountEntry(entry);
    }
  }

  /**
   * An OAuth server without a usable access token stays unmounted until the
   * operator signs in: a mount would only fail its handshake with 401.
   */
  private mountable(entry: McpServerEntry): boolean {
    return (
      entry.enabled &&
      (entry.auth !== "oauth" ||
        this.store.tokenFor(entry.serverName) !== undefined)
    );
  }

  /** Browser-facing status for every stored server, sorted by name. */
  views(): McpServerView[] {
    const entries = this.store.list();
    // One registry read shared by every row: each call resolves every
    // registration in the scope chain, so asking per server multiplies that
    // cost by the number of connected servers, and this runs on every New
    // Session. No mount means no counts to project, which is the common case.
    const names = entries.some((entry) => this.mounts.has(entry.serverName))
      ? this.toolNames()
      : [];
    return entries.map((entry) => {
      const live = this.mounts.get(entry.serverName);
      const authorization =
        entry.auth === "oauth"
          ? this.store.oauthStatus(entry.serverName)
          : undefined;
      const tools =
        live === undefined
          ? []
          : names
              .filter((name) => isToolOfServer(name, entry.serverName))
              .sort();
      const toolCount = tools.length;
      // Tools in the registry outrank a recorded failure: a reconnect that
      // succeeded after the first handshake failed publishes its tools
      // without settling anything, and the row must stop reporting the old
      // error once that happens. The reverse holds too — a mount that settled
      // and then lost its tools is one whose reconnect budget ran out, and
      // calling that connected is the same "connected, no tools" lie the
      // two-phase mount exists to avoid.
      const status =
        live === undefined
          ? entry.enabled && entry.auth === "oauth"
            ? "needs-auth"
            : "disabled"
          : toolCount > 0
            ? "connected"
            : live.status === "connected"
              ? "error"
              : live.status;
      const error =
        status === "error" ? (live?.error ?? noToolsRegistered) : undefined;
      return {
        serverName: entry.serverName,
        url: entry.url,
        auth: entry.auth,
        enabled: entry.enabled,
        offByDefault: entry.offByDefault,
        hasToken: this.store.hasBearerToken(entry.serverName),
        ...(authorization === undefined ? {} : { authorization }),
        status,
        toolCount: status === "connected" ? toolCount : 0,
        tools: status === "connected" ? tools : [],
        ...(error === undefined ? {} : { error }),
      };
    });
  }

  /** Remount one server, so a row can recover after its reconnect budget ran out. */
  async retry(serverName: string): Promise<void> {
    await this.serialize(async () => {
      await this.unmount(serverName);
      const entry = this.store.get(serverName);
      if (entry !== undefined && this.mountable(entry)) {
        this.mountEntry(entry);
      }
    });
  }

  /**
   * Try one unsaved configuration; the probe never outlives the call.
   *
   * The probe is an ordinary mount, so while it lives its `mcp__<probe>__*`
   * tools sit in the shared registry and every session can see and call them,
   * with a token that is not saved yet. Discovery takes milliseconds when it
   * succeeds; a server that never answers holds the probe for the full
   * timeout. Isolating it would need a scoped registry the tools service does
   * not offer, so this is a known, bounded exposure rather than a solved one.
   */
  async testConnection(entry: McpServerEntry): Promise<McpTestResult> {
    validateMcpServerEntry(entry);
    const token = this.probeToken(entry);
    const probeName = this.probeName(entry.serverName);
    let fiber: McpMount | undefined;
    try {
      fiber = this.mount(buildConfig(probeName, entry.url, token, true));
      await withTimeout(fiber.settled, testTimeoutMs);
      return {
        ok: true,
        toolCount: this.toolNames().filter((name) =>
          isToolOfServer(name, probeName),
        ).length,
      };
    } catch (reason) {
      return { ok: false, toolCount: 0, error: describe(reason) };
    } finally {
      this.probes.delete(probeName);
      if (fiber !== undefined) {
        try {
          await fiber.dispose();
        } catch (reason) {
          this.warn(
            `MCP test client for ${entry.serverName} failed to dispose: ${describe(reason)}`,
          );
        }
      }
    }
  }

  /**
   * The token a probe sends: a typed bearer token, else the saved one the
   * same auth mode would keep. An OAuth probe uses the saved sign-in, and
   * only for the URL it authorizes.
   */
  private probeToken(entry: McpServerEntry): string | undefined {
    const saved = this.store.get(entry.serverName);
    const sameMode = saved?.auth === entry.auth;
    switch (entry.auth) {
      case "none":
        return undefined;
      case "bearer":
        if (entry.token !== undefined && entry.token !== "") {
          return entry.token;
        }
        return sameMode ? this.store.tokenFor(entry.serverName) : undefined;
      case "oauth":
        return sameMode && saved.url === entry.url
          ? this.store.tokenFor(entry.serverName)
          : undefined;
    }
  }

  /** Dispose every live mount; one failure does not strand the others. */
  async dispose(): Promise<void> {
    const names = [...this.mounts.keys()];
    const results = await Promise.allSettled(
      names.map((serverName) => this.unmount(serverName)),
    );
    for (const result of results) {
      if (result.status === "rejected") {
        this.warn(
          `MCP client mount failed to dispose: ${describe(result.reason)}`,
        );
      }
    }
  }

  private mountEntry(entry: McpServerEntry): void {
    const token = this.store.tokenFor(entry.serverName);
    const live: LiveMount = {
      entry,
      token,
      fibers: new Set(),
      status: "starting",
      retired: false,
    };
    try {
      // The first mount rejects on a failed handshake, which is the only
      // signal that tells a dead server from a live one. Without it a broken
      // server would settle and be reported as connected with zero tools.
      this.startMount(
        live,
        buildConfig(entry.serverName, entry.url, token, true),
      );
    } catch (reason) {
      live.status = "error";
      live.error = describe(reason);
    }
    this.mounts.set(entry.serverName, live);
    const first = [...live.fibers][0];
    if (first === undefined) {
      return;
    }
    // Settlement must stay off the mounting path; a server handshake can take
    // the MCP SDK's full request timeout.
    void first.settled.then(
      () => {
        live.status = "connected";
      },
      (reason: unknown) => {
        live.status = "error";
        live.error = describe(reason);
        this.retryAfterFailure(entry.serverName, live);
      },
    );
  }

  /** Mount one fiber for an entry and record it for disposal. */
  private startMount(live: LiveMount, config: McpClientConfig): void {
    const fiber = this.mount(config);
    live.fibers.add(fiber);
  }

  /**
   * Replace a failed first mount with a reconnectable one so a server that is
   * briefly unreachable still recovers on its own. The replacement settles
   * immediately (it reports startup errors rather than rejecting), so the
   * failed status stays on screen instead of being overwritten by it.
   */
  private retryAfterFailure(serverName: string, live: LiveMount): void {
    if (live.retired || this.mounts.get(serverName) !== live) {
      return;
    }
    try {
      this.startMount(
        live,
        buildConfig(serverName, live.entry.url, live.token, false),
      );
    } catch (reason) {
      this.warn(
        `MCP client for ${serverName} could not start a reconnect mount: ${describe(reason)}`,
      );
    }
  }

  private async unmount(serverName: string): Promise<void> {
    const live = this.mounts.get(serverName);
    if (live === undefined) {
      return;
    }
    // Retire and clear before the await: a mount whose handshake fails while
    // this disposal is in flight must not start a replacement nothing owns.
    live.retired = true;
    this.mounts.delete(serverName);
    await Promise.allSettled([...live.fibers].map((fiber) => fiber.dispose()));
  }

  /**
   * mcp-client reserves a serverName process-wide, so a probe of an
   * already-mounted server — or of one another probe is testing — needs a
   * name of its own. Probe tools live for the test only and never enter the
   * server's real namespace.
   */
  private probeName(serverName: string): string {
    let name = `probe_${serverName}`.slice(0, 32);
    while (this.mounts.has(name) || this.probes.has(name)) {
      this.probeCount += 1;
      name = `probe_${this.probeCount.toString(36)}`;
    }
    this.probes.add(name);
    return name;
  }

  /** Every registered tool name, when the registry is reachable. */
  private toolNames(): string[] {
    const tools: ToolsService | undefined = this.ctx.get("tools");
    if (tools === undefined) {
      return [];
    }
    try {
      return tools.getAll().map((tool) => tool.name);
    } catch {
      return [];
    }
  }
}

function mountClient(ctx: Context, config: McpClientConfig): McpMount {
  const fiber = ctx.plugin(mcpClient, config);
  return {
    settled: fiber.then(() => undefined),
    dispose: () => fiber.dispose(),
  };
}

function buildConfig(
  serverName: string,
  url: string,
  token: string | undefined,
  failOnStartupError: boolean,
): McpClientConfig {
  return {
    transport: "streamable-http",
    serverName,
    url,
    headers: token === undefined ? {} : { Authorization: `Bearer ${token}` },
    toolCallTimeoutMs: 60_000,
    closeTimeoutMs: 5_000,
    expandTemplates: false,
    failOnStartupError,
    // The manager's own UI loads whole tool sets; our pool keeps every tool
    // eager so the session switches and prompt sections stay unchanged.
    toolLoading: "eager",
    catalogDescriptionMaxLength: 160,
    reconnect: {
      enabled: true,
      initialDelayMs: 500,
      maxDelayMs: 30_000,
      maxAttempts: 10,
    },
  };
}

function withTimeout<T>(value: PromiseLike<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`MCP connection test timed out after ${ms} ms`));
    }, ms);
    Promise.resolve(value).then(
      (result) => {
        clearTimeout(timer);
        resolve(result);
      },
      (reason: unknown) => {
        clearTimeout(timer);
        reject(reason instanceof Error ? reason : new Error(String(reason)));
      },
    );
  });
}

/**
 * Flatten an error and its causes. A failed mount reports only "initial
 * connection or tool synchronization failed" at the top, and the reason a user
 * can act on — a 401, a refused connection — is the cause beneath it.
 */
function describe(reason: unknown): string {
  if (!(reason instanceof Error)) {
    return String(reason);
  }
  const parts = [reason.message];
  const seen = new Set<unknown>([reason]);
  let cause: unknown = reason.cause;
  while (cause instanceof Error && !seen.has(cause) && parts.length < 5) {
    seen.add(cause);
    parts.push(cause.message);
    cause = cause.cause;
  }
  return parts.join(": ");
}
