import type { McpServerEntry } from "../../src/mcp/mcp-store.js";

/** A complete MCP server entry with the suite's usual defaults. */
export function mcpServer(
  serverName: string,
  overrides: Partial<McpServerEntry> = {},
): McpServerEntry {
  return {
    serverName,
    url: `https://${serverName}.example/mcp`,
    auth: "none",
    enabled: true,
    offByDefault: false,
    disabledTools: [],
    ...overrides,
  };
}

/** Upsert an entry built by mcpServer. */
export async function upsertMcpServer(
  store: { upsert(entry: McpServerEntry): Promise<void> },
  serverName: string,
  overrides: Partial<McpServerEntry> = {},
): Promise<void> {
  await store.upsert(mcpServer(serverName, overrides));
}
