import { isRecord } from "../core/validation.js";

/** One tool's requested state, applied to the current stored list. */
export interface McpToolChange {
  tool: string;
  enabled: boolean;
}

export function isMcpToolChanges(value: unknown): value is McpToolChange[] {
  return (
    Array.isArray(value) &&
    value.every(
      (change: unknown) =>
        isRecord(change) &&
        typeof change.tool === "string" &&
        change.tool.trim() !== "" &&
        typeof change.enabled === "boolean",
    )
  );
}
