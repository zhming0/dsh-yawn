import { describe, expect, it } from "vitest";

import { filterMcpTools } from "../../../src/client/mcp/mcp-tool-filter.js";
import { isMcpToolChanges } from "../../../src/mcp/mcp-changes.js";

const tools = [
  "mcp__github__create_issue",
  "mcp__github__list_issues",
  "mcp__github__merge_pr",
  "mcp__github__search_code",
];

describe("filterMcpTools", () => {
  it("matches a case-insensitive tool-name substring", () => {
    expect(filterMcpTools(tools, new Set(), "ISSUE", "all")).toEqual([
      "mcp__github__create_issue",
      "mcp__github__list_issues",
    ]);
    expect(filterMcpTools(tools, new Set(), "pr", "all")).toEqual([
      "mcp__github__merge_pr",
    ]);
  });

  it("filters by enabled or disabled state after the search", () => {
    const disabled = new Set(["mcp__github__create_issue"]);
    expect(filterMcpTools(tools, disabled, "issue", "enabled")).toEqual([
      "mcp__github__list_issues",
    ]);
    expect(filterMcpTools(tools, disabled, "issue", "disabled")).toEqual([
      "mcp__github__create_issue",
    ]);
    expect(filterMcpTools(tools, disabled, "", "disabled")).toEqual([
      "mcp__github__create_issue",
    ]);
    expect(filterMcpTools(tools, disabled, "missing", "all")).toEqual([]);
  });
});

describe("MCP tool change guard", () => {
  const valid = [
    { tool: "mcp__github__search_code", enabled: false },
    { tool: "mcp__github__merge_pr", enabled: true },
  ];

  it("accepts valid tool changes", () => {
    expect(isMcpToolChanges(valid)).toBe(true);
  });

  it("rejects malformed entries", () => {
    expect(isMcpToolChanges([{ tool: "", enabled: true }])).toBe(false);
    expect(isMcpToolChanges([{ tool: "mcp__github__search_code" }])).toBe(
      false,
    );
    expect(isMcpToolChanges("mcp__github__search_code")).toBe(false);
    expect(isMcpToolChanges(null)).toBe(false);
  });
});
