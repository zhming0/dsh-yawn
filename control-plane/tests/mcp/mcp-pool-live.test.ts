import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Context } from "@deepseek-ai/cordis";
import {
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import tools from "@deepseek-ai/dsh-tools";
import { NativeToolRegistry } from "@deepseek-ai/dsh-tools/pipeline";

import { McpPool } from "../../src/mcp/mcp-pool.js";
import { McpServerStore } from "../../src/mcp/mcp-store.js";

/**
 * End-to-end coverage with the real `@deepseek-ai/dsh-mcp-client`: a local
 * Streamable HTTP server, the real dynamic mount, and the real tool registry
 * dsh runs. The unit tests cover the reconcile logic with a fake mount and a
 * registry stand-in; this one proves the seam between them actually connects
 * and publishes tools, so it fails when the registry API the pool reads moves.
 */
async function toolsContext(): Promise<Context> {
  const ctx = new Context();
  // dsh-tools renders tool availability through the prompt service. This test
  // never assembles a prompt, so the calls registration makes are all it needs.
  ctx.provide("systemPrompt", {
    tools: () => () => undefined,
    section: () => () => undefined,
    getSectionOrder: () => 0,
  });
  await ctx.plugin(tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  return ctx;
}

function toWebRequest(req: IncomingMessage, body: string): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") {
      headers.set(key, value);
    } else if (Array.isArray(value)) {
      headers.set(key, value.join(", "));
    }
  }
  const init: RequestInit = { method: req.method ?? "POST", headers };
  if (body !== "") {
    init.body = body;
  }
  return new Request(`http://127.0.0.1${req.url ?? "/"}`, init);
}

async function startMcpServer(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      // A stateless transport serves exactly one request, so each gets a pair.
      // A stateless transport: no session id, one request per instance.
      const transport = new WebStandardStreamableHTTPServerTransport();
      const mcp = new McpServer({ name: "yawn-test", version: "1.0.0" });
      mcp.registerTool(
        "drink",
        { description: "report the validation drink", inputSchema: {} },
        async () => ({ content: [{ type: "text" as const, text: "lapsang" }] }),
      );
      await mcp.connect(transport);
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const web = await transport.handleRequest(
        toWebRequest(req, Buffer.concat(chunks).toString()),
      );
      res.writeHead(web.status, Object.fromEntries(web.headers));
      res.end(Buffer.from(await web.arrayBuffer()));
      await transport.close();
    })().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the test server did not bind a port");
  }
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () =>
      new Promise<void>((resolve) => {
        // A failed assertion leaves the client connected and `close()` would
        // then wait for it, hiding the failure behind the test timeout.
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Mounting and discovery are asynchronous, so poll rather than sleep. */
async function waitFor<T>(
  read: () => T | undefined,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error("timed out waiting for a mount");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("MCP pool against a real server", () => {
  let directory: string;
  let store: McpServerStore;
  let pool: McpPool;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-mcp-live-"));
    store = new McpServerStore({ path: join(directory, "mcp.json") });
    await store.initialize();
    const ctx = await toolsContext();
    pool = new McpPool({ ctx, store, warn: () => {} });
  });

  afterEach(async () => {
    await pool.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  it("connects, publishes tools, and removes them on dispose", async () => {
    const server = await startMcpServer();
    try {
      await store.upsert({
        serverName: "yawn",
        url: server.url,
        auth: "none",
        enabled: true,
        offByDefault: false,
      });

      await pool.sync();
      const connected = await waitFor(() => {
        const view = pool.views()[0];
        return view?.status === "connected" ? view : undefined;
      });
      expect(connected.toolCount).toBe(1);
      expect(connected.error).toBeUndefined();

      await pool.dispose();
      expect(pool.views()[0]?.status).toBe("disabled");
    } finally {
      await server.close();
    }
  }, 30_000);
});
