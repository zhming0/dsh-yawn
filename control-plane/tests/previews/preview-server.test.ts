import { Context } from "@deepseek-ai/cordis";
import { describe, expect, it } from "vitest";

import { SandboxManager } from "../../src/sandbox/manager/index.js";
import { previewHost } from "../../src/previews/preview.js";
import type { RunnerClient } from "../../src/core/runner-client.js";
import type { RunnerGateway } from "../../src/core/tunnel.js";
import { useTempDirectory } from "../support/fakes.js";
import { requestWithHost } from "../support/http.js";

const REPOSITORY = "https://github.com/example/public.git";
const DOMAIN = "sandbox.example.com";

describe("preview listener on the manager", () => {
  let directory = "";
  useTempDirectory("dsh-yawn-control-plane-", (value) => {
    directory = value;
  });

  function managerFor(
    ctx: Context,
    gateway: RunnerGateway,
    withPreview = true,
  ): SandboxManager {
    return new SandboxManager(
      ctx,
      {
        stateDir: directory,
        repository: REPOSITORY,
        profiles: { standard: { backend: "docker", image: "runner:test" } },
        ...(withPreview
          ? { preview: { domain: DOMAIN, port: 0, bind: "127.0.0.1" } }
          : {}),
      },
      { backends: {}, gateway },
    );
  }

  it("serves previews by host name when a domain is configured", async () => {
    const ctx = new Context();
    const gateway = {
      waitFor: async () =>
        ({
          httpProxy: async function* () {
            yield {
              part: {
                case: "head",
                value: {
                  status: 200,
                  headers: [{ name: "content-type", value: "text/html" }],
                },
              },
            };
            yield {
              part: { case: "body", value: new TextEncoder().encode("hi") },
            };
          },
        }) as unknown as RunnerClient,
      drop() {},
    };
    // The manager's own tunnel is skipped by injecting the gateway; the
    // preview listener is what this test drives, on an ephemeral port.
    const manager = managerFor(ctx, gateway);

    // The constructor loads its stores in the background; disposing does not
    // wait for them, so settle that work before `afterEach` removes the
    // directory underneath it.
    await manager.getSessionProfile("session-one");
    const port = manager.previewPort();
    expect(port).toBeDefined();

    const host = previewHost(DOMAIN, "sandbox-one", 3000);
    const answer = await requestWithHost(port as number, host, "/app?q=1");
    expect(answer.status).toBe(200);
    expect(answer.headers["content-type"]).toBe("text/html");
    expect(answer.body).toBe("hi");

    // The status names the domain even before any sandbox exists, so the
    // Preview tab can say what is configured rather than nothing.
    expect(await manager.getSandboxStatus("session-one")).toEqual({
      previewDomain: DOMAIN,
    });

    // Disposing the context closes the listener with everything else.
    await ctx.fiber.dispose();
    await expect(requestWithHost(port as number, host, "/")).rejects.toThrow();
  });

  it("answers /healthz itself only for a host that is not a preview", async () => {
    const ctx = new Context();
    const relayed: { port: number; target: string }[] = [];
    const gateway = {
      waitFor: async () =>
        ({
          httpProxy: async function* (
            messages: AsyncIterable<{
              part: { case: string; value: { port: number; target: string } };
            }>,
          ) {
            for await (const message of messages) {
              if (message.part.case === "head") {
                relayed.push({
                  port: message.part.value.port,
                  target: message.part.value.target,
                });
              }
            }
            yield {
              part: {
                case: "head",
                value: {
                  status: 200,
                  headers: [{ name: "content-type", value: "text/plain" }],
                },
              },
            };
            yield {
              part: {
                case: "body",
                value: new TextEncoder().encode("sandbox health"),
              },
            };
          },
        }) as unknown as RunnerClient,
      drop() {},
    };
    const manager = managerFor(ctx, gateway);
    await manager.getSessionProfile("session-one");
    const port = manager.previewPort() as number;

    // A load balancer probes a host that names no sandbox.
    const health = await requestWithHost(port, DOMAIN, "/healthz");
    expect(health.status).toBe(200);
    expect(health.body).toBe("ok\n");
    expect(relayed).toEqual([]);

    // The previewed app's own /healthz is its own answer.
    const host = previewHost(DOMAIN, "sandbox-one", 3000);
    const app = await requestWithHost(port, host, "/healthz");
    expect(app.status).toBe(200);
    expect(app.body).toBe("sandbox health");
    expect(relayed).toEqual([{ port: 3000, target: "/healthz" }]);

    await ctx.fiber.dispose();
  });

  it("starts no listener without a preview domain", async () => {
    const ctx = new Context();
    const manager = managerFor(ctx, fakeGateway(), false);
    await manager.getSessionProfile("session-one");
    expect(manager.previewPort()).toBeUndefined();
    expect(await manager.getSandboxStatus("session-one")).toEqual({});
    await ctx.fiber.dispose();
  });
});

function fakeGateway() {
  return {
    waitFor: async () => {
      throw new Error("no runner");
    },
    drop() {},
  };
}
