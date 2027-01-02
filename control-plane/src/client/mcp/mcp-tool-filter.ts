export type McpToolFilter = "all" | "enabled" | "disabled";

/** The tools matching one search query and enabled/disabled filter. */
export function filterMcpTools(
  tools: readonly string[],
  disabledTools: ReadonlySet<string>,
  query: string,
  filter: McpToolFilter,
): string[] {
  const needle = query.trim().toLowerCase();
  return tools.filter((tool) => {
    if (needle !== "" && !tool.toLowerCase().includes(needle)) {
      return false;
    }
    if (filter === "enabled") {
      return !disabledTools.has(tool);
    }
    if (filter === "disabled") {
      return disabledTools.has(tool);
    }
    return true;
  });
}
