import { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { SessionSummary } from "@deepseek-ai/dsh-api-session-controller";
import type { WorkspaceId } from "@deepseek-ai/dsh-api-workspace-controller";
import type { SessionId } from "@deepseek-ai/dsh-session";
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ARCHIVE_SESSION_ACTIVE_HINT,
  ARCHIVE_SESSION_SELF_HINT,
  ARCHIVE_SESSION_SELF_REQUESTED_HINT,
  Config,
  DEFAULT_EXCLUDED_PRESETS,
  SESSION_TOOLS_GUIDANCE,
  SESSION_TOOLS_GUIDANCE_SECTION,
  SESSION_TOOLS_PROTOCOL_GUIDANCE,
  SESSION_TOOLS_PROTOCOL_SECTION,
  WAIT_SESSION_TIMEOUT_HINT,
  apply,
  createSessionTools,
  type SessionToolDeps,
} from "../../src/sessions/session-tools.js";
import { deferred, flush, toolsAgent } from "../support/fakes.js";

const caller = {
  id: "caller",
  session: { header: { origin: undefined } },
  model: { current: () => undefined },
  whenIdle: async () => {},
} as unknown as Agent;

function parentAgent(
  options: {
    cwd?: string;
    preset?: string;
    model?: {
      provider: string;
      model: string;
      reasoningEffort?: string;
    };
  } = {},
): Agent {
  return {
    id: "caller",
    session: {
      header: {
        origin: undefined,
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(options.preset === undefined
          ? {}
          : { agentPreset: options.preset }),
      },
    },
    model: { current: () => options.model },
  } as unknown as Agent;
}

function fakeExec(
  agent: Agent | undefined = caller,
  signal: AbortSignal = new AbortController().signal,
): ToolRunContext {
  return { agent, signal } as unknown as ToolRunContext;
}

function definitions(deps: SessionToolDeps): Map<string, ToolDefinition> {
  return new Map(createSessionTools(deps).map((tool) => [tool.name, tool]));
}

async function run(
  deps: SessionToolDeps,
  name: string,
  args: unknown,
  exec: ToolRunContext = fakeExec(),
): Promise<unknown> {
  const tool = definitions(deps).get(name);
  if (tool === undefined) {
    throw new Error(`missing tool ${name}`);
  }
  return tool.execute(args, exec);
}

function expectRefused(name: string, args: Record<string, unknown>) {
  return expect(run(makeDeps(), name, args)).rejects;
}

const repoWorkspace = {
  id: "ws-repo" as WorkspaceId,
  defaultEnvironmentId: "env-repo",
  title: "repo",
  sessionIds: ["caller" as SessionId],
};

const scratchWorkspace = {
  id: "ws-scratch" as WorkspaceId,
  defaultEnvironmentId: "env-scratch",
  title: "Scratch",
  sessionIds: [],
};

const workspaceEnvironments = {
  mainDirectory: (id: string): string => {
    if (id === repoWorkspace.defaultEnvironmentId) {
      return "/repo";
    }
    if (id === scratchWorkspace.defaultEnvironmentId) {
      return "/scratch";
    }
    throw new Error(`unknown environment ${id}`);
  },
};

const sandboxProfiles = [
  { name: "docker", backend: "docker" },
  { name: "k8s", backend: "kas" },
];

const modelCatalog = {
  default: { provider: "deepseek", model: "deepseek-chat" },
  routableProviders: ["deepseek"],
  groups: [
    {
      id: "deepseek",
      name: "DeepSeek",
      models: [
        { id: "deepseek-chat", name: "DeepSeek Chat" },
        {
          id: "deepseek-reasoner",
          name: "DeepSeek Reasoner",
          reasoning: { efforts: [{ id: "high", name: "High" }] },
        },
      ],
    },
  ],
  failures: [],
};

function makeDeps(
  overrides: {
    list?: () => Promise<{ items: SessionSummary[] }>;
    create?: () => Promise<{ sessionId: string; agentPreset?: string }>;
    prompt?: () => Promise<{ accepted: true }>;
    readSession?: SessionToolDeps["readSession"];
    archiveSession?: (
      sessionId: string,
      options?: { stopActivity?: boolean },
    ) => Promise<void>;
    warn?: (message: string) => void;
    sessionActivity?: SessionToolDeps["sessionActivity"];
  } = {},
): SessionToolDeps {
  return {
    models: { catalog: async () => modelCatalog },
    sessions: {
      list: overrides.list ?? (async () => ({ items: [] as SessionSummary[] })),
      create:
        overrides.create ??
        (async () => ({ sessionId: "child", agentPreset: "standard" })),
      rename: async ({ title }: { title: string }) => ({ title, seq: 1 }),
      prompt: overrides.prompt ?? (async () => ({ accepted: true as const })),
      cancel: () => ({ accepted: true as const }),
      follow: async function* () {
        yield emptySnapshot();
      },
      selectModel: async (request: {
        provider: string;
        model: string;
        reasoningEffort?: string;
      }) => ({
        selected: {
          provider: request.provider,
          model: request.model,
          ...(request.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: request.reasoningEffort }),
        },
      }),
    } as unknown as SessionToolDeps["sessions"],
    sandbox: {
      getSessionProfile: async (_sessionId: string) => ({
        profiles: sandboxProfiles,
        selected: "docker",
        locked: false,
      }),
      listSandboxProfiles: async () => ({
        profiles: sandboxProfiles,
        selected: "docker",
        locked: false,
      }),
      setSessionProfile: async (_sessionId: string, profile: string) => ({
        profiles: sandboxProfiles,
        selected: profile,
        locked: false,
      }),
    },
    workspaces: {
      list: () => [repoWorkspace, scratchWorkspace],
      environments: workspaceEnvironments,
      archiveSession: overrides.archiveSession ?? (async () => {}),
    },
    readSession:
      overrides.readSession ??
      (async (request) => ({
        session_id: String(request.sessionId),
        answer: "reader answer",
        stop_reason: "completed",
      })),
    scratchWorkspace: "/scratch",
    agents: {
      get: () => undefined,
    },
    warn: overrides.warn ?? (() => {}),
    sessionActivity:
      overrides.sessionActivity ?? (async () => [{ kind: "turn" }]),
  };
}

function emptySnapshot(): unknown {
  return {
    type: "snapshot",
    header: {
      version: 1,
      id: "child",
      createdAt: 0,
      cwd: "/repo",
      isSeeded: false,
    },
    cursor: 0,
    records: [],
    hasMore: false,
    projections: { asOfSeq: 0, values: {} },
  };
}

function assistantSnapshot(text: string): unknown {
  return {
    ...(emptySnapshot() as Record<string, unknown>),
    cursor: 1,
    records: [
      {
        type: "event",
        event: {
          type: "assistant/message",
          seq: 1,
          time: 0,
          data: { message: { content: [{ type: "text", text }] } },
        },
      },
    ],
    projections: { asOfSeq: 1, values: {} },
  };
}

function row(value: Record<string, unknown>): SessionSummary {
  return {
    agentAvailable: false,
    updatedAt: 0,
    running: false,
    blank: false,
    ...value,
  } as unknown as SessionSummary;
}

function oneRow(overrides: Record<string, unknown> = {}): SessionSummary {
  return row({
    sessionId: "child",
    updatedAt: 2,
    running: false,
    blank: false,
    ...overrides,
  });
}

function listingOf(...items: SessionSummary[]) {
  return async () => ({ items });
}

function captureCreate(
  deps: SessionToolDeps,
  result: { sessionId: string; agentPreset?: string } = { sessionId: "child" },
): unknown[] {
  const calls: unknown[] = [];
  deps.sessions.create = (async (request: unknown) => {
    calls.push(request);
    return result;
  }) as never;
  return calls;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Config", () => {
  it("defaults the excluded preset list to minimal and chat", () => {
    expect(Config(undefined)).toEqual({
      excludedPresets: [...DEFAULT_EXCLUDED_PRESETS],
    });
    expect(Config({})).toEqual({
      excludedPresets: [...DEFAULT_EXCLUDED_PRESETS],
    });
    expect(Config({ excludedPresets: ["standard"] })).toEqual({
      excludedPresets: ["standard"],
    });
  });
});

describe("list_workspaces", () => {
  it("projects ids, paths, counts, and the scratch marker", async () => {
    const deps = makeDeps();
    expect(await run(deps, "list_workspaces", {})).toEqual([
      {
        workspace_id: "ws-repo",
        title: "repo",
        path: "/repo",
        session_count: 1,
        scratch: false,
      },
      {
        workspace_id: "ws-scratch",
        title: "Scratch",
        path: "/scratch",
        session_count: 0,
        scratch: true,
      },
    ]);
  });
});

describe("tool host declarations", () => {
  it("marks every session tool as independent of the execution machine", () => {
    for (const tool of createSessionTools(makeDeps())) {
      expect(tool.host, tool.name).toBe("independent");
    }
  });
});

describe("capability guidance", () => {
  it("registers one model-facing section contrasting sessions with subagents", () => {
    const tool = definitions(makeDeps()).get("create_session");
    expect(tool?.guidance).toEqual({
      section: SESSION_TOOLS_GUIDANCE_SECTION,
      order: "TOOL_SUBAGENT",
      text: SESSION_TOOLS_GUIDANCE,
    });
    expect(SESSION_TOOLS_GUIDANCE).toContain("create_session");
    expect(SESSION_TOOLS_GUIDANCE).toContain("message_session");
    expect(SESSION_TOOLS_GUIDANCE).toContain("send_message");
    expect(SESSION_TOOLS_GUIDANCE).toContain("subagent");
    expect(SESSION_TOOLS_GUIDANCE).toContain("inherits");
  });
});

describe("list_models", () => {
  it("returns the deployment catalog", async () => {
    expect(await run(makeDeps(), "list_models", {})).toEqual(modelCatalog);
  });
});

describe("list_sandbox_profiles", () => {
  it("returns the profile names and deployment default", async () => {
    expect(await run(makeDeps(), "list_sandbox_profiles", {})).toEqual({
      profiles: sandboxProfiles,
      selected: "docker",
      locked: false,
    });
  });
});

describe("create_session", () => {
  it("creates in a workspace and sends the first message with caller attribution", async () => {
    const deps = makeDeps();
    const calls = captureCreate(deps, {
      sessionId: "child",
      agentPreset: "standard",
    });
    const prompts: unknown[] = [];
    deps.sessions.prompt = (async (request: unknown) => {
      prompts.push(request);
      return { accepted: true };
    }) as never;
    deps.sessions.rename = async ({ title }: { title: string }) => {
      return { title, seq: 1 };
    };

    const result = (await run(deps, "create_session", {
      workspace_id: "ws-repo",
      title: "Worker",
      prompt: "fix the bug",
    })) as Record<string, unknown>;

    expect(calls).toEqual([{ workspaceId: "ws-repo" }]);
    expect(result).toMatchObject({
      session_id: "child",
      workspace_id: "ws-repo",
      title: "Worker",
    });
    expect(prompts).toEqual([
      expect.objectContaining({
        sessionId: "child",
        mode: "queue",
        content: [
          {
            type: "text",
            text: "[from session caller]\n\nfix the bug\n\nWhen you finish this task, report your final result or failure to session caller with message_session.",
          },
        ],
      }),
    ]);
  });

  it("keeps the session when the first prompt fails", async () => {
    const deps = makeDeps({
      prompt: async () => {
        throw new Error("model unavailable");
      },
    });
    const result = (await run(deps, "create_session", {
      workspace_id: "ws-repo",
      prompt: "fix the bug",
    })) as Record<string, unknown>;
    expect(result.session_id).toBe("child");
    expect(result.prompt_error).toBe("model unavailable");
  });

  it("omits the report instruction when the child preset has no session tools", async () => {
    const deps = makeDeps();
    const calls = captureCreate(deps, {
      sessionId: "child",
      agentPreset: "minimal",
    });
    const prompts: unknown[] = [];
    deps.sessions.prompt = (async (request: unknown) => {
      prompts.push(request);
      return { accepted: true };
    }) as never;
    const tools = new Map(
      createSessionTools(deps, ["minimal"]).map((tool) => [tool.name, tool]),
    );

    await tools.get("create_session")?.execute(
      {
        agent_preset: "minimal",
        prompt: "fix the bug",
      },
      fakeExec(),
    );

    expect(calls).toEqual([{ workspaceId: "ws-repo", agentPreset: "minimal" }]);
    expect(prompts).toEqual([
      expect.objectContaining({
        sessionId: "child",
        content: [
          { type: "text", text: "[from session caller]\n\nfix the bug" },
        ],
      }),
    ]);
  });

  it("inherits the calling session's workspace", async () => {
    const deps = makeDeps();
    const calls = captureCreate(deps);
    await run(deps, "create_session", {});
    expect(calls).toEqual([{ workspaceId: "ws-repo" }]);
  });

  it("inherits the calling cwd when ungrouped, then falls back to Scratch", async () => {
    const deps = makeDeps();
    deps.workspaces.list = () => [scratchWorkspace];
    const calls = captureCreate(deps);
    await run(
      deps,
      "create_session",
      {},
      fakeExec(parentAgent({ cwd: "/tmp/work" })),
    );
    await run(deps, "create_session", {}, fakeExec(parentAgent()));
    expect(calls).toEqual([
      { cwd: "/tmp/work" },
      { workspaceId: "ws-scratch" },
    ]);
  });

  it("inherits the calling session's preset, sandbox profile, and model", async () => {
    const deps = makeDeps();
    deps.agentPresets = { composedPreset: () => "standard" };
    const order: string[] = [];
    const calls = captureCreate(deps, {
      sessionId: "child",
      agentPreset: "standard",
    });
    const selectInheritedModel = vi.fn(
      (selection: {
        provider: string;
        model: string;
        reasoningEffort?: string;
      }) => {
        order.push(
          `model:${selection.provider}/${selection.model}/${selection.reasoningEffort ?? ""}`,
        );
      },
    );
    const getAgent = vi.fn(
      () =>
        ({
          model: {
            select: selectInheritedModel,
            current: () => undefined,
          },
        }) as unknown as Agent,
    );
    deps.agents.get = getAgent;
    const selectModel = vi.fn();
    deps.sessions.selectModel = selectModel as never;
    deps.sandbox.getSessionProfile = async () => ({
      profiles: sandboxProfiles,
      selected: "k8s",
      locked: true,
    });
    deps.sandbox.setSessionProfile = async (
      _sessionId: string,
      profile: string,
    ) => {
      order.push(`profile:${profile}`);
      return { profiles: sandboxProfiles, selected: profile, locked: false };
    };
    deps.sessions.prompt = async () => {
      order.push("prompt");
      return { accepted: true as const };
    };

    const result = (await run(
      deps,
      "create_session",
      { prompt: "go" },
      fakeExec(
        parentAgent({
          model: {
            provider: "deepseek",
            model: "deepseek-reasoner",
            reasoningEffort: "high",
          },
        }),
      ),
    )) as Record<string, unknown>;

    expect(calls).toEqual([
      { workspaceId: "ws-repo", agentPreset: "standard" },
    ]);
    expect(order).toEqual([
      "profile:k8s",
      "model:deepseek/deepseek-reasoner/high",
      "prompt",
    ]);
    expect(selectModel).not.toHaveBeenCalled();
    expect(getAgent).toHaveBeenCalledWith("child");
    expect(selectInheritedModel).toHaveBeenCalledWith({
      provider: "deepseek",
      model: "deepseek-reasoner",
      reasoningEffort: "high",
    });
    expect(result).toMatchObject({
      session_id: "child",
      agent_preset: "standard",
      sandbox_profile: "k8s",
      model: {
        provider: "deepseek",
        model: "deepseek-reasoner",
        reasoning_effort: "high",
      },
    });
  });

  it("inherits the header preset when no preset service is available", async () => {
    const deps = makeDeps();
    const calls = captureCreate(deps, {
      sessionId: "child",
      agentPreset: "custom",
    });
    await run(
      deps,
      "create_session",
      {},
      fakeExec(parentAgent({ preset: "custom" })),
    );
    expect(calls).toEqual([{ workspaceId: "ws-repo", agentPreset: "custom" }]);
  });

  it("resolves a workspace by title and passes cwd through", async () => {
    const deps = makeDeps();
    const calls = captureCreate(deps);
    await run(deps, "create_session", { workspace: "repo" });
    await run(deps, "create_session", { cwd: "/tmp/elsewhere" });
    expect(calls).toEqual([
      { workspaceId: "ws-repo" },
      { cwd: "/tmp/elsewhere" },
    ]);
  });

  it("applies sandbox profile and model before the first prompt", async () => {
    const order: string[] = [];
    const deps = makeDeps();
    const calls = captureCreate(deps);
    deps.sandbox.setSessionProfile = async (
      _sessionId: string,
      profile: string,
    ) => {
      order.push(`profile:${profile}`);
      return { profiles: sandboxProfiles, selected: profile, locked: false };
    };
    deps.sessions.selectModel = async (request: {
      sessionId: string;
      provider: string;
      model: string;
      reasoningEffort?: string;
    }) => {
      order.push(
        `model:${request.provider}/${request.model}/${request.reasoningEffort ?? ""}`,
      );
      return {
        selected: {
          provider: request.provider,
          model: request.model,
          ...(request.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: request.reasoningEffort }),
        },
      };
    };
    deps.sessions.prompt = async () => {
      order.push("prompt");
      return { accepted: true as const };
    };

    const result = (await run(deps, "create_session", {
      workspace_id: "ws-repo",
      sandbox_profile: "k8s",
      model: {
        provider: "deepseek",
        model: "deepseek-chat",
        reasoning_effort: "high",
      },
      prompt: "go",
    })) as Record<string, unknown>;

    expect(calls).toEqual([{ workspaceId: "ws-repo" }]);
    expect(order).toEqual([
      "profile:k8s",
      "model:deepseek/deepseek-chat/high",
      "prompt",
    ]);
    expect(result).toMatchObject({
      session_id: "child",
      sandbox_profile: "k8s",
      model: {
        provider: "deepseek",
        model: "deepseek-chat",
        reasoning_effort: "high",
      },
    });
  });

  it("pins the inherited profile even when it matches the deployment default", async () => {
    const deps = makeDeps();
    const setProfile = vi.fn(async (_sessionId: string, profile: string) => ({
      profiles: sandboxProfiles,
      selected: profile,
      locked: false,
    }));
    const selectModel = vi.fn();
    deps.sandbox.setSessionProfile = setProfile;
    deps.sessions.selectModel = selectModel as never;
    const result = (await run(deps, "create_session", {
      workspace_id: "ws-repo",
    })) as Record<string, unknown>;
    expect(setProfile).toHaveBeenCalledWith("child", "docker");
    expect(result.sandbox_profile).toBe("docker");
    expect(selectModel).not.toHaveBeenCalled();
  });

  it("rejects an unknown sandbox profile before creating", async () => {
    const deps = makeDeps();
    const create = vi.fn();
    deps.sessions.create = create as never;
    await expect(
      run(deps, "create_session", { sandbox_profile: "missing" }),
    ).rejects.toThrow(/unknown sandbox profile/);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects an unavailable model before creating", async () => {
    const deps = makeDeps();
    const create = vi.fn();
    deps.sessions.create = create as never;
    await expect(
      run(deps, "create_session", {
        model: { provider: "deepseek", model: "missing" },
      }),
    ).rejects.toThrow(/not available/);
    expect(create).not.toHaveBeenCalled();
  });

  it("skips the first prompt when applying the profile fails", async () => {
    const deps = makeDeps();
    deps.sandbox.setSessionProfile = async () => {
      throw new Error("profile gone");
    };
    const prompt = vi.fn();
    deps.sessions.prompt = prompt as never;
    const result = (await run(deps, "create_session", {
      sandbox_profile: "docker",
      prompt: "go",
    })) as Record<string, unknown>;
    expect(result.sandbox_profile_error).toBe("profile gone");
    expect(prompt).not.toHaveBeenCalled();
  });

  it("rejects mixing workspace and cwd", async () => {
    await expectRefused("create_session", {
      workspace_id: "ws-repo",
      cwd: "/repo",
    }).toThrow(/not both/);
  });
});

describe("message_session", () => {
  it("defaults to steer and prefixes the caller id", async () => {
    const prompts: unknown[] = [];
    const deps = makeDeps();
    deps.sessions.prompt = (async (request: unknown) => {
      prompts.push(request);
      return { accepted: true };
    }) as never;

    expect(
      await run(deps, "message_session", {
        session_id: "child",
        text: "status?",
      }),
    ).toEqual({ accepted: true, session_id: "child" });
    expect(prompts).toEqual([
      expect.objectContaining({
        sessionId: "child",
        mode: "steer",
        content: [{ type: "text", text: "[from session caller]\n\nstatus?" }],
      }),
    ]);
  });

  it("forwards an explicit queue mode", async () => {
    const prompts: unknown[] = [];
    const deps = makeDeps();
    deps.sessions.prompt = (async (request: unknown) => {
      prompts.push(request);
      return { accepted: true };
    }) as never;

    await run(deps, "message_session", {
      session_id: "child",
      text: "status?",
      mode: "queue",
    });
    expect(prompts).toEqual([expect.objectContaining({ mode: "queue" })]);
  });

  it("refuses to message itself", async () => {
    await expectRefused("message_session", {
      session_id: "caller",
      text: "hello",
    }).toThrow(/itself/);
  });

  it("refuses empty text", async () => {
    await expectRefused("message_session", {
      session_id: "child",
      text: "   ",
    }).toThrow(/must not be empty/);
  });
});

describe("wait_session", () => {
  it("registers the result-reporting guidance with its schema", () => {
    const tool = definitions(makeDeps()).get("wait_session");
    expect(tool?.guidance).toEqual({
      section: SESSION_TOOLS_PROTOCOL_SECTION,
      order: "TOOL_SUBAGENT",
      text: SESSION_TOOLS_PROTOCOL_GUIDANCE,
    });
    expect(SESSION_TOOLS_PROTOCOL_GUIDANCE).toContain("message_session");
    expect(SESSION_TOOLS_PROTOCOL_GUIDANCE).toContain("wait_session");
    expect(tool?.description).not.toContain("call wait_session again");
    expect(tool?.description).toContain("do not loop on wait_session");
  });

  it("waits for a running session to become idle", async () => {
    vi.useFakeTimers();
    let running = true;
    const deps = makeDeps();
    deps.sessions.list = async () => ({ items: [oneRow({ running })] });

    const pending = run(deps, "wait_session", { session_id: "child" });
    await vi.advanceTimersByTimeAsync(10);
    running = false;
    await vi.advanceTimersByTimeAsync(600);
    expect(await pending).toMatchObject({
      session_id: "child",
      running: false,
      timed_out: false,
    });
  });

  it("returns after a short grace for an already idle session", async () => {
    vi.useFakeTimers();
    const deps = makeDeps({ list: listingOf(oneRow()) });
    const pending = run(deps, "wait_session", {
      session_id: "child",
      timeout_seconds: 5,
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(await pending).toMatchObject({
      running: false,
      timed_out: false,
    });
  });

  it("returns the last assistant message when the session is idle", async () => {
    vi.useFakeTimers();
    const deps = makeDeps({ list: listingOf(oneRow()) });
    deps.sessions.follow = async function* () {
      yield assistantSnapshot("child result");
    } as never;
    const pending = run(deps, "wait_session", {
      session_id: "child",
    });
    await vi.advanceTimersByTimeAsync(600);
    const result = (await pending) as Record<string, unknown>;
    expect(result).toMatchObject({ session_id: "child", running: false });
    expect(result.last_message).toEqual(
      expect.stringContaining("child result"),
    );
  });

  it("returns timed_out when the session stays running", async () => {
    vi.useFakeTimers();
    const deps = makeDeps({ list: listingOf(oneRow({ running: true })) });
    const pending = run(deps, "wait_session", {
      session_id: "child",
      timeout_seconds: 1,
    });
    await vi.advanceTimersByTimeAsync(1_100);
    expect(await pending).toMatchObject({
      session_id: "child",
      running: true,
      timed_out: true,
      hint: WAIT_SESSION_TIMEOUT_HINT,
    });
  });

  it("refuses to wait on a subagent", async () => {
    const deps = makeDeps({
      list: listingOf(
        oneRow({
          sessionId: "sub",
          running: true,
          origin: "subagent",
        }),
      ),
    });
    await expect(
      run(deps, "wait_session", { session_id: "sub" }),
    ).rejects.toThrow(/subagent/);
  });

  it("refuses to wait for itself", async () => {
    await expectRefused("wait_session", { session_id: "caller" }).toThrow(
      /itself/,
    );
  });
});

describe("interrupt_session", () => {
  it("cancels another session", async () => {
    const calls: unknown[] = [];
    const deps = makeDeps();
    deps.sessions.cancel = ((request: unknown) => {
      calls.push(request);
      return { accepted: true };
    }) as never;
    expect(
      await run(deps, "interrupt_session", { session_id: "child" }),
    ).toEqual({
      accepted: true,
      session_id: "child",
    });
    expect(calls).toEqual([{ sessionId: "child" }]);
  });

  it("refuses to interrupt itself", async () => {
    await expectRefused("interrupt_session", { session_id: "caller" }).toThrow(
      /itself/,
    );
  });
});

describe("read_session", () => {
  it("reads a target session with the question derived by the caller", async () => {
    const calls: unknown[] = [];
    const deps = makeDeps({
      list: listingOf(oneRow({ sessionId: "target" })),
      readSession: async (request) => {
        calls.push(request);
        return {
          session_id: String(request.sessionId),
          answer: "The target session decided to use D:.",
          stop_reason: "completed",
        };
      },
    });
    const signal = new AbortController().signal;
    const result = await run(
      deps,
      "read_session",
      { session_id: "target", question: "what drive did it choose?" },
      fakeExec(caller, signal),
    );
    expect(result).toEqual({
      session_id: "target",
      answer: "The target session decided to use D:.",
      stop_reason: "completed",
    });
    expect(calls).toEqual([
      expect.objectContaining({
        agent: caller,
        sessionId: "target",
        question: "what drive did it choose?",
        signal,
      }),
    ]);
  });

  it("omits the question for a general orientation read", async () => {
    const calls: unknown[] = [];
    const deps = makeDeps({
      list: listingOf(oneRow({ sessionId: "target" })),
      readSession: async (request) => {
        calls.push(request);
        return {
          session_id: String(request.sessionId),
          answer: "Orientation",
          stop_reason: "completed",
        };
      },
    });
    await run(deps, "read_session", { session_id: "target" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toHaveProperty("question");
  });

  it("rejects an unknown target before starting a reader", async () => {
    const readSession = vi.fn();
    const deps = makeDeps({
      list: listingOf(),
      readSession: readSession as SessionToolDeps["readSession"],
    });
    await expect(
      run(deps, "read_session", { session_id: "missing" }),
    ).rejects.toThrow(/not found/);
    expect(readSession).not.toHaveBeenCalled();
  });

  it("rejects a subagent target before starting a reader", async () => {
    const readSession = vi.fn();
    const deps = makeDeps({
      list: listingOf(oneRow({ sessionId: "sub", origin: "subagent" })),
      readSession: readSession as SessionToolDeps["readSession"],
    });
    await expect(
      run(deps, "read_session", { session_id: "sub" }),
    ).rejects.toThrow(/subagent/);
    expect(readSession).not.toHaveBeenCalled();
  });

  it("refuses to read itself", async () => {
    await expectRefused("read_session", { session_id: "caller" }).toThrow(
      /itself/,
    );
  });
});

describe("archive_session", () => {
  it("archives another session", async () => {
    const calls: unknown[][] = [];
    const deps = makeDeps({
      list: listingOf(oneRow({ sessionId: "target" })),
    });
    deps.workspaces.archiveSession = async (...args) => {
      calls.push(args);
    };
    expect(
      await run(deps, "archive_session", { session_id: "target" }),
    ).toEqual({ archived: true, session_id: "target" });
    expect(calls).toEqual([["target"]]);
  });

  it("stops running work when stop_activity is true", async () => {
    const calls: unknown[][] = [];
    const deps = makeDeps({
      list: listingOf(oneRow({ sessionId: "target", running: true })),
    });
    deps.workspaces.archiveSession = async (...args) => {
      calls.push(args);
    };
    expect(
      await run(deps, "archive_session", {
        session_id: "target",
        stop_activity: true,
      }),
    ).toEqual({ archived: true, session_id: "target" });
    expect(calls).toEqual([["target", { stopActivity: true }]]);
  });

  it("returns the running work when the target is active", async () => {
    const deps = makeDeps({
      list: listingOf(oneRow({ sessionId: "target", running: true })),
    });
    deps.workspaces.archiveSession = async () => {
      throw Object.assign(new Error("cannot archive session: active"), {
        activity: [
          { kind: "turn" },
          { kind: "job", items: [{ id: "job-1", label: "tests" }] },
        ],
      });
    };
    expect(
      await run(deps, "archive_session", { session_id: "target" }),
    ).toEqual({
      archived: false,
      session_id: "target",
      active: [
        { kind: "turn" },
        { kind: "job", items: [{ id: "job-1", label: "tests" }] },
      ],
      hint: ARCHIVE_SESSION_ACTIVE_HINT,
    });
  });

  it("rethrows other archive failures", async () => {
    const deps = makeDeps({
      list: listingOf(oneRow({ sessionId: "target" })),
    });
    deps.workspaces.archiveSession = async () => {
      throw new Error("storage unavailable");
    };
    await expect(
      run(deps, "archive_session", { session_id: "target" }),
    ).rejects.toThrow(/storage unavailable/);
  });

  it("rejects an unknown target before archiving", async () => {
    const archiveSession = vi.fn(async () => {});
    const deps = makeDeps({ list: listingOf(), archiveSession });
    await expect(
      run(deps, "archive_session", { session_id: "missing" }),
    ).rejects.toThrow(/not found/);
    expect(archiveSession).not.toHaveBeenCalled();
  });

  it("rejects a subagent target before archiving", async () => {
    const archiveSession = vi.fn(async () => {});
    const deps = makeDeps({
      list: listingOf(oneRow({ sessionId: "sub", origin: "subagent" })),
      archiveSession,
    });
    await expect(
      run(deps, "archive_session", { session_id: "sub" }),
    ).rejects.toThrow(/subagent/);
    expect(archiveSession).not.toHaveBeenCalled();
  });

  it("defers self-archive until the calling session is idle", async () => {
    const idle = deferred();
    const calls: unknown[][] = [];
    const deps = makeDeps();
    deps.workspaces.archiveSession = async (...args) => {
      calls.push(args);
    };
    const agent = {
      ...(caller as unknown as Record<string, unknown>),
      whenIdle: () => idle.promise,
    } as unknown as Agent;
    expect(
      await run(
        deps,
        "archive_session",
        { stop_activity: true },
        fakeExec(agent),
      ),
    ).toEqual({
      archive_requested: true,
      session_id: "caller",
      hint: ARCHIVE_SESSION_SELF_REQUESTED_HINT,
    });
    await flush();
    expect(calls).toEqual([]);
    idle.resolve();
    await vi.waitFor(() => {
      expect(calls).toEqual([["caller", { stopActivity: true }]]);
    });
  });

  it("defers self-archive when given its own session id", async () => {
    const calls: unknown[][] = [];
    const deps = makeDeps();
    deps.workspaces.archiveSession = async (...args) => {
      calls.push(args);
    };
    expect(
      await run(deps, "archive_session", {
        session_id: "caller",
        stop_activity: true,
      }),
    ).toEqual({
      archive_requested: true,
      session_id: "caller",
      hint: ARCHIVE_SESSION_SELF_REQUESTED_HINT,
    });
    await vi.waitFor(() => {
      expect(calls).toEqual([["caller", { stopActivity: true }]]);
    });
  });

  it("schedules one self-archive when called twice", async () => {
    const idle = deferred();
    const archiveSession = vi.fn(async () => {});
    const deps = makeDeps({ archiveSession });
    const agent = {
      ...(caller as unknown as Record<string, unknown>),
      whenIdle: () => idle.promise,
    } as unknown as Agent;
    const tool = definitions(deps).get("archive_session");
    if (tool === undefined) {
      throw new Error("missing tool archive_session");
    }
    const runSelf = () =>
      tool.execute(
        { session_id: "caller", stop_activity: true },
        fakeExec(agent),
      );
    await runSelf();
    await runSelf();
    idle.resolve();
    await vi.waitFor(() => {
      expect(archiveSession).toHaveBeenCalledTimes(1);
    });
  });

  it("logs a deferred self-archive failure", async () => {
    const warnings: string[] = [];
    const deps = makeDeps({
      warn: (message) => warnings.push(message),
      archiveSession: async () => {
        throw new Error("storage unavailable");
      },
    });
    await run(deps, "archive_session", {
      session_id: "caller",
      stop_activity: true,
    });
    await vi.waitFor(() => {
      expect(warnings).toEqual([
        "could not archive session caller after its turn: storage unavailable",
      ]);
    });
  });

  it("reports the calling turn when self-archive omits stop_activity", async () => {
    const archiveSession = vi.fn(async () => {});
    const deps = makeDeps({ archiveSession });
    expect(await run(deps, "archive_session", {})).toEqual({
      archived: false,
      session_id: "caller",
      active: [{ kind: "turn" }],
      hint: ARCHIVE_SESSION_SELF_HINT,
    });
    await flush();
    expect(archiveSession).not.toHaveBeenCalled();
  });

  it("reports all active work when self-archive omits stop_activity", async () => {
    const archiveSession = vi.fn(async () => {});
    const deps = makeDeps({
      archiveSession,
      sessionActivity: async () => [
        { kind: "turn" },
        { kind: "job", items: [{ id: "job-1", label: "tests" }] },
      ],
    });
    expect(await run(deps, "archive_session", {})).toEqual({
      archived: false,
      session_id: "caller",
      active: [
        { kind: "turn" },
        { kind: "job", items: [{ id: "job-1", label: "tests" }] },
      ],
      hint: ARCHIVE_SESSION_SELF_HINT,
    });
    expect(archiveSession).not.toHaveBeenCalled();
  });
});

interface Harness {
  ctx: Context;
  agent: Agent;
  registered: string[];
  agents: Agent[];
  selectPreset: (preset: string | undefined) => void;
}

function makeHarness(
  options: {
    preset?: string;
    origin?: "subagent";
  } = {},
): Harness {
  const ctx = new Context();
  let preset: string | undefined = options.preset ?? "standard";
  const { agent, registered } = toolsAgent({
    id: "session-1",
    header: { origin: options.origin },
  });
  const agents: Agent[] = [];
  ctx.provide("agents", { list: () => agents });
  ctx.provide("tools", {});
  ctx.provide("sessionController", {});
  ctx.provide("modelController", { catalog: async () => modelCatalog });
  ctx.provide("workspaceRegistry", {
    list: () => [repoWorkspace, scratchWorkspace],
    environments: workspaceEnvironments,
    archiveSession: async () => {},
  });
  ctx.provide("sandboxManager", { scratchWorkspace: "/scratch" });
  ctx.provide("subagents", {});
  ctx.provide("sessionQuery", {});
  ctx.provide("agentPresets", { composedPreset: () => preset });
  return {
    ctx,
    agent,
    registered,
    agents,
    selectPreset: (next) => {
      preset = next;
    },
  };
}

describe("apply", () => {
  it("registers the tools on eligible agents and follows preset changes", async () => {
    const harness = makeHarness();
    apply(harness.ctx, { excludedPresets: ["minimal"] });
    await flush();
    harness.agents.push(harness.agent);
    harness.ctx.emit("agent/created", {
      agent: harness.agent,
      source: "startup",
    });
    await flush();
    expect(harness.registered).toHaveLength(9);

    harness.selectPreset("minimal");
    harness.ctx.emit("tools/change");
    await flush();
    expect(harness.registered).toEqual([]);

    harness.selectPreset("standard");
    harness.ctx.emit("tools/change");
    await flush();
    expect(harness.registered).toHaveLength(9);
  });

  it("skips subagents", async () => {
    const harness = makeHarness({ origin: "subagent" });
    apply(harness.ctx, { excludedPresets: ["minimal"] });
    await flush();
    harness.agents.push(harness.agent);
    harness.ctx.emit("agent/created", {
      agent: harness.agent,
      source: "startup",
    });
    await flush();
    expect(harness.registered).toEqual([]);
  });

  it("covers agents that already exist and removes disposed ones", async () => {
    const harness = makeHarness();
    harness.agents.push(harness.agent);
    apply(harness.ctx, { excludedPresets: ["minimal"] });
    await flush();
    expect(harness.registered).toHaveLength(9);

    harness.ctx.emit("agent/disposed", { agent: harness.agent });
    expect(harness.registered).toEqual([]);
  });
});
