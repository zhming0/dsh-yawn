import { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createScope } from "@deepseek-ai/dsh-scope";
import type { SessionId } from "@deepseek-ai/dsh-session";
import toolsPlugin, {
  defineTool,
  type ToolDefinition,
  type ToolRunContext,
} from "@deepseek-ai/dsh-tools";
import { NativeToolRegistry } from "@deepseek-ai/dsh-tools/pipeline";
import { describe, expect, it } from "vitest";

import {
  createReaderTools,
  createSessionReader,
  type ReaderSessionQuery,
  type ReaderSessionSearch,
  type ReaderSubagentRuntime,
} from "../../src/sessions/session-reader.js";

const target = "target-session" as SessionId;

function exec(signal = new AbortController().signal): ToolRunContext {
  return { signal } as unknown as ToolRunContext;
}

function tools(
  query: Partial<ReaderSessionQuery> = {},
  search?: ReaderSessionSearch,
): Map<string, ToolDefinition> {
  return new Map(
    createReaderTools(target, {
      query: {
        readSurface: async () => ({}),
        readTitleSnapshot: async () => ({}),
        filterEvents: async () => [],
        readEvent: async () => ({}),
        ...query,
      },
      search: () => search,
    }).map((tool) => [tool.name, tool]),
  );
}

async function runTool(
  definitions: Map<string, ToolDefinition>,
  name: string,
  args: unknown = {},
  runExec = exec(),
): Promise<unknown> {
  const tool = definitions.get(name);
  if (tool === undefined) {
    throw new Error(`missing tool ${name}`);
  }
  return tool.execute(args, runExec);
}

function surface(events: readonly unknown[]) {
  return {
    session: { id: target, cwd: "/repo" },
    capturedThroughSeq: 12,
    events,
  };
}

const userMessage = (text: string, kind = "user", seq = 1) => ({
  type: "user/message",
  seq,
  time: 1,
  data: {
    source: { kind },
    content: [{ type: "text", text }],
  },
});

const assistantMessage = (text: string, seq = 2) => ({
  type: "assistant/message",
  seq,
  time: 2,
  data: {
    message: {
      content: [
        { type: "text", text },
        { type: "reasoning", text: "hidden reasoning" },
      ],
    },
  },
});

describe("createSessionReader", () => {
  it("spawns a caller-delivered reader, hides inherited tools, and returns its answer", async () => {
    let onAgentCreated:
      | ((agent: Agent) => undefined | Promise<undefined>)
      | undefined;
    const registered: string[] = [];
    const restrictions: Array<unknown> = [];
    const inheritedTools = ["write_file", "bash"];
    let captured:
      | Parameters<ReaderSubagentRuntime["startActivation"]>[0]
      | undefined;
    const runtime: ReaderSubagentRuntime = {
      startActivation: async (spec) => {
        captured = spec;
        const child = {
          id: spec.childId,
          session: { header: {} },
          ctx: {
            inject: (
              _services: string[],
              callback: (scope: {
                tools: {
                  register: (tool: ToolDefinition) => () => void;
                  restrict: (filter: unknown) => () => void;
                };
                effect: (factory: () => () => void) => void;
              }) => void,
            ) => {
              const effects: Array<() => void> = [];
              callback({
                tools: {
                  register: (tool) => {
                    registered.push(tool.name);
                    return () => undefined;
                  },
                  restrict: (filter) => {
                    restrictions.push(filter);
                    return () => undefined;
                  },
                },
                effect: (factory) => {
                  effects.push(factory());
                },
              });
              return {
                dispose: () => {
                  for (const dispose of effects.splice(0)) {
                    dispose();
                  }
                },
              };
            },
          },
        } as unknown as Agent;
        await Promise.resolve(onAgentCreated?.(child));
        return {
          childId: spec.childId,
          result: Promise.resolve({
            output: [{ type: "text", text: "The target session chose D:." }],
            stopReason: "completed",
          }),
        };
      },
    };
    const reader = createSessionReader({
      subagents: runtime,
      query: {
        readSurface: async () => surface([]),
        readTitleSnapshot: async () => ({}),
        filterEvents: async () => [],
        readEvent: async () => ({}),
      },
      search: () => undefined,
      onAgentCreated: (listener) => {
        onAgentCreated = listener;
        return () => undefined;
      },
    });
    const parent = { id: "parent" } as unknown as Agent;
    const result = await reader.read(
      parent,
      target,
      "what drive did it choose?",
      new AbortController().signal,
    );
    expect(result).toEqual({
      session_id: "target-session",
      answer: "The target session chose D:.",
      stop_reason: "completed",
    });
    expect(captured).toMatchObject({
      provider: "spawn",
      delivery: "caller",
      label: "session-reader",
      parent,
    });
    expect(captured?.prompt).toHaveLength(1);
    const promptBlock = captured?.prompt[0];
    expect(promptBlock?.type).toBe("text");
    expect(promptBlock?.type === "text" ? promptBlock.text : "").toContain(
      "what drive did it choose?",
    );
    expect(registered).toEqual([
      "session_reader_overview",
      "session_reader_search",
      "session_reader_read_event",
    ]);
    expect(restrictions).toEqual([{ allow: [] }]);
    // Own registrations stay visible; every inherited tool is hidden.
    const restriction = restrictions[0] as { allow?: readonly string[] };
    const visibleTools = [
      ...inheritedTools.filter(
        (name) =>
          restriction.allow === undefined || restriction.allow.includes(name),
      ),
      ...registered,
    ];
    expect(visibleTools).toEqual(registered);
  });

  it("asks for a general orientation when no question is given", async () => {
    let captured:
      | Parameters<ReaderSubagentRuntime["startActivation"]>[0]
      | undefined;
    const reader = createSessionReader({
      subagents: {
        startActivation: async (spec) => {
          captured = spec;
          return {
            childId: spec.childId,
            result: Promise.resolve({
              output: [{ type: "text", text: "summary" }],
              stopReason: "completed",
            }),
          };
        },
      },
      query: {
        readSurface: async () => surface([]),
        readTitleSnapshot: async () => ({}),
        filterEvents: async () => [],
        readEvent: async () => ({}),
      },
      search: () => undefined,
      onAgentCreated: () => undefined,
    });
    await reader.read(
      { id: "parent" } as unknown as Agent,
      target,
      undefined,
      new AbortController().signal,
    );
    const promptBlock = captured?.prompt[0];
    expect(promptBlock?.type).toBe("text");
    expect(promptBlock?.type === "text" ? promptBlock.text : "").toContain(
      "Give a general orientation",
    );
  });

  it("restricts a real registry: reader loses inherited writable tools while the parent keeps them", async () => {
    const ctx = new Context();
    ctx.provide("systemPrompt", {
      tools: () => () => undefined,
      section: () => () => undefined,
      getSectionOrder: () => 0,
    });
    await ctx.plugin(toolsPlugin);
    ctx.tools.setRoot(new NativeToolRegistry());
    let toolsBase: Context | undefined;
    await ctx.inject(["tools"], (scope) => {
      toolsBase = scope;
    });
    if (toolsBase === undefined) {
      throw new Error("tools context was not injected");
    }
    const base = toolsBase;
    let writes = 0;
    const presetKey = {};
    const preset = createScope(base, presetKey);
    preset.ctx.tools.register(
      defineTool({
        name: "write_file",
        host: "independent",
        description:
          "Write a file, used to prove the reader cannot inherit it.",
        parameters: {},
        output: {
          schema: { type: "string" as const },
          render: (_args, value) => [
            { type: "text" as const, text: String(value) },
          ],
        },
        async execute() {
          writes += 1;
          return "wrote";
        },
      }),
    );
    const parentAgent = {
      id: "parent",
      session: { header: {} },
    } as unknown as Agent;
    const parentScope = createScope(base, parentAgent, {
      parent: presetKey,
    });
    (parentAgent as unknown as { ctx: Context }).ctx = parentScope.ctx;

    let onAgentCreated:
      | ((agent: Agent) => undefined | Promise<undefined>)
      | undefined;
    let childAgent: Agent | undefined;
    const reader = createSessionReader({
      subagents: {
        startActivation: async (spec) => {
          const agent = {
            id: spec.childId,
            session: { header: { origin: "subagent" } },
          } as unknown as Agent;
          const scope = createScope(base, agent, {
            parent: parentAgent,
          });
          (agent as unknown as { ctx: Context }).ctx = scope.ctx;
          childAgent = agent;
          await Promise.resolve(onAgentCreated?.(agent));
          return {
            childId: spec.childId,
            result: Promise.resolve({
              output: [{ type: "text", text: "answer" }],
              stopReason: "completed",
            }),
          };
        },
      },
      query: {
        readSurface: async () => surface([]),
        readTitleSnapshot: async () => ({}),
        filterEvents: async () => [],
        readEvent: async () => ({}),
      },
      search: () => undefined,
      onAgentCreated: (listener) => {
        onAgentCreated = listener;
        return () => undefined;
      },
    });
    await reader.read(
      parentAgent,
      target,
      "what happened?",
      new AbortController().signal,
    );
    expect(childAgent).toBeDefined();
    const child = childAgent as Agent;
    expect(ctx.tools.get("write_file", child)).toBeUndefined();
    expect(
      ctx.tools
        .getAll(child)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual([
      "session_reader_overview",
      "session_reader_read_event",
      "session_reader_search",
    ]);
    expect(ctx.tools.get("write_file", parentAgent)?.name).toBe("write_file");

    const call = {
      type: "tool-call" as const,
      id: "call-1" as never,
      name: "write_file",
      arguments: "{}",
    };
    const childResult = await ctx.tools.execute({
      calls: [call],
      signal: new AbortController().signal,
      agent: child,
    });
    expect(childResult.results[0]?.result.isError).toBe(true);
    expect(writes).toBe(0);
    const parentResult = await ctx.tools.execute({
      calls: [call],
      signal: new AbortController().signal,
      agent: parentAgent,
    });
    expect(parentResult.results[0]?.result.isError).toBe(false);
    expect(writes).toBe(1);
  });

  it("reports incomplete reader results and missing output", async () => {
    const runtime = (result: {
      output: unknown[];
      stopReason: string;
      diagnostic?: string;
    }): ReaderSubagentRuntime => ({
      startActivation: async (spec) => ({
        childId: spec.childId,
        result: Promise.resolve(result as never),
      }),
    });
    const base = {
      query: {
        readSurface: async () => surface([]),
        readTitleSnapshot: async () => ({}),
        filterEvents: async () => [],
        readEvent: async () => ({}),
      },
      search: () => undefined,
      onAgentCreated: () => undefined,
    };
    const reader = createSessionReader({
      ...base,
      subagents: runtime({
        output: [{ type: "text", text: "partial" }],
        stopReason: "max-tokens",
        diagnostic: "cut off",
      }),
    });
    await expect(
      reader.read(
        { id: "parent" } as unknown as Agent,
        target,
        undefined,
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({
      answer: "partial",
      stop_reason: "max-tokens",
      diagnostic: "cut off",
    });
    const failed = createSessionReader({
      ...base,
      subagents: runtime({
        output: [],
        stopReason: "error",
        diagnostic: "boom",
      }),
    });
    await expect(
      failed.read(
        { id: "parent" } as unknown as Agent,
        target,
        undefined,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/no answer/);
  });
});

describe("session_reader_overview", () => {
  it("projects current user, assistant, and compaction messages and skips injected content", async () => {
    const definitions = tools({
      readTitleSnapshot: async () => ({ title: { title: "Windows disk" } }),
      readSurface: async () =>
        surface([
          userMessage("where did it install?"),
          userMessage("injected context", "agent", 2),
          userMessage("older summary", "compact-checkpoint", 3),
          assistantMessage("on C:, but D: has room.", 4),
          {
            type: "tool/result",
            seq: 3,
            data: {
              message: { content: [{ type: "text", text: "tool output" }] },
            },
          },
          {
            type: "system/message",
            seq: 4,
            data: { message: { content: [{ type: "text", text: "system" }] } },
          },
        ]),
    });
    const text = String(await runTool(definitions, "session_reader_overview"));
    expect(text).toContain("Session target-session — Windows disk");
    expect(text).toContain("CWD: /repo");
    expect(text).toContain("Captured through seq: 12");
    expect(text).toContain("Compacted: yes");
    expect(text).toContain("[user seq 1] where did it install?");
    expect(text).toContain("[compaction-summary seq 3] older summary");
    expect(text).toContain("[assistant seq 4] on C:, but D: has room.");
    expect(text).not.toContain("injected context");
    expect(text).not.toContain("hidden reasoning");
    expect(text).not.toContain("tool output");
    expect(text).not.toContain("system");
  });

  it("drops oldest non-checkpoint messages before shortening and keeps the newest", async () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      userMessage(`message-${index} ${"x".repeat(2_000)}`),
    );
    const definitions = tools({
      readSurface: async () => surface(many),
    });
    const text = String(await runTool(definitions, "session_reader_overview"));
    expect(text.length).toBeLessThanOrEqual(20_500);
    expect(text).toContain("message-29");
    expect(text).toContain("omitted");
    expect(text).not.toContain("message-0 ");
  });
});

describe("session_reader_search", () => {
  it("searches one session and reports capped or incomplete coverage", async () => {
    const calls: unknown[] = [];
    const search: ReaderSessionSearch = {
      capabilities: () => ({
        enabled: true,
        indexedFields: ["prompt", "response"],
        maxLimit: 100,
      }),
      searchSession: async (query) => {
        calls.push(query);
        return {
          sessionId: target,
          items: [
            {
              seq: 7,
              field: "response",
              time: 1_700_000_000_000,
              snippet: "installed to D: because C: was full",
            },
          ],
          hasMore: true,
          complete: false,
        };
      },
    };
    const text = String(
      await runTool(tools({}, search), "session_reader_search", {
        query: "  drive   space ",
      }),
    );
    expect(text).toContain("seq 7");
    expect(text).toContain("response");
    expect(text).toContain("installed to D:");
    expect(text).toContain("Result cap reached");
    expect(text).toContain("coverage is incomplete");
    expect(calls).toEqual([
      { sessionId: target, query: "drive space", limit: 20 },
    ]);
  });

  it("falls back to literal event filtering when search is unavailable", async () => {
    const calls: unknown[] = [];
    const definitions = tools({
      filterEvents: async (_sessionId, filters) => {
        calls.push(filters);
        return [
          {
            seq: 11,
            type: "assistant/message",
            time: 1_700_000_000_000,
            text: "the literal phrase matched here",
          },
        ];
      },
    });
    const text = String(
      await runTool(definitions, "session_reader_search", {
        query: "literal phrase",
      }),
    );
    expect(text).toContain("literal search");
    expect(text).toContain("seq 11");
    expect(text).toContain("the literal phrase matched here");
    expect(calls).toEqual([[{ kind: "text", text: "literal phrase" }]]);
  });

  it("rejects an empty query", async () => {
    await expect(
      runTool(tools(), "session_reader_search", { query: "   " }),
    ).rejects.toThrow(/non-whitespace/);
  });
});

describe("session_reader_read_event", () => {
  it("reads one event with bounded neighboring summaries", async () => {
    const calls: unknown[] = [];
    const definitions = tools({
      readEvent: async (request) => {
        calls.push(request);
        return {
          target: {
            seq: 5,
            type: "assistant/message",
            time: 1_700_000_000_000,
            data: {
              message: {
                content: [
                  { type: "text", text: "let's use D:" },
                  { type: "reasoning", text: "reasoning is skipped" },
                ],
              },
            },
          },
          events: [
            {
              seq: 4,
              type: "user/message",
              time: 1_699_999_999_000,
              data: {
                source: { kind: "user" },
                content: [{ type: "text", text: "which drive?" }],
              },
            },
            {
              seq: 5,
              type: "assistant/message",
              time: 1_700_000_000_000,
              data: {
                message: { content: [{ type: "text", text: "let's use D:" }] },
              },
            },
          ],
        };
      },
    });
    const text = String(
      await runTool(definitions, "session_reader_read_event", {
        seq: 5,
        before: 9,
        after: 0,
      }),
    );
    expect(text).toContain("Session target-session event seq 5");
    expect(text).toContain("Target event:");
    expect(text).toContain("let's use D:");
    expect(text).toContain("Neighboring events:");
    expect(text).toContain("seq 4");
    expect(text).toContain("which drive?");
    expect(text).not.toContain("reasoning is skipped");
    expect(calls).toEqual([{ sessionId: target, seq: 5, before: 5, after: 0 }]);
  });

  it("rejects an invalid seq", async () => {
    await expect(
      runTool(tools(), "session_reader_read_event", { seq: -1 }),
    ).rejects.toThrow(/non-negative/);
  });
});
