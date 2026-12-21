import type {
  InvocationDescriptor,
  RemoteResult,
  TypertSchema,
} from "@deepseek-ai/dsh-typert-protocol";

import { describeRemote } from "../core/typert.js";
import { isRecord, isStringArray } from "../core/validation.js";
import { mcpServerStatuses, type McpServerStatus } from "./mcp-remote.js";

/** One enabled server as the New Session row's MCP menu lists it. */
export interface SessionMcpServer {
  serverName: string;
  status: McpServerStatus;
  toolCount: number;
  /** Registered tool names of this server, sorted. */
  tools: string[];
}

export interface SessionMcpView {
  /** Servers enabled on the MCP settings page, in their saved order. */
  servers: SessionMcpServer[];
  /** The listed servers this session turned off. */
  disabled: string[];
  /**
   * The session's agent hides the MCP tools its choice leaves on, so the
   * switches cannot affect it. Only known for a live session.
   */
  presetHidesMcp: boolean;
}

/** The namespace map declaration lives in remote-contributions.ts. */
export interface SessionMcpRemote {
  getSessionMcp(sessionId: string): Promise<RemoteResult<SessionMcpView>>;
  setSessionMcp(
    sessionId: string,
    disabled: string[],
  ): Promise<RemoteResult<SessionMcpView>>;
}

const stringsSchema: TypertSchema<string[]> = {
  parse(value: unknown): string[] {
    if (!isStringArray(value)) {
      throw new TypeError("expected an array of strings");
    }
    return value;
  },
};

const viewSchema: TypertSchema<SessionMcpView> = {
  parse(value: unknown): SessionMcpView {
    if (
      !isRecord(value) ||
      !Array.isArray(value.servers) ||
      !value.servers.every(isServerView) ||
      !isStringArray(value.disabled) ||
      typeof value.presetHidesMcp !== "boolean"
    ) {
      throw new TypeError("expected a session MCP view");
    }
    return value as unknown as SessionMcpView;
  },
};

function isServerView(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.serverName === "string" &&
    mcpServerStatuses.includes(value.status as McpServerStatus) &&
    typeof value.toolCount === "number" &&
    isStringArray(value.tools)
  );
}

export const sessionMcpDescriptors: InvocationDescriptor[] = [
  describeRemote("getSessionMcp", ["sessionId"], viewSchema),
  describeRemote(
    "setSessionMcp",
    ["sessionId", { name: "disabled", schema: stringsSchema }],
    viewSchema,
  ),
];
