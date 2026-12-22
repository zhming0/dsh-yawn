import { JsonStateFile } from "./atomic-file.js";
import { isObject, isRecord } from "./validation.js";

import type { SessionRecord } from "./types.js";

interface StateFile {
  version: 1;
  sessions: Record<string, SessionRecord>;
  /**
   * Profile picked in the browser for a session that has no sandbox yet. The
   * choice moves onto the session record when the sandbox is provisioned.
   */
  pendingProfiles: Record<string, string>;
  /**
   * MCP servers a session turned off before its first prompt. Kept apart from
   * the sandbox record: the choice outlives hibernation and expiry, because
   * it belongs to the conversation, not to its sandbox. Every session gets
   * one when its first turn starts, or sooner if the browser picks; dsh has
   * no session-deletion signal, so entries stay, like `pendingProfiles`.
   */
  disabledMcpServers: Record<string, string[]>;
}

export class SessionStore {
  private state: StateFile = {
    version: 1,
    sessions: {},
    pendingProfiles: {},
    disabledMcpServers: {},
  };
  private readonly file: JsonStateFile<StateFile>;

  constructor(path: string) {
    this.file = new JsonStateFile(path, parseState, () => ({
      version: 1,
      sessions: {},
      pendingProfiles: {},
      disabledMcpServers: {},
    }));
  }

  async initialize(): Promise<void> {
    this.state = await this.file.initialize();
  }

  get(sessionId: string): SessionRecord | undefined {
    return this.state.sessions[sessionId];
  }

  values(): SessionRecord[] {
    return Object.values(this.state.sessions);
  }

  async set(record: SessionRecord): Promise<void> {
    this.state.sessions[record.sessionId] = record;
    delete this.state.pendingProfiles[record.sessionId];
    await this.persist();
  }

  /**
   * Fill in a workspace for records saved before per-profile workspaces
   * existed, persisting the state file at most once.
   */
  async backfillWorkspace(workspace: string): Promise<void> {
    let changed = false;
    for (const record of Object.values(this.state.sessions)) {
      if (record.workspace === undefined) {
        record.workspace = workspace;
        changed = true;
      }
    }
    if (changed) {
      await this.persist();
    }
  }

  async delete(sessionId: string): Promise<void> {
    delete this.state.sessions[sessionId];
    await this.persist();
  }

  pendingProfile(sessionId: string): string | undefined {
    return this.state.pendingProfiles[sessionId];
  }

  async setPendingProfile(sessionId: string, profile: string): Promise<void> {
    this.state.pendingProfiles[sessionId] = profile;
    await this.persist();
  }

  /** The servers this session turned off; undefined when it never chose. */
  disabledMcpServers(sessionId: string): readonly string[] | undefined {
    return this.state.disabledMcpServers[sessionId];
  }

  /**
   * Changes the in-memory state before it returns; the promise is the write.
   * An empty list is a choice too — every server on — and is kept, so a later
   * change to a server's default leaves this session alone.
   */
  setDisabledMcpServers(
    sessionId: string,
    serverNames: string[],
  ): Promise<void> {
    this.state.disabledMcpServers[sessionId] = serverNames;
    return this.persist();
  }

  private persist(): Promise<void> {
    return this.file.write(this.state);
  }
}

function parseState(value: unknown): StateFile {
  if (!isRecord(value) || value.version !== 1 || !isObject(value.sessions)) {
    throw new Error("sandbox session state has an unsupported format");
  }
  const pendingProfiles = isObject(value.pendingProfiles)
    ? (value.pendingProfiles as Record<string, string>)
    : {};
  const disabledMcpServers = isObject(value.disabledMcpServers)
    ? (value.disabledMcpServers as Record<string, string[]>)
    : {};
  return {
    version: 1,
    sessions: backfillStartTimes(
      value.sessions as Record<string, SessionRecord>,
    ),
    pendingProfiles,
    disabledMcpServers,
  };
}

/**
 * Records persisted before this package tracked a start time carry no
 * `createdAt`. Leaving it absent would make every read of such a record lie by
 * omission — the status view would drop the field, and the browser's contract
 * rejects a view without it. `updatedAt` is the oldest timestamp the host has
 * for a legacy record, so that is what it becomes. A wake or a checkpoint
 * copies the field forward, so the backfill survives the next write.
 */
function backfillStartTimes(
  sessions: Record<string, SessionRecord>,
): Record<string, SessionRecord> {
  for (const record of Object.values(sessions)) {
    if (record.createdAt === undefined) {
      record.createdAt = record.updatedAt;
    }
  }
  return sessions;
}
