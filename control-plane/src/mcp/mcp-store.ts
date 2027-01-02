import { JsonStateFile } from "../core/atomic-file.js";
import { compareText } from "../core/text.js";
import { isRecord, isStringArray } from "../core/validation.js";

import type {
  StoredOAuthClientInformation,
  StoredOAuthTokens,
} from "@modelcontextprotocol/client";

import {
  mcpAuthModes,
  type McpAuth,
  type McpAuthorizationView,
} from "./mcp-remote.js";
import { isMcpToolChanges, type McpToolChange } from "./mcp-changes.js";

/**
 * One remote Streamable HTTP MCP server, as the browser edits it. The token
 * never leaves the host. `token` applies to `bearer` only: omitting it, or
 * sending an empty string, keeps whatever is saved. Switching to another
 * auth mode is how a token is removed.
 */
export interface McpServerEntry {
  serverName: string;
  url: string;
  auth: McpAuth;
  token?: string;
  enabled: boolean;
  /**
   * Start new sessions with this server turned off. A session still decides
   * for itself, and this only supplies the default, for a server that is
   * rarely worth its tool schemas.
   */
  offByDefault: boolean;
  /**
   * Public tool names disabled for every session. The tools stay registered
   * with the server's mount so they can be listed and re-enabled, and
   * `mcp-tool-exclusion` keeps them out of every agent's tool mask.
   */
  disabledTools: string[];
}

/**
 * A server create or edit request. `disabledTools` is optional on the wire so
 * an older browser, or an edit of another field, keeps the saved tool list;
 * an explicit array replaces it, including `[]` to enable every tool.
 */
export type McpServerInput = Omit<McpServerEntry, "disabledTools"> & {
  disabledTools?: string[];
};

/**
 * What an OAuth sign-in leaves behind. The client identity is kept so a later
 * sign-in reuses it: a dynamic registration or a Client ID Metadata Document
 * identifier, bound to the redirect URI it was created for. Nothing here is
 * ever sent to the browser.
 */
export interface McpOAuthCredential {
  redirectUri: string;
  client: StoredOAuthClientInformation;
  tokens: StoredOAuthTokens;
  /** When the access token expires, in epoch milliseconds, if the server said. */
  expiresAt?: number;
}

/** The persisted record: the entry plus the secrets its auth mode uses. */
interface StoredServer {
  serverName: string;
  url: string;
  auth: McpAuth;
  token?: string;
  oauth?: McpOAuthCredential;
  enabled: boolean;
  offByDefault?: boolean;
  disabledTools?: string[];
}

interface McpFile {
  version: 1;
  servers: StoredServer[];
}

export interface McpStoreOptions {
  path: string;
  /** Clock for access-token expiry; tests replace it. */
  now?: () => number;
}

const serverNamePattern = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * Whether a public tool name belongs to one server. dsh-mcp-client names
 * tools `mcp__<serverName>__<tool>`; the name rules below keep one server's
 * prefix from matching another's.
 */
export function isToolOfServer(toolName: string, serverName: string): boolean {
  return toolName.startsWith(`mcp__${serverName}__`);
}

/** Reject the fields the mcp-client and the HTTP transport depend on. */
export function validateMcpServerEntry(entry: McpServerInput): void {
  if (!serverNamePattern.test(entry.serverName)) {
    invalidName(entry, 'use 1-32 letters, digits, "_", or "-"');
  }
  // Tool names are `mcp__<serverName>__<tool>`, and a server is identified by
  // that prefix. A name holding `__` (server `gh__x`) or ending in `_`
  // (server `gh_`) makes one server's prefix match another's tools, which
  // would report a dead server as connected on the strength of a neighbour's
  // tools.
  if (entry.serverName.includes("__")) {
    invalidName(entry, '"__" is reserved for the tool-name prefix');
  }
  if (entry.serverName.endsWith("_")) {
    invalidName(entry, 'a trailing "_" collides with the tool-name prefix');
  }
  const url = parseUrl(entry.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`MCP server URL must use http or https: ${entry.url}`);
  }
  if (!mcpAuthModes.includes(entry.auth)) {
    throw new Error(`invalid MCP authentication method: ${String(entry.auth)}`);
  }
  if (entry.disabledTools !== undefined) {
    validateDisabledTools(entry.disabledTools, entry.serverName);
  }
}

function validateDisabledTools(
  names: unknown,
  serverName: string,
): asserts names is string[] {
  if (!isStringArray(names) || names.some((name) => name.trim() === "")) {
    throw new Error("MCP disabled tool names must be non-empty strings");
  }
  const foreign = names.find((name) => !isToolOfServer(name, serverName));
  if (foreign !== undefined) {
    throw new Error(
      `MCP disabled tool "${foreign}" does not belong to server "${serverName}"`,
    );
  }
}

function invalidName(entry: McpServerInput, reason: string): never {
  throw new Error(`invalid MCP server name "${entry.serverName}": ${reason}`);
}

function parseUrl(value: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new Error(`invalid MCP server URL: ${value}`);
  }
}

/** Owner-only durable MCP server configuration, mirroring the credential broker. */
export class McpServerStore {
  private state: McpFile = { version: 1, servers: [] };
  /** Bumped on every in-memory edit so an older refresh result is discarded. */
  private stateVersion = 0;
  private readonly file: JsonStateFile<McpFile>;
  private readonly now: () => number;

  constructor(options: McpStoreOptions) {
    this.file = new JsonStateFile(options.path, parseMcpFile, () => ({
      version: 1,
      servers: [],
    }));
    this.now = options.now ?? Date.now;
  }

  async initialize(): Promise<void> {
    this.state = await this.file.initialize();
  }

  /** Pick up edits made outside the running host before the next reconcile. */
  async refresh(): Promise<void> {
    const version = this.stateVersion;
    const loaded = await this.file.refresh();
    if (version === this.stateVersion) {
      this.state = loaded;
    }
  }

  /** Every entry without its secrets, sorted by name for stable output. */
  list(): McpServerEntry[] {
    return sorted(this.state.servers).map(publicEntry);
  }

  /** One entry without its secrets; undefined when nothing is stored. */
  get(serverName: string): McpServerEntry | undefined {
    const stored = find(this.state.servers, serverName);
    return stored === undefined ? undefined : publicEntry(stored);
  }

  /**
   * The one accessor that returns a secret, for building a request header:
   * the saved bearer token, or an OAuth access token that has not expired.
   */
  tokenFor(serverName: string): string | undefined {
    const stored = find(this.state.servers, serverName);
    switch (stored?.auth) {
      case "bearer":
        return stored.token;
      case "oauth":
        return stored.oauth !== undefined && !this.expired(stored.oauth)
          ? stored.oauth.tokens.access_token
          : undefined;
      default:
        return undefined;
    }
  }

  /** Whether a bearer token is saved; the browser sees only this. */
  hasBearerToken(serverName: string): boolean {
    const stored = find(this.state.servers, serverName);
    return stored?.auth === "bearer" && stored.token !== undefined;
  }

  /** The saved OAuth sign-in, expired or not. */
  oauthFor(serverName: string): McpOAuthCredential | undefined {
    const stored = find(this.state.servers, serverName);
    return stored?.auth === "oauth" ? stored.oauth : undefined;
  }

  /**
   * The OAuth sign-in state the browser may see: none, expired, or valid,
   * with the expiry time when the server gave a lifetime and whether a
   * refresh token will renew it before then.
   */
  oauthStatus(serverName: string): McpAuthorizationView {
    const oauth = this.oauthFor(serverName);
    if (oauth === undefined) {
      return { kind: "none" };
    }
    if (this.expired(oauth)) {
      return { kind: "expired" };
    }
    return {
      kind: "valid",
      ...(oauth.expiresAt === undefined ? {} : { until: oauth.expiresAt }),
      ...(oauth.tokens.refresh_token === undefined ||
      oauth.expiresAt === undefined
        ? {}
        : { renews: true }),
    };
  }

  /**
   * Store one entry. An omitted or empty token keeps the saved token, so the
   * browser can edit a server without ever receiving the value back.
   * Secrets that belong to another auth mode are dropped, and so is an OAuth
   * sign-in once the URL changes, because it authorizes the old server.
   */
  async upsert(entry: McpServerInput): Promise<void> {
    validateMcpServerEntry(entry);
    const previous = find(this.state.servers, entry.serverName);
    const stored: StoredServer = {
      serverName: entry.serverName,
      url: entry.url,
      auth: entry.auth,
      enabled: entry.enabled,
    };
    // Absent means on, so the file only carries the turned-off servers.
    if (entry.offByDefault) {
      stored.offByDefault = true;
    }
    const disabledTools = normalizeToolNames(
      entry.disabledTools ?? previous?.disabledTools ?? [],
    );
    if (disabledTools.length > 0) {
      stored.disabledTools = disabledTools;
    }
    if (entry.auth === "bearer") {
      const token =
        entry.token === undefined || entry.token === ""
          ? previous?.auth === "bearer"
            ? previous.token
            : undefined
          : entry.token;
      if (token !== undefined) {
        stored.token = token;
      }
    }
    if (
      entry.auth === "oauth" &&
      previous?.auth === "oauth" &&
      previous.url === entry.url &&
      previous.oauth !== undefined
    ) {
      stored.oauth = previous.oauth;
    }
    this.replace(stored);
    await this.persist();
  }

  /**
   * Change only one server's disabled tools on its current saved entry.
   * A stale tools dialog must not write back a cached `enabled` flag, URL, or
   * credential, or re-enable a tool another tab changed; a locally removed
   * server is rejected instead of recreated.
   */
  async setDisabledTools(
    serverName: string,
    changes: readonly McpToolChange[],
  ): Promise<void> {
    if (!isMcpToolChanges(changes)) {
      throw new Error(
        "MCP tool changes must have a non-empty tool name and boolean enabled",
      );
    }
    const stored = find(this.state.servers, serverName);
    if (stored === undefined) {
      throw new Error(`unknown MCP server: ${serverName}`);
    }
    for (const change of changes) {
      if (!isToolOfServer(change.tool, serverName)) {
        throw new Error(
          `MCP disabled tool "${change.tool}" does not belong to server "${serverName}"`,
        );
      }
    }
    const disabled = new Set(stored.disabledTools ?? []);
    for (const change of changes) {
      if (change.enabled) {
        disabled.delete(change.tool);
      } else {
        disabled.add(change.tool);
      }
    }
    const normalized = normalizeToolNames([...disabled]);
    const { disabledTools: _previous, ...server } = stored;
    this.replace(
      normalized.length > 0 ? { ...server, disabledTools: normalized } : server,
    );
    await this.persist();
  }

  /** Save a completed OAuth sign-in for a server that still expects one. */
  async saveOAuth(
    serverName: string,
    url: string,
    oauth: McpOAuthCredential,
  ): Promise<void> {
    await this.refresh();
    const stored = find(this.state.servers, serverName);
    if (stored === undefined || stored.auth !== "oauth" || stored.url !== url) {
      throw new Error(
        `MCP server ${serverName} changed while it was being authorized; connect it again`,
      );
    }
    this.replace({ ...stored, oauth });
    await this.persist();
  }

  /**
   * Replace, or with `undefined` remove, the sign-in that `refreshToken`
   * belongs to. Answers false, saving nothing, when the server was signed in
   * again, changed, or removed meanwhile.
   */
  async replaceOAuth(
    serverName: string,
    refreshToken: string,
    oauth: McpOAuthCredential | undefined,
  ): Promise<boolean> {
    await this.refresh();
    const stored = find(this.state.servers, serverName);
    if (
      stored?.auth !== "oauth" ||
      stored.oauth?.tokens.refresh_token !== refreshToken
    ) {
      return false;
    }
    const { oauth: _previous, ...server } = stored;
    this.replace(oauth === undefined ? server : { ...server, oauth });
    await this.persist();
    return true;
  }

  async remove(serverName: string): Promise<void> {
    const servers = this.state.servers.filter(
      (candidate) => candidate.serverName !== serverName,
    );
    if (servers.length === this.state.servers.length) {
      return;
    }
    this.stateVersion += 1;
    this.state = { version: 1, servers };
    await this.persist();
  }

  private expired(oauth: McpOAuthCredential): boolean {
    return oauth.expiresAt !== undefined && oauth.expiresAt <= this.now();
  }

  private replace(stored: StoredServer): void {
    this.stateVersion += 1;
    this.state = {
      version: 1,
      servers: [
        ...this.state.servers.filter(
          (candidate) => candidate.serverName !== stored.serverName,
        ),
        stored,
      ],
    };
  }

  private persist(): Promise<void> {
    return this.file.write({ version: 1, servers: sorted(this.state.servers) });
  }
}

function publicEntry(stored: StoredServer): McpServerEntry {
  return {
    serverName: stored.serverName,
    url: stored.url,
    auth: stored.auth,
    enabled: stored.enabled,
    offByDefault: stored.offByDefault ?? false,
    disabledTools: [...(stored.disabledTools ?? [])],
  };
}

function normalizeToolNames(names: readonly string[]): string[] {
  return [...new Set(names)].sort(compareText);
}

function find(
  servers: StoredServer[],
  serverName: string,
): StoredServer | undefined {
  return servers.find((entry) => entry.serverName === serverName);
}

function sorted(servers: StoredServer[]): StoredServer[] {
  // Plain code-unit order keeps the file and the API stable across locales.
  return [...servers].sort((left, right) =>
    compareText(left.serverName, right.serverName),
  );
}

function parseMcpFile(value: unknown): McpFile {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !Array.isArray(value.servers)
  ) {
    throw new Error("MCP server file has an unsupported format");
  }
  return { version: 1, servers: (value.servers as unknown[]).map(parseEntry) };
}

/** Keep only the known fields so retired ones drop out on the next write. */
function parseEntry(value: unknown): StoredServer {
  if (!isRecord(value)) {
    throw unsupported();
  }
  const {
    serverName,
    url,
    token,
    enabled,
    auth,
    oauth,
    offByDefault,
    disabledTools,
  } = value;
  if (
    typeof serverName !== "string" ||
    typeof url !== "string" ||
    (token !== undefined && token !== null && typeof token !== "string") ||
    (enabled !== undefined && typeof enabled !== "boolean") ||
    (offByDefault !== undefined && typeof offByDefault !== "boolean") ||
    (disabledTools !== undefined &&
      (!isStringArray(disabledTools) ||
        disabledTools.some((name) => name.trim() === ""))) ||
    (auth !== undefined && !mcpAuthModes.includes(auth as McpAuth))
  ) {
    throw unsupported();
  }
  // A hand-edited `null` reads as no token, the same as omitting it.
  const savedToken = typeof token === "string" ? token : undefined;
  // Files written before auth modes existed: a saved token meant bearer.
  const mode: McpAuth =
    (auth as McpAuth | undefined) ??
    (savedToken === undefined ? "none" : "bearer");
  const entry: StoredServer = {
    serverName,
    url,
    auth: mode,
    enabled: enabled ?? true,
    ...(offByDefault === true ? { offByDefault: true } : {}),
  };
  const normalizedDisabled = normalizeToolNames(disabledTools ?? []);
  if (normalizedDisabled.length > 0) {
    entry.disabledTools = normalizedDisabled;
  }
  if (mode === "bearer" && savedToken !== undefined) {
    entry.token = savedToken;
  }
  if (mode === "oauth" && oauth !== undefined && oauth !== null) {
    entry.oauth = parseOAuth(oauth);
  }
  return entry;
}

function parseOAuth(value: unknown): McpOAuthCredential {
  if (!isRecord(value)) {
    throw unsupported();
  }
  const { redirectUri, client, tokens, expiresAt } = value;
  if (
    typeof redirectUri !== "string" ||
    !isRecord(client) ||
    typeof client.client_id !== "string" ||
    !isRecord(tokens) ||
    typeof tokens.access_token !== "string" ||
    (expiresAt !== undefined && typeof expiresAt !== "number")
  ) {
    throw unsupported();
  }
  const credential: McpOAuthCredential = {
    redirectUri,
    client: client as StoredOAuthClientInformation,
    tokens: tokens as StoredOAuthTokens,
  };
  return expiresAt === undefined ? credential : { ...credential, expiresAt };
}

function unsupported(): Error {
  return new Error("MCP server file has an unsupported format");
}
