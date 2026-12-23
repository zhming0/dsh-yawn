import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Code, ConnectError } from "@connectrpc/connect";
import { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { SessionController } from "@deepseek-ai/dsh-api-session-controller";
import type { SessionId } from "@deepseek-ai/dsh-session";
import { remoteMethods } from "@deepseek-ai/dsh-typert-protocol";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import type { RunnerClient } from "../../src/core/runner-client.js";
import SandboxFileSystem from "../../src/sandbox/fs.js";
import { createWithoutInitiator } from "../../src/sessions/session-controller.js";

const SANDBOX_WORKSPACE = "/workspace/repository";

function makeInitiators() {
  const storage = new AsyncLocalStorage<Agent | undefined>();
  const agents = {
    currentInitiator: () => storage.getStore(),
    withInitiator: <T>(initiator: Agent, operation: () => T): T =>
      storage.run(initiator, operation),
    withoutInitiator: <T>(operation: () => T): T =>
      storage.run(undefined, operation),
  };
  return { storage, agents };
}

/** Enough of the sandbox filesystem and runner to mirror dsh's create call. */
function makeSessionCreator(hostWorkspace: string) {
  const { storage, agents } = makeInitiators();
  const resolved: string[] = [];
  const runner = {
    async resolvePath(request: { path: string; cwd: string }) {
      resolved.push(request.path);
      if (request.path === SANDBOX_WORKSPACE) {
        return {
          canonicalPath: SANDBOX_WORKSPACE,
          displayPath: SANDBOX_WORKSPACE,
        };
      }
      throw new ConnectError(
        `lstat ${request.path}: no such file or directory`,
        Code.NotFound,
      );
    },
  } as unknown as RunnerClient;
  const ctx = new Context();
  ctx.provide("sandboxManager", {
    workspace: SANDBOX_WORKSPACE,
    clientForCurrentAgent: async () => runner,
    rootSessionIdForCurrentAgent: () => "caller",
    platformForAgent: () => "linux",
  });
  ctx.provide("agents", agents);
  const fs = new SandboxFileSystem(ctx);
  const caller = {
    id: "caller" as SessionId,
    session: { header: { cwd: hostWorkspace } },
  } as unknown as Agent;
  class FakeSessionController {
    async create(request: { cwd: string }) {
      return {
        sessionId: "child" as SessionId,
        cwd: fs.processPath(await fs.resolve(request.cwd)),
      };
    }
  }
  const controller = new FakeSessionController();
  return { storage, agents, caller, controller, resolved };
}

describe("createWithoutInitiator", () => {
  it("runs session creation outside the calling agent's initiator", async () => {
    const { storage, agents } = makeInitiators();
    const seen: (Agent | undefined)[] = [];
    class FakeSessionController {
      async create(request: { cwd: string }) {
        seen.push(storage.getStore());
        return { sessionId: "child" as SessionId, cwd: request.cwd };
      }
    }
    const controller = new FakeSessionController();
    const caller = { id: "caller" } as unknown as Agent;
    const undo = createWithoutInitiator(controller, agents);

    const result = await storage.run(caller, () =>
      controller.create({ cwd: "/host/repo" }),
    );

    expect(seen).toEqual([undefined]);
    expect(result).toEqual({ sessionId: "child", cwd: "/host/repo" });
    undo();
  });

  it("keeps the header cwd on the host when create_session runs in the caller's workspace", async () => {
    const hostWorkspace = await mkdtemp(join(tmpdir(), "dsh-session-cwd-"));
    try {
      const { storage, agents, caller, controller, resolved } =
        makeSessionCreator(hostWorkspace);
      const undo = createWithoutInitiator(controller, agents);

      const created = await storage.run(caller, () =>
        controller.create({ cwd: hostWorkspace }),
      );
      expect(created.cwd).toBe(await realpath(hostWorkspace));
      expect(resolved).toEqual([]);

      // Without the wrapper the same call canonicalizes through the caller's
      // sandbox, and the workspace attach check rejects that sandbox path.
      undo();
      const stock = await storage.run(caller, () =>
        controller.create({ cwd: hostWorkspace }),
      );
      expect(stock.cwd).toBe(SANDBOX_WORKSPACE);
      expect(resolved).toEqual([SANDBOX_WORKSPACE]);
    } finally {
      await rm(hostWorkspace, { recursive: true, force: true });
    }
  });

  it("keeps another workspace's host anchor resolvable from a caller's sandbox", async () => {
    const root = await mkdtemp(join(tmpdir(), "dsh-session-cwd-"));
    const callerWorkspace = join(root, "caller");
    const targetWorkspace = join(root, "target");
    await mkdir(callerWorkspace);
    await mkdir(targetWorkspace);
    try {
      const { storage, agents, caller, controller, resolved } =
        makeSessionCreator(callerWorkspace);
      const undo = createWithoutInitiator(controller, agents);

      const created = await storage.run(caller, () =>
        controller.create({ cwd: targetWorkspace }),
      );
      expect(created.cwd).toBe(await realpath(targetWorkspace));
      expect(resolved).toEqual([]);

      undo();
      await expect(
        storage.run(caller, () => controller.create({ cwd: targetWorkspace })),
      ).rejects.toThrow(/cannot resolve/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("leaves the stock prototype and its remote markers alone, and undoes cleanly", () => {
    const { agents } = makeInitiators();
    const controller = new SessionController(new Context(), {});
    const undo = createWithoutInitiator(controller, agents);

    expect(Object.hasOwn(controller, "create")).toBe(true);
    expect(
      remoteMethods(controller).some((marker) => marker.method === "create"),
    ).toBe(true);

    undo();
    expect(Object.hasOwn(controller, "create")).toBe(false);
  });

  it("is mounted by the bundle patch", () => {
    const patch = parse(
      readFileSync(new URL("../../cordis.patch.yml", import.meta.url), "utf8"),
    ) as Array<{ insert?: Array<{ id?: string; name?: string }> }>;
    const inserted = patch.flatMap((entry) => entry.insert ?? []);
    expect(inserted).toContainEqual({
      id: "sandbox-session-controller",
      name: "@zhming0/dsh-yawn/session-controller",
    });
  });
});
