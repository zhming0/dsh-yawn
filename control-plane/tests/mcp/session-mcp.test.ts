import { readFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { Session, SessionEvent } from "@deepseek-ai/dsh-session";
import { describe, expect, it, vi } from "vitest";

import { SandboxManager } from "../../src/sandbox/manager/index.js";
import { McpChoice } from "../../src/mcp/mcp-choice.js";
import type { McpPool } from "../../src/mcp/mcp-pool.js";
import type { McpServerEntry } from "../../src/mcp/mcp-store.js";
import type { McpServerView } from "../../src/mcp/mcp-remote.js";
import type { SessionStore } from "../../src/core/state-store.js";
import {
  FakeBackend,
  flush,
  gatewayFor,
  useTempDirectory,
} from "../support/fakes.js";
import { mcpServer } from "../support/mcp.js";

let directory = "";
useTempDirectory("dsh-yawn-control-plane-", (value) => {
  directory = value;
});

function server(
  serverName: string,
  overrides: Partial<McpServerView> = {},
): McpServerView {
  return {
    serverName,
    url: `https://${serverName}.example.com/mcp`,
    auth: "none",
    enabled: true,
    offByDefault: false,
    hasToken: false,
    status: "connected",
    toolCount: 3,
    tools: [],
    disabledTools: [],
    ...overrides,
  };
}

/** The saved fields of a view, which is all the choice needs from the store. */
function entry(view: McpServerView): McpServerEntry {
  return {
    serverName: view.serverName,
    url: view.url,
    auth: view.auth,
    enabled: view.enabled,
    offByDefault: view.offByDefault,
    disabledTools: view.disabledTools,
  };
}

function agentFor(
  id: string,
  messages: Array<{ role: string }> = [],
  header: Record<string, unknown> = {},
): Agent {
  return {
    id,
    session: { header, deriveMessages: () => messages },
  } as unknown as Agent;
}

function subagentFor(id: string, parent = "root"): Agent {
  return agentFor(id, [], { origin: "subagent", parentSession: parent });
}

function rootWithChild() {
  return { root: agentFor("root"), child: subagentFor("child") };
}

function managerWith(
  agents: Record<string, Agent>,
  ctx: Context = new Context(),
  views: () => McpServerView[] = () => [
    server("buildkite", {
      toolCount: 2,
      tools: ["mcp__buildkite__cancel_build", "mcp__buildkite__list_builds"],
    }),
    server("notion", { status: "needs-auth", toolCount: 0 }),
    server("off", { enabled: false, status: "disabled", toolCount: 0 }),
  ],
) {
  const backend = new FakeBackend();
  const pool = {
    sync: async () => undefined,
    views,
  } as unknown as McpPool;
  // The manager reads server choices from its store and status from the pool;
  // keep the two in step so the fake pool is enough.
  writeFileSync(
    join(directory, "mcp.json"),
    JSON.stringify({ version: 1, servers: views().map(entry) }),
  );
  return new SandboxManager(
    ctx,
    {
      stateDir: directory,
      repository: "https://github.com/example/public.git",
      profiles: { standard: { backend: "docker" } },
    },
    {
      backends: { standard: backend },
      gateway: gatewayFor(backend),
      mcpPool: pool,
      agentLookup: (sessionId) => agents[sessionId],
    },
  );
}

function watchedManager(
  agents: Record<string, Agent>,
  views?: () => McpServerView[],
) {
  const ctx = new Context();
  const changed = vi.fn();
  ctx.on("sandbox-manager/session-mcp-change", changed);
  return { ctx, changed, manager: managerWith(agents, ctx, views) };
}

function emitTurn(ctx: Context, id: string, type: string): void {
  ctx.emit(
    "session/event",
    { id } as unknown as Session,
    { type, data: { turn: 1 } } as unknown as SessionEvent,
  );
}

/** Let the store's queued write, and any fire-and-forget one, settle. */
describe("session MCP choice", () => {
  it("lists enabled servers and keeps a blank session's choice across restarts", async () => {
    const agents = { blank: agentFor("blank") };
    const { changed, manager } = watchedManager(agents);

    expect(await manager.getSessionMcp("blank")).toEqual({
      servers: [
        {
          serverName: "buildkite",
          status: "connected",
          toolCount: 2,
          tools: [
            "mcp__buildkite__cancel_build",
            "mcp__buildkite__list_builds",
          ],
        },
        { serverName: "notion", status: "needs-auth", toolCount: 0, tools: [] },
      ],
      disabled: [],
      presetHidesMcp: false,
    });
    changed.mockClear();

    await expect(manager.setSessionMcp("blank", ["github"])).rejects.toThrow(
      "unknown MCP server: github",
    );
    expect(
      (await manager.setSessionMcp("blank", ["notion", "notion"])).disabled,
    ).toEqual(["notion"]);
    expect(changed).toHaveBeenCalledTimes(1);
    // Buildkite is still on, so the shared resource tools stay.
    expect(manager.hiddenMcpServers(agents.blank)).toEqual({
      servers: ["notion"],
      disabledTools: [],
      everyServer: false,
    });
    await manager.setSessionMcp("blank", ["buildkite", "notion"]);
    // The disabled `off` server does not count.
    expect(manager.hiddenMcpServers(agents.blank).everyServer).toBe(true);
    await manager.setSessionMcp("blank", ["notion"]);

    const restarted = managerWith(agents);
    expect((await restarted.getSessionMcp("blank")).disabled).toEqual([
      "notion",
    ]);
  });

  it("defers a change made during a turn to the next one", async () => {
    const agents = { root: agentFor("root") };
    const { ctx, changed, manager } = watchedManager(agents);

    // A chosen session, so the first turn's freeze writes nothing.
    await manager.getSessionMcp("root");
    await manager.setSessionMcp("root", []);
    changed.mockClear();

    emitTurn(ctx, "root", "turn/start");
    // The page may change the list at any time; an open turn keeps what it
    // started with and the next one applies the new list.
    expect((await manager.setSessionMcp("root", ["notion"])).disabled).toEqual([
      "notion",
    ]);
    expect(changed).not.toHaveBeenCalled();
    expect(manager.hiddenMcpServers(agents.root)).toEqual({
      servers: [],
      disabledTools: [],
      everyServer: false,
    });

    emitTurn(ctx, "root", "turn/end");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(manager.hiddenMcpServers(agents.root)).toEqual({
      servers: ["notion"],
      disabledTools: [],
      everyServer: false,
    });
  });

  it("applies the last deferred choice when turns overlap", async () => {
    const agents = rootWithChild();
    const { ctx, changed, manager } = watchedManager(agents);

    await manager.getSessionMcp("root");
    await manager.setSessionMcp("root", []);
    changed.mockClear();

    emitTurn(ctx, "root", "turn/start");
    await manager.setSessionMcp("root", ["notion"]);
    emitTurn(ctx, "child", "turn/start");
    emitTurn(ctx, "root", "turn/end");
    expect(changed).not.toHaveBeenCalled();
    // The child is still open, so a second change keeps waiting. The last
    // stored list is the one the next turn must run with.
    await manager.setSessionMcp("root", ["buildkite"]);
    emitTurn(ctx, "child", "turn/end");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(manager.hiddenMcpServers(agents.root).servers).toEqual([
      "buildkite",
    ]);
  });

  it("ignores a turn/end with no open turn", async () => {
    const agents = { root: agentFor("root") };
    const { ctx, changed, manager } = watchedManager(agents);
    await manager.getSessionMcp("root");
    changed.mockClear();

    // A repaired log can pair a turn/end with a start from before a restart.
    emitTurn(ctx, "root", "turn/end");
    expect(changed).not.toHaveBeenCalled();
    expect(manager.hiddenMcpServers(agents.root).servers).toEqual([]);
  });

  it("edits the root session's choice from a subagent session", async () => {
    const agents = rootWithChild();
    const manager = managerWith(agents);
    // A subagent shares the root's mask, so its view edits the root's record;
    // a write under the child's own id would never be read.
    await manager.setSessionMcp("child", ["notion"]);
    expect((await manager.getSessionMcp("root")).disabled).toEqual(["notion"]);
    expect((await manager.getSessionMcp("child")).disabled).toEqual(["notion"]);
  });

  it("marks the choice overridden when the session's preset hides MCP tools", async () => {
    const ctx = new Context();
    // The exclusion row publishes the answer; the manager must not guess it
    // from the tool list, which mirrors the session's own deferred choice too.
    (
      ctx as unknown as {
        provide(name: string, value: unknown): unknown;
      }
    ).provide("mcpToolExclusion", {
      excludes: (agent: Agent) => agent.id === "minimal",
    });
    const manager = managerWith(
      { minimal: agentFor("minimal"), standard: agentFor("standard") },
      ctx,
    );

    expect((await manager.getSessionMcp("minimal")).presetHidesMcp).toBe(true);
    // The fact comes from the policy, not from comparing the tool list with
    // the choice, so a different choice cannot flip it.
    await manager.setSessionMcp("minimal", []);
    expect((await manager.getSessionMcp("minimal")).presetHidesMcp).toBe(true);
    expect((await manager.getSessionMcp("standard")).presetHidesMcp).toBe(
      false,
    );
    // No live agent: the fact is unknown, so the switches stay usable.
    expect((await manager.getSessionMcp("gone")).presetHidesMcp).toBe(false);
  });

  it("keeps the first turn's list until the last overlapping turn ends", async () => {
    const agents = rootWithChild();
    const { ctx, changed, manager } = watchedManager(agents);

    await manager.getSessionMcp("root");
    await manager.setSessionMcp("root", []);
    changed.mockClear();

    emitTurn(ctx, "root", "turn/start");
    await manager.setSessionMcp("root", ["notion"]);
    // A subagent turn opens under the same root; it must keep running on the
    // list the root turn started with, not pick up the deferred change.
    emitTurn(ctx, "child", "turn/start");
    expect(manager.hiddenMcpServers(agents.root).servers).toEqual([]);

    // The child closing is not the last turn, so the change is still waiting.
    emitTurn(ctx, "child", "turn/end");
    expect(changed).not.toHaveBeenCalled();
    expect(manager.hiddenMcpServers(agents.root).servers).toEqual([]);

    emitTurn(ctx, "root", "turn/end");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(manager.hiddenMcpServers(agents.root).servers).toEqual(["notion"]);
  });

  it("tells live agents when the server configuration changes", async () => {
    const { changed, manager } = watchedManager({});
    // Booting the manager announces itself; count only the writes below.
    await manager.getSessionMcp("blank");
    changed.mockClear();

    // Turning a server off by default leaves its mount alone, so no
    // `tools/change` follows; this notice is what updates the tool masks.
    await manager.setMcpServer(mcpServer("stripe", { offByDefault: true }));
    expect(changed).toHaveBeenCalledTimes(1);
    await manager.deleteMcpServer("stripe");
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("tells live agents when it freezes a session's servers", async () => {
    const { ctx, changed, manager } = watchedManager(
      { blank: agentFor("blank") },
      () => [server("stripe", { offByDefault: true })],
    );
    // Booting the manager announces itself; count only the turn below.
    await manager.getSessionMcp("blank");
    changed.mockClear();

    emitTurn(ctx, "blank", "turn/start");
    expect(changed).toHaveBeenCalledTimes(1);
    expect((await manager.getSessionMcp("blank")).disabled).toEqual(["stripe"]);
    // The frozen record outlives the process: a restart reads it back. The
    // write is a background one, so wait for it to land first.
    const statePath = join(directory, "sessions.json");
    await vi.waitFor(async () => {
      const state = JSON.parse(await readFile(statePath, "utf8")) as {
        disabledMcpServers?: Record<string, string[]>;
      };
      expect(state.disabledMcpServers?.blank).toEqual(["stripe"]);
    });
    const reopened = managerWith(
      { blank: agentFor("blank") },
      new Context(),
      () => [server("stripe")],
    );
    expect((await reopened.getSessionMcp("blank")).disabled).toEqual([
      "stripe",
    ]);
  });

  it("applies the root session's choice to its subagents", async () => {
    const agents = rootWithChild();
    const manager = managerWith(agents);
    await manager.setSessionMcp("root", ["buildkite"]);
    expect(manager.hiddenMcpServers(agents.child).servers).toEqual([
      "buildkite",
    ]);
  });

  it("hides globally disabled tools from every session and its view", async () => {
    const agents = { blank: agentFor("blank") };
    const { manager } = watchedManager(agents, () => [
      server("buildkite", {
        toolCount: 1,
        tools: ["mcp__buildkite__cancel_build", "mcp__buildkite__list_builds"],
        disabledTools: ["mcp__buildkite__cancel_build"],
      }),
    ]);

    expect((await manager.getSessionMcp("blank")).servers).toEqual([
      {
        serverName: "buildkite",
        status: "connected",
        toolCount: 1,
        tools: ["mcp__buildkite__list_builds"],
      },
    ]);
    expect(manager.hiddenMcpServers(agents.blank)).toEqual({
      servers: [],
      disabledTools: ["mcp__buildkite__cancel_build"],
      everyServer: false,
    });
  });

  it("saves tools without writing back stale server fields", async () => {
    const { changed, manager } = watchedManager({}, () => []);
    await manager.setMcpServer(
      mcpServer("alpha", { url: "https://first.example/mcp" }),
    );
    // Another tab changes the URL, turns off defaults, and disables the server
    // while a tools dialog still holds the old view.
    await manager.setMcpServer(
      mcpServer("alpha", {
        url: "https://second.example/mcp",
        enabled: false,
        offByDefault: true,
      }),
    );
    changed.mockClear();

    await manager.setMcpServerTools("alpha", [
      { tool: "mcp__alpha__off", enabled: false },
    ]);
    expect(changed).toHaveBeenCalledTimes(1);
    const state = JSON.parse(
      await readFile(join(directory, "mcp.json"), "utf8"),
    ) as { servers: Array<Record<string, unknown>> };
    expect(state.servers).toEqual([
      {
        serverName: "alpha",
        url: "https://second.example/mcp",
        auth: "none",
        enabled: false,
        offByDefault: true,
        disabledTools: ["mcp__alpha__off"],
      },
    ]);

    await expect(
      manager.setMcpServerTools("ghost", [
        { tool: "mcp__ghost__off", enabled: false },
      ]),
    ).rejects.toThrow("unknown MCP server: ghost");
    const after = JSON.parse(
      await readFile(join(directory, "mcp.json"), "utf8"),
    ) as { servers: unknown[] };
    expect(after.servers).toHaveLength(1);
  });
});

describe("McpChoice.set", () => {
  it("publishes the change before the write settles, so a prompt never sees half of it", async () => {
    let state: string[] = [];
    let finishWrite: () => void = () => undefined;
    const store = {
      disabledMcpServers: () => state,
      setDisabledMcpServers: (_sessionId: string, names: string[]) => {
        state = names;
        return new Promise<void>((resolve) => {
          finishWrite = resolve;
        });
      },
    } as unknown as SessionStore;
    const seen: string[][] = [];
    const choice: McpChoice = new McpChoice({
      store,
      servers: () => [entry(server("notion"))],
      views: () => [server("notion")],
      turnLive: () => false,
      changed: () => seen.push([...choice.hidden("blank").servers]),
      warn: () => undefined,
    });

    const pending = choice.set("blank", ["notion"]);
    expect(seen).toEqual([["notion"]]);
    finishWrite();
    expect((await pending).disabled).toEqual(["notion"]);
  });
});

describe("McpChoice.hidden", () => {
  it("does not project the tool registry to decide what one session hides", () => {
    const store = {
      disabledMcpServers: () => undefined,
    } as unknown as SessionStore;
    const views = vi.fn(() => {
      throw new Error("the hidden set must not read live server status");
    });
    const choice = new McpChoice({
      store,
      servers: () => [entry(server("stripe", { offByDefault: true }))],
      views,
      turnLive: () => false,
      changed: () => undefined,
      warn: () => undefined,
    });

    expect(choice.hidden("blank")).toEqual({
      servers: ["stripe"],
      disabledTools: [],
      everyServer: true,
    });
    expect(views).not.toHaveBeenCalled();
  });
});

describe("servers that start turned off", () => {
  function choiceWith(options: {
    defaults: string[];
    chosen?: string[] | undefined;
    onWrite?: (names: string[]) => void;
  }) {
    const servers = () =>
      ["buildkite", "stripe"].map((name) =>
        server(name, { offByDefault: options.defaults.includes(name) }),
      );
    const store = {
      disabledMcpServers: () => options.chosen,
      setDisabledMcpServers: (_sessionId: string, names: string[]) => {
        options.chosen = names;
        options.onWrite?.(names);
        return Promise.resolve();
      },
    } as unknown as SessionStore;
    return new McpChoice({
      store,
      servers: () => servers().map(entry),
      views: servers,
      turnLive: () => false,
      changed: () => undefined,
      warn: () => undefined,
    });
  }

  function writingChoice(chosen?: string[]) {
    const written: string[][] = [];
    const choice = choiceWith({
      defaults: ["stripe"],
      ...(chosen === undefined ? {} : { chosen }),
      onWrite: (names) => written.push(names),
    });
    return { choice, written };
  }

  it("starts a new session with the configured servers turned off", () => {
    const choice = choiceWith({ defaults: ["stripe"] });
    expect(choice.view("blank").disabled).toEqual(["stripe"]);
    expect(choice.hidden("blank")).toEqual({
      servers: ["stripe"],
      disabledTools: [],
      everyServer: false,
    });
  });

  it("lets the session's own choice win over the default", () => {
    const choice = choiceWith({ defaults: ["stripe"], chosen: [] });
    expect(choice.view("blank").disabled).toEqual([]);
  });

  it("freezes everything on for a conversation already under way", () => {
    const { choice, written } = writingChoice();
    // Its earlier turns ran when every server was on.
    choice.freeze("blank", 4);
    expect(written).toEqual([[]]);
    expect(choice.hidden("blank")).toEqual({
      servers: [],
      disabledTools: [],
      everyServer: false,
    });
  });

  it("freezes the default into the session's own record", () => {
    const { choice, written } = writingChoice();
    choice.freeze("blank", 1);
    expect(written).toEqual([["stripe"]]);
    expect(choice.hidden("blank").servers).toEqual(["stripe"]);
  });

  it("keeps a choice the session already made", () => {
    const { choice, written } = writingChoice([]);
    choice.freeze("blank", 1);
    expect(written).toEqual([]);
    expect(choice.hidden("blank").servers).toEqual([]);
  });

  it("holds the choice a session started with when the default changes", async () => {
    let stripeOff = true;
    const ctx = new Context();
    const manager = managerWith({ blank: agentFor("blank") }, ctx, () => [
      server("buildkite"),
      server("stripe", { offByDefault: stripeOff, toolCount: 20 }),
    ]);
    expect((await manager.getSessionMcp("blank")).disabled).toEqual(["stripe"]);

    // The first prompt starts: the session fixes what it runs with.
    emitTurn(ctx, "blank", "turn/start");
    await flush();

    // The operator then changes the server's default.
    stripeOff = false;
    expect((await manager.getSessionMcp("blank")).disabled).toEqual(["stripe"]);
    expect(manager.hiddenMcpServers(agentFor("blank")).servers).toEqual([
      "stripe",
    ]);
  });

  it("warns when the frozen choice cannot be saved", async () => {
    const messages: string[] = [];
    const store = {
      disabledMcpServers: () => undefined,
      setDisabledMcpServers: () => Promise.reject(new Error("disk full")),
    } as unknown as SessionStore;
    new McpChoice({
      store,
      servers: () => [entry(server("stripe", { offByDefault: true }))],
      views: () => [server("stripe", { offByDefault: true })],
      turnLive: () => false,
      changed: () => undefined,
      warn: (message) => messages.push(message),
    }).freeze("blank", 1);
    await flush();
    expect(messages).toEqual([
      "could not freeze the MCP server choice of session blank: disk full",
    ]);
  });
});
