import type {
  InvocationDescriptor,
  RemoteResult,
  TypertSchema,
} from "@deepseek-ai/dsh-typert-protocol";

import { describeRemote, stringSchema } from "../core/typert.js";
import { isObject, isRecord, isStringArray } from "../core/validation.js";
import type { McpServerInput } from "./mcp-store.js";
import { isMcpToolChanges, type McpToolChange } from "./mcp-changes.js";

/** How the control plane authenticates to one server. */
export type McpAuth = "none" | "bearer" | "oauth";

export const mcpAuthModes: readonly McpAuth[] = ["none", "bearer", "oauth"];

/** `needs-auth`: an enabled OAuth server with no sign-in, or an expired one. */
export type McpServerStatus =
  | "connected"
  | "starting"
  | "error"
  | "disabled"
  | "needs-auth";

/** An OAuth server's sign-in, without any token. */
export type McpAuthorizationView =
  | { kind: "none" }
  | { kind: "expired" }
  | { kind: "valid"; until?: number; renews?: true };

/** Read-only browser view of one configured server. Never carries a secret. */
export interface McpServerView {
  serverName: string;
  url: string;
  auth: McpAuth;
  enabled: boolean;
  /** Whether new sessions start with this server turned off. */
  offByDefault: boolean;
  /** Whether a bearer token is saved. */
  hasToken: boolean;
  /** Present for OAuth servers only. */
  authorization?: McpAuthorizationView;
  status: McpServerStatus;
  /** Registered tools that are enabled (not in disabledTools). */
  toolCount: number;
  /** Registered tool names, sorted; empty unless the server is connected. */
  tools: string[];
  /** Public tool names disabled for every session, sorted. */
  disabledTools: string[];
  error?: string;
}

export interface McpTestResult {
  ok: boolean;
  toolCount: number;
  error?: string;
}

/**
 * Browser CRUD surface for remote MCP servers. Tokens flow browser→host only;
 * every method answers with the updated view list, never a token.
 * The namespace map declaration lives in remote-contributions.ts.
 */
export interface SandboxMcpRemote {
  listMcpServers(): Promise<RemoteResult<McpServerView[]>>;
  setMcpServer(entry: McpServerInput): Promise<RemoteResult<McpServerView[]>>;
  setMcpServerTools(
    serverName: string,
    changes: McpToolChange[],
  ): Promise<RemoteResult<McpServerView[]>>;
  deleteMcpServer(serverName: string): Promise<RemoteResult<McpServerView[]>>;
  retryMcpServer(serverName: string): Promise<RemoteResult<McpServerView[]>>;
  testMcpServer(entry: McpServerInput): Promise<RemoteResult<McpTestResult>>;
  /**
   * Begin an OAuth sign-in for a saved server; answers the authorization URL
   * to open. `origin` is the page's origin, where the callback returns.
   */
  startMcpAuthorization(
    serverName: string,
    origin: string,
  ): Promise<RemoteResult<string>>;
}

const entrySchema: TypertSchema<McpServerInput> = {
  parse(value: unknown): McpServerInput {
    if (!isObject(value)) {
      throw new TypeError("expected an MCP server entry");
    }
    const record = value;
    for (const key of Object.keys(record)) {
      if (!ENTRY_FIELDS.has(key)) {
        throw new TypeError(`unexpected MCP server entry field: ${key}`);
      }
    }
    if (typeof record.serverName !== "string") {
      throw new TypeError(
        "expected an MCP server entry with a string serverName",
      );
    }
    if (typeof record.url !== "string") {
      throw new TypeError("expected an MCP server entry with a string url");
    }
    if (!mcpAuthModes.includes(record.auth as McpAuth)) {
      throw new TypeError(
        "expected an MCP server entry with auth none, bearer, or oauth",
      );
    }
    if (record.token !== undefined && typeof record.token !== "string") {
      throw new TypeError("expected an MCP server entry with a string token");
    }
    if (typeof record.enabled !== "boolean") {
      throw new TypeError(
        "expected an MCP server entry with a boolean enabled",
      );
    }
    if (
      record.offByDefault !== undefined &&
      typeof record.offByDefault !== "boolean"
    ) {
      throw new TypeError(
        "expected an MCP server entry with a boolean offByDefault",
      );
    }
    const disabledTools = record.disabledTools;
    if (
      disabledTools !== undefined &&
      (!isStringArray(disabledTools) ||
        disabledTools.some((name) => name.trim() === ""))
    ) {
      throw new TypeError(
        "expected an MCP server entry with disabledTools as non-empty strings",
      );
    }
    const entry: McpServerInput = {
      serverName: record.serverName,
      url: record.url,
      auth: record.auth as McpAuth,
      enabled: record.enabled,
      // A browser bundle from before the setting sends no value.
      offByDefault: record.offByDefault === true,
    };
    // Omitted keeps the saved tool list; an explicit array, even [], replaces it.
    if (disabledTools !== undefined) {
      entry.disabledTools = disabledTools;
    }
    // Omitting the token keeps the saved one.
    return record.token === undefined
      ? entry
      : { ...entry, token: record.token };
  },
};

const ENTRY_FIELDS = new Set([
  "serverName",
  "url",
  "auth",
  "token",
  "enabled",
  "offByDefault",
  "disabledTools",
]);

export const mcpServerStatuses: readonly McpServerStatus[] = [
  "connected",
  "starting",
  "error",
  "disabled",
  "needs-auth",
];

const viewSchema: TypertSchema<McpServerView> = {
  parse(value: unknown): McpServerView {
    if (!isRecord(value)) {
      throw new TypeError("expected an MCP server view");
    }
    if (
      typeof value.serverName !== "string" ||
      typeof value.url !== "string" ||
      !mcpAuthModes.includes(value.auth as McpAuth) ||
      typeof value.enabled !== "boolean" ||
      typeof value.offByDefault !== "boolean" ||
      typeof value.hasToken !== "boolean" ||
      (value.authorization !== undefined &&
        !isAuthorizationView(value.authorization)) ||
      !mcpServerStatuses.includes(value.status as McpServerStatus) ||
      typeof value.toolCount !== "number" ||
      !isStringArray(value.tools) ||
      !isStringArray(value.disabledTools) ||
      (value.error !== undefined && typeof value.error !== "string")
    ) {
      throw new TypeError("expected an MCP server view");
    }
    return value as unknown as McpServerView;
  },
};

function isAuthorizationView(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  const { kind, until } = value;
  return (
    kind === "none" ||
    kind === "expired" ||
    (kind === "valid" && (until === undefined || typeof until === "number"))
  );
}

const viewsSchema: TypertSchema<McpServerView[]> = {
  parse(value: unknown): McpServerView[] {
    if (!Array.isArray(value)) {
      throw new TypeError("expected an array of MCP server views");
    }
    return (value as unknown[]).map((entry) => viewSchema.parse(entry));
  },
};

const toolChangesSchema: TypertSchema<McpToolChange[]> = {
  parse(value: unknown): McpToolChange[] {
    if (!isMcpToolChanges(value)) {
      throw new TypeError(
        "expected MCP tool changes with a tool name and boolean enabled",
      );
    }
    return value.map(({ tool, enabled }) => ({ tool, enabled }));
  },
};

const testResultSchema: TypertSchema<McpTestResult> = {
  parse(value: unknown): McpTestResult {
    if (!isRecord(value)) {
      throw new TypeError("expected an MCP test result");
    }
    if (
      typeof value.ok !== "boolean" ||
      typeof value.toolCount !== "number" ||
      (value.error !== undefined && typeof value.error !== "string")
    ) {
      throw new TypeError("expected an MCP test result");
    }
    return value as unknown as McpTestResult;
  },
};

export const sandboxMcpDescriptors: InvocationDescriptor[] = [
  describeRemote("listMcpServers", [], viewsSchema),
  describeRemote(
    "setMcpServer",
    [{ name: "entry", schema: entrySchema }],
    viewsSchema,
  ),
  describeRemote(
    "setMcpServerTools",
    ["serverName", { name: "changes", schema: toolChangesSchema }],
    viewsSchema,
  ),
  describeRemote("deleteMcpServer", ["serverName"], viewsSchema),
  describeRemote("retryMcpServer", ["serverName"], viewsSchema),
  describeRemote(
    "testMcpServer",
    [{ name: "entry", schema: entrySchema }],
    testResultSchema,
  ),
  describeRemote(
    "startMcpAuthorization",
    ["serverName", "origin"],
    stringSchema,
  ),
];
