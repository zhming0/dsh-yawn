/**
 * `read_session`'s reader subagent and the private tools it uses.
 *
 * The caller asks a question about one target session. A fresh local subagent
 * starts with its parent's preset, and this module adds three read-only tools
 * to that one child: an orientation view of the current surface, full-text
 * search inside the target session, and an exact event read with neighbors.
 * The child searches, reads, verifies later revisions, and returns a concise
 * answer; the caller never receives the target session's full transcript.
 *
 * The child inherits the parent's preset, then restricts its inherited tool
 * set to empty and adds the three reader tools as its own registrations. Its
 * executable tools are therefore only the read-only reader tools.
 *
 * @module @zhming0/dsh-yawn/session-reader
 */

import { randomUUID } from "node:crypto";

import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import type { SessionId, SessionSeq } from "@deepseek-ai/dsh-session";
import { defineTool, type ToolDefinition } from "@deepseek-ai/dsh-tools";

import { isRecord } from "../core/validation.js";

const OVERVIEW_MAX_CHARS = 20_000;
const SEARCH_LIMIT = 20;
const EVENT_TEXT_MAX_CHARS = 8_000;
const NEIGHBOR_SNIPPET_CHARS = 240;
const ANSWER_MAX_CHARS = 16_000;
export const READER_TOOL_TIMEOUT_MS = 180_000;

/** The reader subagent contract this module uses from `ctx.subagents`. */
export interface ReaderSubagentRuntime {
  startActivation(spec: {
    readonly provider: string;
    readonly delivery: "caller";
    readonly label: string;
    readonly childId: SessionId;
    readonly parent: Agent;
    readonly prompt: readonly ContentBlock[];
    readonly signal: AbortSignal;
  }): Promise<{
    readonly childId: SessionId;
    readonly result: Promise<{
      readonly output: readonly ContentBlock[];
      readonly stopReason: string;
      readonly diagnostic?: string;
    }>;
  }>;
}

/** Exact session reads the reader tools use from `ctx.sessionQuery`. */
export interface ReaderSessionQuery {
  readSurface(sessionId: SessionId): Promise<unknown>;
  readTitleSnapshot(
    sessionId: SessionId,
    signal?: AbortSignal,
  ): Promise<{
    readonly session?: unknown;
    readonly title?: { readonly title?: unknown };
  }>;
  filterEvents(
    sessionId: SessionId,
    filters: readonly unknown[],
  ): Promise<readonly unknown[]>;
  readEvent(
    request: {
      readonly sessionId: SessionId;
      readonly seq: SessionSeq;
      readonly before?: number;
      readonly after?: number;
    },
    signal?: AbortSignal,
  ): Promise<unknown>;
}

/** Full-text search the reader tools use when `ctx.sessionSearch` is mounted. */
export interface ReaderSessionSearch {
  capabilities(): {
    readonly enabled: boolean;
    readonly indexedFields: readonly string[];
    readonly maxLimit: number;
  };
  searchSession(
    query: {
      readonly sessionId: SessionId;
      readonly query: string;
      readonly limit: number;
      readonly fields?: readonly string[];
    },
    options?: { readonly signal?: AbortSignal },
  ): Promise<{
    readonly sessionId: SessionId;
    readonly items: readonly unknown[];
    readonly hasMore: boolean;
    readonly complete: boolean;
  }>;
}

export interface SessionReaderRuntime {
  readonly subagents: ReaderSubagentRuntime;
  readonly query: ReaderSessionQuery;
  readonly search: () => ReaderSessionSearch | undefined;
  readonly onAgentCreated: (
    listener: (agent: Agent) => undefined | Promise<undefined>,
  ) => unknown;
}

export interface ReadSessionResult {
  readonly session_id: string;
  readonly answer: string;
  readonly stop_reason: string;
  readonly diagnostic?: string;
  readonly truncated?: true;
}

export interface SessionReader {
  read(
    agent: Agent,
    sessionId: SessionId,
    question: string | undefined,
    signal: AbortSignal,
  ): Promise<ReadSessionResult>;
}

interface ConversationItem {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly checkpoint: boolean;
  readonly seq?: string;
}

type RetainedItem = ConversationItem;

interface RetainedOverview {
  readonly items: readonly ConversationItem[];
  readonly originalMessages: number;
  readonly retainedMessages: number;
  readonly omittedMessages: number;
  readonly omittedChars: number;
  readonly compacted: boolean;
  readonly truncated: boolean;
}

/**
 * Build one reader bound to the host-wide agent-created event. Each
 * `read_session` call registers the child's private tools before the child
 * starts its first turn, then waits for the child's final answer.
 */
export function createSessionReader(
  runtime: SessionReaderRuntime,
): SessionReader {
  const pending = new Map<string, readonly ToolDefinition[]>();

  runtime.onAgentCreated((agent) => {
    const tools = pending.get(String(agent.id));
    if (tools === undefined) {
      return undefined;
    }
    pending.delete(String(agent.id));
    return installTools(agent, tools);
  });

  return {
    async read(agent, sessionId, question, signal) {
      signal.throwIfAborted();
      const childId = randomUUID() as SessionId;
      const tools = createReaderTools(sessionId, runtime);
      pending.set(String(childId), tools);
      let activation: Awaited<
        ReturnType<ReaderSubagentRuntime["startActivation"]>
      >;
      try {
        activation = await runtime.subagents.startActivation({
          provider: "spawn",
          delivery: "caller",
          label: "session-reader",
          childId,
          parent: agent,
          prompt: [
            {
              type: "text",
              text: readerPrompt(sessionId, question),
            },
          ],
          signal,
        });
      } catch (error) {
        pending.delete(String(childId));
        throw error;
      }
      try {
        const result = await activation.result;
        signal.throwIfAborted();
        return readerResult(sessionId, result);
      } finally {
        pending.delete(String(childId));
      }
    },
  };
}

/** The private tools installed only on one reader child. */
export function createReaderTools(
  sessionId: SessionId,
  runtime: Pick<SessionReaderRuntime, "query" | "search">,
): ToolDefinition[] {
  const overview = defineTool({
    name: "session_reader_overview",
    host: "independent",
    description:
      "Read the target session's title, metadata, compaction checkpoints, and current model-visible user/assistant conversation. Start here for orientation; older detail omitted by the preview must be found with session_reader_search.",
    parameters: {},
    output: textOutput(),
    async execute() {
      return readOverview(sessionId, runtime);
    },
  });
  const search = defineTool({
    name: "session_reader_search",
    host: "independent",
    description:
      "Full-text search inside the target session over user prompts, assistant responses, thinking, tool calls, and tool results. Every word in the query must appear in the matched text, ignoring case; quote words to match one phrase. Returns event seq numbers for session_reader_read_event.",
    parameters: {
      query: {
        type: "string",
        required: true,
        description:
          "Short focused search terms or a quoted phrase. Try different terms when a search misses.",
      },
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      return searchSession(sessionId, String(args.query), runtime, exec.signal);
    },
  });
  const readEvent = defineTool({
    name: "session_reader_read_event",
    host: "independent",
    description:
      "Read one exact event from the target session, with optional neighboring raw-event summaries. Use the event sequence from a search hit or overview pointer.",
    parameters: {
      seq: {
        type: "integer",
        required: true,
        description: "Target event sequence number.",
      },
      before: {
        type: "integer",
        description:
          "Number of preceding raw events to summarize, 0 to 5. Defaults to 1.",
      },
      after: {
        type: "integer",
        description:
          "Number of following raw events to summarize, 0 to 5. Defaults to 1.",
      },
    },
    output: textOutput(),
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      return readSessionEvent(sessionId, args, runtime, exec.signal);
    },
  });
  return [overview, search, readEvent];
}

function readerPrompt(
  sessionId: SessionId,
  question: string | undefined,
): string {
  const focus =
    question?.trim() ||
    "Give a general orientation: the session's goal, current state, key decisions, important outcomes, and open or unfinished items.";
  return `You are a read-only session reader. Read session ${String(sessionId)} and answer the question below. You are not continuing that session's work; do not modify files, run commands, browse the web, or delegate work.

Use only these tools:
- session_reader_overview: the target session's title, metadata, compaction checkpoints, and current user/assistant conversation preview.
- session_reader_search: full-text search within the target session. Every word must appear; quote a phrase to match it as one phrase. Use short focused terms and try related terms when needed.
- session_reader_read_event: read one event by seq, with optional neighboring events.

Work like a careful reader of a long history:
1. Start with session_reader_overview unless the question points at one known event.
2. For older detail the preview omits, search the target session, then read the promising events.
3. Do not trust the first hit blindly. Check later events and the current overview for revisions, reversals, or superseded attempts. Tool calls record attempted actions, not outcomes.
4. Cite event seq numbers for important facts and quote short exact snippets when wording matters.
5. State clearly what you could not find and mention when search coverage is incomplete.
6. Keep the final answer concise and useful to the caller.

Question: ${focus}`;
}

async function readOverview(
  sessionId: SessionId,
  runtime: Pick<SessionReaderRuntime, "query">,
): Promise<string> {
  let title: string | undefined;
  try {
    const snapshot = await runtime.query.readTitleSnapshot(sessionId);
    const value = snapshot.title?.title;
    if (typeof value === "string" && value.trim() !== "") {
      title = value;
    }
  } catch {
    // The surface read below reports a missing session; a title is optional.
  }
  const surface = asRecord(await runtime.query.readSurface(sessionId));
  if (surface === undefined) {
    throw new Error("session query returned no surface");
  }
  const session = asRecord(surface.session);
  const headerId =
    typeof session?.id === "string" ? session.id : String(sessionId);
  const cwd = typeof session?.cwd === "string" ? session.cwd : undefined;
  const captured = surface.capturedThroughSeq;
  const capturedText =
    typeof captured === "number" || typeof captured === "string"
      ? String(captured)
      : "none";
  const events = Array.isArray(surface.events) ? surface.events : [];
  const projected = projectConversation(events);
  const retained = retainConversation(projected, OVERVIEW_MAX_CHARS);
  const lines = [
    `Session ${headerId}${title === undefined ? "" : ` — ${title}`}`,
    ...(cwd === undefined ? [] : [`CWD: ${cwd}`]),
    `Captured through seq: ${capturedText}`,
    `Compacted: ${retained.compacted ? "yes" : "no"}`,
    `Projected messages: ${retained.retainedMessages}/${retained.originalMessages}${retained.omittedMessages > 0 ? ` (${retained.omittedMessages} omitted)` : ""}`,
    `Skipped chars: ${retained.omittedChars}${retained.truncated ? " (preview truncated; search and read events for older detail)" : ""}`,
    "",
  ];
  if (retained.items.length === 0) {
    lines.push("(No user or assistant text messages on the current surface.)");
  } else {
    for (const item of retained.items) {
      const seq = item.seq === undefined ? "" : ` seq ${item.seq}`;
      const label = item.checkpoint
        ? `compaction-summary${seq}`
        : `${item.role}${seq}`;
      lines.push(`[${label}] ${item.text}`, "");
    }
  }
  return lines.join("\n").trimEnd();
}

async function searchSession(
  sessionId: SessionId,
  rawQuery: string,
  runtime: Pick<SessionReaderRuntime, "query" | "search">,
  signal: AbortSignal,
): Promise<string> {
  const query = normalizeQuery(rawQuery);
  const service = runtime.search();
  const lines: string[] = [];
  let message: string;
  if (service !== undefined && service.capabilities().enabled) {
    const result = await service.searchSession(
      { sessionId, query, limit: SEARCH_LIMIT },
      { signal },
    );
    if (String(result.sessionId) !== String(sessionId)) {
      throw new Error("session search answered for a different session");
    }
    lines.push(
      `Session ${String(sessionId)} search for ${JSON.stringify(query)} (${result.items.length} hit${result.items.length === 1 ? "" : "s"}):`,
    );
    result.items.forEach((item, index) => {
      const hit = asRecord(item);
      if (hit === undefined) {
        return;
      }
      const seq = formatSeq(hit.seq);
      const field = typeof hit.field === "string" ? hit.field : "event";
      const time = formatTime(hit.time);
      const snippet = truncateText(
        typeof hit.snippet === "string" ? hit.snippet : "",
        600,
      );
      lines.push(
        `${index + 1}. ${seq} | ${field}${time === undefined ? "" : ` | ${time}`}`,
        `   ${snippet}`,
      );
    });
    if (result.items.length === 0) {
      lines.push("No event matches found.");
    }
    if (result.hasMore) {
      lines.push(
        "",
        "Result cap reached; narrow the query or use a more specific phrase.",
      );
    }
    if (!result.complete) {
      lines.push(
        "",
        "Search coverage is incomplete: some stored history is not indexed yet, so matches may be missing.",
      );
    }
    message = lines.join("\n").trimEnd();
    return message;
  }
  // The deployment may have no search backend; fall back to the session's
  // literal text scan so reading still works over stored events.
  const docs = await runtime.query.filterEvents(sessionId, [
    { kind: "text", text: query },
  ]);
  const bounded = docs.slice(-SEARCH_LIMIT);
  lines.push(
    `Session ${String(sessionId)} literal search for ${JSON.stringify(query)} (${bounded.length} hit${bounded.length === 1 ? "" : "s"}; full-text index unavailable):`,
  );
  bounded.forEach((item, index) => {
    const doc = asRecord(item);
    if (doc === undefined) {
      return;
    }
    const seq = formatSeq(doc.seq);
    const type = typeof doc.type === "string" ? doc.type : "event";
    const time = formatTime(doc.time);
    const text = truncateText(
      typeof doc.text === "string" ? doc.text : "",
      600,
    );
    lines.push(
      `${index + 1}. ${seq} | ${type}${time === undefined ? "" : ` | ${time}`}`,
      `   ${text}`,
    );
  });
  if (bounded.length === 0) {
    lines.push("No literal matches found.");
  }
  if (docs.length > bounded.length) {
    lines.push("", "Older hits were omitted; use a more specific phrase.");
  }
  message = lines.join("\n").trimEnd();
  return message;
}

async function readSessionEvent(
  sessionId: SessionId,
  args: { seq: number; before?: number; after?: number },
  runtime: Pick<SessionReaderRuntime, "query">,
  signal: AbortSignal,
): Promise<string> {
  const seq = args.seq;
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new Error("seq must be a non-negative integer");
  }
  const before = clampCount(args.before, 1);
  const after = clampCount(args.after, 1);
  const window = asRecord(
    await runtime.query.readEvent(
      { sessionId, seq: seq as SessionSeq, before, after },
      signal,
    ),
  );
  if (window === undefined) {
    throw new Error("event read returned no window");
  }
  const target = asRecord(window.target);
  if (target === undefined) {
    throw new Error("event read returned no target event");
  }
  const lines = [
    `Session ${String(sessionId)} event seq ${typeof target.seq === "number" || typeof target.seq === "string" ? String(target.seq) : "unknown"}`,
    `Type: ${fieldText(target.type)} | Time: ${formatTime(target.time) ?? "unknown"}`,
    "",
    "Target event:",
    formatEventBody(target),
    "",
  ];
  const events = Array.isArray(window.events) ? window.events : [];
  const neighbors = events.filter(
    (event) => String(asRecord(event)?.seq) !== String(target.seq),
  );
  if (neighbors.length > 0) {
    lines.push("Neighboring events:");
    for (const neighbor of neighbors) {
      const event = asRecord(neighbor);
      if (event === undefined) {
        continue;
      }
      const text = truncateText(
        eventText(event) || compactJson(event.data),
        NEIGHBOR_SNIPPET_CHARS,
      );
      lines.push(
        `- seq ${formatSeq(event.seq)} | ${fieldText(event.type)} | ${formatTime(event.time) ?? "unknown"}${text === "" ? "" : `\n  ${text}`}`,
      );
    }
  }
  return lines.join("\n").trimEnd();
}

function formatEventBody(event: Record<string, unknown>): string {
  const text = eventText(event);
  const body = text === "" ? compactJson(event.data) : text;
  return truncateText(body, EVENT_TEXT_MAX_CHARS);
}

function projectConversation(events: readonly unknown[]): ConversationItem[] {
  const items: ConversationItem[] = [];
  for (const raw of events) {
    const event = asRecord(raw);
    if (event === undefined) {
      continue;
    }
    const data = asRecord(event.data);
    const seq =
      typeof event.seq === "number" || typeof event.seq === "string"
        ? String(event.seq)
        : undefined;
    if (event.type === "user/message") {
      const source = asRecord(data?.source);
      const checkpoint = source?.kind === "compact-checkpoint";
      if (!checkpoint && source?.kind !== "user") {
        continue;
      }
      const text = contentText(data?.content);
      if (text !== "") {
        items.push({
          role: "user",
          text,
          checkpoint,
          ...(seq === undefined ? {} : { seq }),
        });
      }
    } else if (event.type === "assistant/message") {
      const message = asRecord(data?.message);
      const text = textOnlyContent(message?.content);
      if (text !== "") {
        items.push({
          role: "assistant",
          text,
          checkpoint: false,
          ...(seq === undefined ? {} : { seq }),
        });
      }
    }
  }
  return items;
}

function retainConversation(
  items: readonly ConversationItem[],
  maxChars: number,
): RetainedOverview {
  const originalChars = items.reduce((sum, item) => sum + item.text.length, 0);
  const retained: RetainedItem[] = items.map((item) => ({
    ...item,
  }));
  let omittedMessages = 0;
  const size = (): number =>
    retained.reduce(
      (sum, item) => sum + item.text.length + item.role.length + 12,
      0,
    );
  while (size() > maxChars) {
    const newest = retained.length - 1;
    const dropIndex = retained.findIndex(
      (item, index) => !item.checkpoint && index !== newest,
    );
    if (dropIndex < 0) {
      break;
    }
    retained.splice(dropIndex, 1);
    omittedMessages += 1;
  }
  while (size() > maxChars) {
    let longestIndex = -1;
    let longestLength = 0;
    for (const [index, item] of retained.entries()) {
      if (item.text.length > longestLength) {
        longestIndex = index;
        longestLength = item.text.length;
      }
    }
    if (longestIndex < 0) {
      break;
    }
    const overflow = size() - maxChars;
    const item = retained[longestIndex];
    if (item === undefined) {
      break;
    }
    const target = Math.max(0, item.text.length - overflow);
    const shortened = truncateMiddle(item.text, target);
    if (shortened.length >= item.text.length) {
      break;
    }
    retained[longestIndex] = { ...item, text: shortened };
  }
  const retainedChars = retained.reduce(
    (sum, item) => sum + item.text.length,
    0,
  );
  return {
    items: retained.map(({ role, text, checkpoint, seq }) => ({
      role,
      text,
      checkpoint,
      ...(seq === undefined ? {} : { seq }),
    })),
    originalMessages: items.length,
    retainedMessages: retained.length,
    omittedMessages,
    omittedChars: Math.max(0, originalChars - retainedChars),
    compacted: items.some((item) => item.checkpoint),
    truncated: omittedMessages > 0 || retainedChars < originalChars,
  };
}

/** The installed tools from one reader child are disposed with that agent. */
async function installTools(
  agent: Agent,
  tools: readonly ToolDefinition[],
): Promise<undefined> {
  await agent.ctx.inject(["tools"], (agentScope) => {
    agentScope.effect(() => {
      const disposers: Array<() => void> = [];
      try {
        disposers.push(agentScope.tools.restrict({ allow: [] }));
        for (const tool of tools) {
          disposers.push(agentScope.tools.register(tool));
        }
      } catch (error) {
        for (const dispose of disposers) {
          dispose();
        }
        throw error;
      }
      return () => {
        for (const dispose of disposers) {
          dispose();
        }
      };
    });
  });
  return undefined;
}

function readerResult(
  sessionId: SessionId,
  result: {
    readonly output: readonly ContentBlock[];
    readonly stopReason: string;
    readonly diagnostic?: string;
  },
): ReadSessionResult {
  const answer = blocksText(result.output);
  if (answer === undefined) {
    const suffix =
      result.diagnostic === undefined ? "" : `: ${result.diagnostic}`;
    throw new Error(
      `session reader returned no answer (${result.stopReason}${suffix})`,
    );
  }
  const truncated = answer.length > ANSWER_MAX_CHARS;
  const bounded = truncated ? `${answer.slice(0, ANSWER_MAX_CHARS)}…` : answer;
  return {
    session_id: String(sessionId),
    answer: bounded,
    stop_reason: result.stopReason,
    ...(result.diagnostic === undefined
      ? {}
      : { diagnostic: result.diagnostic }),
    ...(truncated ? { truncated: true as const } : {}),
  };
}

function textOutput() {
  return {
    schema: { type: "string" as const },
    render: (_args: unknown, value: unknown) => [
      { type: "text" as const, text: String(value) },
    ],
  };
}

function contentText(value: unknown): string {
  return messageContent(value, false);
}

function textOnlyContent(value: unknown): string {
  return messageContent(value, true);
}

function messageContent(value: unknown, textOnly: boolean): string {
  if (!Array.isArray(value)) {
    return "";
  }
  const parts: string[] = [];
  for (const raw of value) {
    const block = asRecord(raw);
    if (block === undefined) {
      continue;
    }
    if (block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    } else if (!textOnly && block.type === "tool-call") {
      if (typeof block.name === "string") {
        parts.push(block.name);
      }
      if (typeof block.arguments === "string") {
        parts.push(block.arguments);
      }
    }
  }
  return parts
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("\n");
}

function eventText(event: Record<string, unknown>): string {
  const data = asRecord(event.data);
  switch (event.type) {
    case "user/message":
      return contentText(data?.content);
    case "assistant/message": {
      const message = asRecord(data?.message);
      return messageContent(message?.content, false);
    }
    case "tool/call":
      return joinText([data?.name, data?.arguments]);
    case "tool/result": {
      const message = asRecord(data?.message);
      const error = asRecord(data?.error);
      return joinText([
        contentText(message?.content),
        error?.name,
        error?.code,
      ]);
    }
    case "turn/end": {
      const reason = asRecord(data?.reason);
      if (reason?.kind === "error") {
        const failure = asRecord(reason.error);
        return joinText(["error", failure?.message]);
      }
      if (typeof reason?.kind === "string") {
        return reason.kind;
      }
      return "";
    }
    default:
      return "";
  }
}

function joinText(parts: readonly unknown[]): string {
  return parts
    .flatMap((part) =>
      typeof part === "string" && part.trim() !== "" ? [part.trim()] : [],
    )
    .join("\n");
}

function blocksText(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const texts: string[] = [];
  for (const raw of value) {
    const block = asRecord(raw);
    if (
      block?.type === "text" &&
      typeof block.text === "string" &&
      block.text.trim() !== ""
    ) {
      texts.push(block.text);
    }
  }
  return texts.length === 0 ? undefined : texts.join("\n");
}

function normalizeQuery(value: string): string {
  const query = value.trim().replace(/\s+/gu, " ");
  if (query === "") {
    throw new Error("query must contain non-whitespace text");
  }
  if (query.includes("\0")) {
    throw new Error("query must not contain NUL");
  }
  return query;
}

function clampCount(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(5, Math.max(0, Math.trunc(value)));
}

function formatSeq(value: unknown): string {
  return typeof value === "number" || typeof value === "string"
    ? `seq ${String(value)}`
    : "seq unknown";
}

function formatTime(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function fieldText(value: unknown): string {
  return typeof value === "string" && value !== "" ? value : "unknown";
}

function truncateText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  if (max <= 0) {
    return "";
  }
  let keep = max;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const omitted = Math.max(0, text.length - keep);
    const marker = `\n[… omitted ${omitted} chars …]\n`;
    if (keep <= marker.length) {
      return text.slice(0, max);
    }
    const head = Math.ceil((keep - marker.length) / 2);
    const tail = keep - marker.length - head;
    const candidate = `${text.slice(0, head)}${marker}${tail === 0 ? "" : text.slice(-tail)}`;
    if (candidate.length <= max) {
      return candidate;
    }
    keep -= candidate.length - max;
  }
  return text.slice(0, max);
}

function compactJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}
