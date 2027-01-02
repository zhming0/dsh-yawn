import { describe, expect, it } from "vitest";

import { sandboxMcpDescriptors } from "../../src/mcp/mcp-remote.js";

describe("MCP remote result schemas", () => {
  const descriptor = sandboxMcpDescriptors.find(
    (candidate) => candidate.method === "testMcpServer",
  );

  function parser(): { parse(value: unknown): unknown } {
    const result = descriptor?.result as
      | { create?: () => { parse(value: unknown): unknown } }
      | undefined;
    if (result?.create === undefined) {
      throw new Error("testMcpServer has no result schema");
    }
    return result.create();
  }

  it("accepts the result shape McpPool.testConnection returns", () => {
    expect(parser().parse({ ok: true, toolCount: 2 })).toEqual({
      ok: true,
      toolCount: 2,
    });
    expect(
      parser().parse({ ok: false, toolCount: 0, error: "fetch failed" }),
    ).toEqual({ ok: false, toolCount: 0, error: "fetch failed" });
  });

  it("rejects a malformed test result", () => {
    expect(() => parser().parse({ ok: true })).toThrow(
      "expected an MCP test result",
    );
  });
});

describe("MCP remote entry schemas", () => {
  const descriptor = sandboxMcpDescriptors.find(
    (candidate) => candidate.method === "setMcpServer",
  );

  function parser(): { parse(value: unknown): unknown } {
    const entry = descriptor?.parameters.find(
      (parameter) => parameter.name === "entry",
    );
    const codec = entry?.codec as
      | { create?: () => { parse(value: unknown): unknown } }
      | undefined;
    const schema = codec?.create?.();
    if (schema === undefined) {
      throw new Error("setMcpServer has no entry schema");
    }
    return schema;
  }

  it("keeps disabled tools absent when an older browser omits the field", () => {
    const parsed = parser().parse({
      serverName: "alpha",
      url: "https://alpha.example/mcp",
      auth: "none",
      enabled: true,
    });
    expect(parsed).toEqual({
      serverName: "alpha",
      url: "https://alpha.example/mcp",
      auth: "none",
      enabled: true,
      offByDefault: false,
    });
    expect(parsed).not.toHaveProperty("disabledTools");
  });

  it("accepts disabled tools and rejects a malformed list", () => {
    expect(
      parser().parse({
        serverName: "alpha",
        url: "https://alpha.example/mcp",
        auth: "none",
        enabled: true,
        disabledTools: [],
      }),
    ).toMatchObject({ disabledTools: [] });
    expect(
      parser().parse({
        serverName: "alpha",
        url: "https://alpha.example/mcp",
        auth: "none",
        enabled: true,
        disabledTools: ["mcp__alpha__off"],
      }),
    ).toMatchObject({ disabledTools: ["mcp__alpha__off"] });
    expect(() =>
      parser().parse({
        serverName: "alpha",
        url: "https://alpha.example/mcp",
        auth: "none",
        enabled: true,
        disabledTools: [" "],
      }),
    ).toThrow("disabledTools");
  });
});
