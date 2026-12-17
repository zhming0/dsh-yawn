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
