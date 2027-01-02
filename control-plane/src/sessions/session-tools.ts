/**
 * Native tools that let one session manage other top-level sessions.
 *
 * dsh already has subagents, but a subagent shares its parent's sandbox and
 * lives inside the parent's turn. These tools act on ordinary top-level
 * sessions instead: each one has its own sandbox, appears in the Web UI, and
 * survives the turn that created it. A session can list workspaces and
 * sandbox profiles, create a child session, send it a message, wait for it to
 * become idle, interrupt its active turn, read it through a reader subagent,
 * and archive it, including archiving itself. The child reports a result back
 * with `message_session`;
 * these tools deliberately never return another session's transcript, because
 * that would merge untrusted context into the caller.
 *
 * The tools are registered per agent rather than globally, so subagents and
 * preset-excluded agents (the stock `minimal` and `chat` presets by default)
 * never see them. Registering through `agent.ctx` is what makes the tool set
 * follow an agent's live preset; `tools/change` re-reads the preset after the
 * Web UI rebinds a blank session.
 *
 * The calling agent is taken from the tool execution, not from an argument:
 * `message_session` and `create_session` prepend `[from session <id>]` so the
 * target can answer, and `message_session`, `wait_session`,
 * `interrupt_session`, and `read_session` reject the calling session itself.
 * `archive_session` accepts the calling session when `session_id` is omitted or
 * names the caller. Self-archive is deferred until the calling agent is idle,
 * so the current turn finishes normally; it still requires `stop_activity:
 * true` to confirm stopping remaining work when the archive applies.
 *
 * @module @zhming0/dsh-yawn/session-tools
 */

import { randomUUID } from "node:crypto";

import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type {} from "@deepseek-ai/dsh-api-session-controller";
import type {} from "@deepseek-ai/dsh-api-settings-controller";
import type {
  SessionRequestId,
  SessionSummary,
} from "@deepseek-ai/dsh-api-session-controller";
import type { ModelCatalog } from "@deepseek-ai/dsh-api-settings-controller/types";
import type { WorkspaceId } from "@deepseek-ai/dsh-api-workspace-controller";
import type {} from "@deepseek-ai/dsh-workspace";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import type { SessionId } from "@deepseek-ai/dsh-session";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";

import { errorMessage } from "../core/errors.js";
import type { AgentPresetsLike } from "../core/types.js";
import { isRecord } from "../core/validation.js";
import type { SessionProfileView } from "../sandbox/session-profile-remote.js";
import { registerPerAgentTools } from "../tools/per-agent.js";
import {
  createSessionReader,
  READER_TOOL_TIMEOUT_MS,
  type ReaderSessionQuery,
  type ReaderSessionSearch,
  type ReaderSubagentRuntime,
  type ReadSessionResult,
} from "./session-reader.js";
import {
  defineTool,
  type ToolDefinition,
  type ToolRunContext,
} from "@deepseek-ai/dsh-tools";
import z from "@deepseek-ai/schemastery";

/**
 * Presets excluded unless the row config names another list: the stock
 * shell-only `minimal` preset and the tool-less `chat` preset.
 */
export const DEFAULT_EXCLUDED_PRESETS = ["minimal", "chat"] as const;

export interface Config {
  /**
   * Agent preset ids that must not see the session tools. The default is the
   * stock shell-only and chat presets; an empty list gives every top-level
   * session the tools.
   */
  excludedPresets: string[];
}

export const Config = z.object({
  excludedPresets: z.array(z.string()).default([...DEFAULT_EXCLUDED_PRESETS]),
}) as z<Partial<Config>, Config>;

/** System-prompt section naming the session and subagent tool families. */
export const SESSION_TOOLS_GUIDANCE_SECTION = "session-tools:capabilities";

/** Model-facing summary of how session tools differ from dsh's subagent tools. */
export const SESSION_TOOLS_GUIDANCE = [
  "Session tools manage independent top-level sessions: create_session starts one in its own sandbox with its own Web UI entry, and message_session, wait_session, and interrupt_session address it.",
  "create_session inherits the calling session's workspace, agent preset, sandbox profile, and model unless an explicit argument overrides them; call list_workspaces, list_sandbox_profiles, or list_models only before choosing an override.",
  "Use create_session for parallel or isolated work that outlives this turn, and subagent or subagent_fork for in-turn delegation inside this session's sandbox.",
  "message_session addresses top-level sessions; send_message and the other subagent tools (list_agents, wait_agent, interrupt_agent) address only this session's subagent tree.",
].join(" ");

/** The session-controller methods these tools use. */
type SessionControl = Pick<
  Context["sessionController"],
  "list" | "create" | "rename" | "prompt" | "cancel" | "follow" | "selectModel"
>;

/** The model-catalog face these tools use. */
type ModelControl = Pick<Context["modelController"], "catalog">;

/** The sandbox-manager methods these tools use. */
interface SandboxControl {
  getSessionProfile(sessionId: string): Promise<SessionProfileView>;
  listSandboxProfiles(): Promise<SessionProfileView>;
  setSessionProfile(
    sessionId: string,
    profile: string,
  ): Promise<SessionProfileView>;
}

/** The workspace registry methods these tools use. */
interface WorkspaceRegistryLike {
  list(): readonly WorkspaceLike[];
  readonly environments: {
    mainDirectory(id: string): string;
  };
  archiveSession(
    sessionId: SessionId,
    options?: { stopActivity?: boolean },
  ): Promise<void>;
}

interface WorkspaceLike {
  readonly id: WorkspaceId;
  readonly defaultEnvironmentId: string;
  readonly title: string;
  readonly sessionIds: readonly SessionId[];
}

export interface SessionToolDeps {
  sessions: SessionControl;
  models: ModelControl;
  sandbox: SandboxControl;
  workspaces: WorkspaceRegistryLike;
  readSession: (request: {
    agent: Agent;
    sessionId: SessionId;
    question?: string;
    signal: AbortSignal;
  }) => Promise<ReadSessionResult>;
  /** Host directory of the Scratch workspace, used when no workspace is named. */
  scratchWorkspace: string;
  /** Live preset service, when the composition has a preset roster. */
  agentPresets?: AgentPresetsLike;
  /** Live agent lookup for session-only inherited model selection. */
  agents: Pick<Context["agents"], "get">;
  /** Reports a background failure after a tool has already returned. */
  warn: (message: string) => void;
  /** The workspace registry's active-work inspection for one session. */
  sessionActivity: (sessionId: SessionId) => Promise<readonly unknown[]>;
}

/** A JSON object this module builds for a tool result. */
type JsonRecord = { [key: string]: JsonValue };

/** The output shape every session tool shares: pretty-printed JSON text. */
function jsonOutput() {
  return {
    schema: { type: "json" as const },
    render: (_args: unknown, value: unknown) => textValue(value),
  };
}

function textParam(description: string): {
  type: "string";
  description: string;
} {
  return { type: "string", description };
}

function requiredTextParam(description: string): {
  type: "string";
  required: true;
  description: string;
} {
  return { type: "string", required: true, description };
}

function modeParam(description: string): {
  type: "string";
  enum: ["queue", "steer"];
  description: string;
} {
  return { type: "string", enum: ["queue", "steer"], description };
}

function integerParam(description: string): {
  type: "integer";
  description: string;
} {
  return { type: "integer", description };
}

function simpleTool(
  name: string,
  description: string,
  run: () => unknown,
): ToolDefinition {
  return defineTool({
    name,
    host: "independent",
    description,
    parameters: {},
    output: jsonOutput(),
    async execute() {
      return (await run()) as JsonValue;
    },
  });
}

/** System-prompt section for reporting results between parent and child sessions. */
export const SESSION_TOOLS_PROTOCOL_SECTION = "session-tools:protocol";

/** Model-facing protocol for reporting results and waiting without polling. */
export const SESSION_TOOLS_PROTOCOL_GUIDANCE = [
  "A child session created with create_session that has these session tools reports its final result or failure with message_session: a prompt from another session begins with [from session <id>], and when that message asks you to do work, send your final result back to that session id with message_session before ending your turn.",
  "After create_session with a prompt, the creating session can continue other work or end its turn; the child's message_session report can start a new turn when the parent is idle.",
  "A child whose preset excludes these tools (for example minimal or chat) cannot call message_session; collect its result with wait_session, which returns its last assistant message when idle.",
  "Use wait_session only for a short wait when the result is needed in the same turn; if it returns timed_out=true, do not loop on it.",
].join(" ");

/** Result hint when wait_session reaches its deadline. */
export const WAIT_SESSION_TIMEOUT_HINT =
  "The wait timed out. Do not loop on wait_session; continue other work or end your turn, then collect its report or last message later.";

/** Result hint when archive_session refuses a target with running work. */
export const ARCHIVE_SESSION_ACTIVE_HINT =
  "The session has running work. Call archive_session again with stop_activity=true to stop that work and archive it.";

/** Result hint when a session requests self-archive without confirming. */
export const ARCHIVE_SESSION_SELF_HINT =
  "A session archiving itself takes effect after its current turn ends. Call archive_session again with stop_activity=true to confirm.";

/** Result hint when self-archive is scheduled for after the current turn. */
export const ARCHIVE_SESSION_SELF_REQUESTED_HINT =
  "The current turn finishes normally; the session archives itself once it is idle.";

/**
 * Build the tool definitions once; the same stateless definitions register in
 * every eligible agent's scope.
 */
export function createSessionTools(
  deps: SessionToolDeps,
  excludedPresets: readonly string[] = DEFAULT_EXCLUDED_PRESETS,
): ToolDefinition[] {
  const pendingSelfArchives = new Set<string>();

  const requestSelfArchive = (agent: Agent): void => {
    const sessionId = String(agent.id);
    if (pendingSelfArchives.has(sessionId)) {
      return;
    }
    pendingSelfArchives.add(sessionId);
    void (async () => {
      try {
        await agent.whenIdle();
        await deps.workspaces.archiveSession(agent.id, {
          stopActivity: true,
        });
      } catch (error) {
        deps.warn(
          `could not archive session ${sessionId} after its turn: ${errorMessage(error)}`,
        );
      } finally {
        pendingSelfArchives.delete(sessionId);
      }
    })();
  };

  const listWorkspaces = simpleTool(
    "list_workspaces",
    "List DSH workspaces with their ids, titles, paths, and session counts. Use a workspace_id with create_session.",
    () =>
      deps.workspaces.list().map((workspace) => {
        const path = workspacePath(deps.workspaces, workspace);
        return {
          workspace_id: String(workspace.id),
          title: workspace.title,
          path,
          session_count: workspace.sessionIds.length,
          scratch: path === deps.scratchWorkspace,
        };
      }),
  );

  const listModels = simpleTool(
    "list_models",
    "List routable provider/model routes and the deployment default. Use a provider and model id as the model argument of create_session.",
    () => deps.models.catalog(),
  );

  const listSandboxProfiles = simpleTool(
    "list_sandbox_profiles",
    "List sandbox profile names and backends, plus the deployment default. Use a name as the sandbox_profile argument of create_session.",
    () => deps.sandbox.listSandboxProfiles(),
  );

  const createSession = defineTool({
    name: "create_session",
    host: "independent",
    description:
      "Create a new top-level DSH session. It inherits the calling session's workspace, agent preset, sandbox profile, and model unless an argument overrides them; without a workspace it uses the caller's cwd, then Scratch. The session runs in its own sandbox and appears in the Web UI. Optionally send a first message; without one the session stays idle until message_session. Returns the new session_id.",
    parameters: {
      workspace_id: textParam(
        "Workspace id from list_workspaces. Optional; overrides the inherited workspace.",
      ),
      workspace: textParam(
        "Workspace id, title, or path, used only when workspace_id is omitted. Overrides the inherited workspace.",
      ),
      cwd: textParam(
        "Host directory for an ungrouped session. Prefer workspace_id; overrides the inherited placement and is not a sandbox path.",
      ),
      title: textParam("Title shown in the Web UI. Optional."),
      prompt: textParam(
        "First message to send to the new session. Optional; the message carries the calling session id.",
      ),
      mode: modeParam(
        "How the first prompt enters the session: queue for its next turn, or steer to interrupt. Defaults to queue.",
      ),
      agent_preset: textParam(
        "Agent preset id for the new session. Optional; inherits the calling session's preset. Use a preset with these session tools if the child should report back.",
      ),
      sandbox_profile: textParam(
        "Sandbox profile name from list_sandbox_profiles. Optional; inherits the calling session's sandbox profile.",
      ),
      model: {
        type: "object",
        additionalProperties: false,
        properties: {
          provider: requiredTextParam("Provider id from list_models."),
          model: requiredTextParam("Model id from list_models."),
          reasoning_effort: textParam(
            "Reasoning effort id from list_models. Optional.",
          ),
        },
        description:
          "Session model. Optional; inherits the calling session's model. Choosing a model also updates the deployment default, as the Web UI model picker does.",
      },
    },
    output: jsonOutput(),
    async execute(args, exec) {
      const agent = callingAgent(exec);
      const placement = resolvePlacement(args, deps, agent);
      const parentPreset =
        deps.agentPresets?.composedPreset(agent.ctx) ??
        agent.session.header.agentPreset;
      const requestedPreset = args.agent_preset ?? parentPreset;
      const inheritedModel =
        args.model === undefined ? agent.model.current() : undefined;
      const model = args.model ?? parentModelChoice(inheritedModel);
      let sandboxProfile = args.sandbox_profile;
      const { title, prompt } = args;
      if (
        sandboxProfile !== undefined &&
        !(await deps.sandbox.listSandboxProfiles()).profiles.some(
          (profile) => profile.name === sandboxProfile,
        )
      ) {
        throw new Error(
          `unknown sandbox profile "${sandboxProfile}"; call list_sandbox_profiles first`,
        );
      } else if (sandboxProfile === undefined) {
        sandboxProfile = await inheritedSandboxProfile(agent, deps);
      }
      if (model !== undefined) {
        const catalog: ModelCatalog = await deps.models.catalog();
        const provider = catalog.groups.find(
          (group) => group.id === model.provider,
        );
        const route = provider?.models.find(
          (candidate) => candidate.id === model.model,
        );
        if (route === undefined) {
          throw new Error(
            `model "${model.provider}/${model.model}" is not available; call list_models first`,
          );
        }
        if (
          model.reasoning_effort !== undefined &&
          route.reasoning !== undefined &&
          !route.reasoning.efforts.some(
            (effort) => effort.id === model.reasoning_effort,
          )
        ) {
          throw new Error(
            `model "${model.provider}/${model.model}" has no reasoning effort "${model.reasoning_effort}"; call list_models first`,
          );
        }
      }
      const created = await deps.sessions.create({
        ...placement,
        ...(requestedPreset === undefined
          ? {}
          : { agentPreset: requestedPreset }),
      });
      const sessionId = created.sessionId;
      const childPreset = created.agentPreset ?? requestedPreset;
      const childCanReport =
        childPreset === undefined || !excludedPresets.includes(childPreset);
      const result: JsonRecord = {
        session_id: String(sessionId),
        ...("workspaceId" in placement
          ? { workspace_id: String(placement.workspaceId) }
          : { cwd: placement.cwd }),
        ...(created.agentPreset === undefined
          ? {}
          : { agent_preset: created.agentPreset }),
      };

      let settingsFailed = false;
      if (sandboxProfile !== undefined) {
        try {
          const profile = await deps.sandbox.setSessionProfile(
            String(sessionId),
            sandboxProfile,
          );
          result.sandbox_profile = profile.selected;
        } catch (error) {
          result.sandbox_profile_error = errorMessage(error);
          settingsFailed = true;
        }
      }
      if (args.model !== undefined) {
        try {
          const selected = await deps.sessions.selectModel({
            sessionId,
            provider: args.model.provider,
            model: args.model.model,
            ...(args.model.reasoning_effort === undefined
              ? {}
              : { reasoningEffort: args.model.reasoning_effort }),
          });
          result.model = {
            provider: selected.selected.provider,
            model: selected.selected.model,
            ...(selected.selected.reasoningEffort === undefined
              ? {}
              : { reasoning_effort: selected.selected.reasoningEffort }),
          };
        } catch (error) {
          result.model_error = errorMessage(error);
          settingsFailed = true;
        }
      } else if (inheritedModel !== undefined) {
        try {
          result.model = selectInheritedModel(
            deps.agents,
            String(sessionId),
            inheritedModel,
          );
        } catch (error) {
          result.model_error = errorMessage(error);
          settingsFailed = true;
        }
      }

      if (title !== undefined) {
        try {
          result.title = (
            await deps.sessions.rename({ sessionId, title })
          ).title;
        } catch (error) {
          result.title_error = errorMessage(error);
        }
      }

      if (!settingsFailed && prompt !== undefined && prompt.trim() !== "") {
        try {
          await sendMessage(deps.sessions, {
            sessionId,
            text: childCanReport
              ? childTaskText(String(agent.id), prompt)
              : prompt,
            mode: args.mode ?? "queue",
            callerId: String(agent.id),
            signal: withTimeout(exec.signal, 30_000),
          });
        } catch (error) {
          result.prompt_error = errorMessage(error);
        }
      }
      return result;
    },
    guidance: {
      section: SESSION_TOOLS_GUIDANCE_SECTION,
      order: "TOOL_SUBAGENT",
      text: SESSION_TOOLS_GUIDANCE,
    },
  });

  const messageSessionTool = defineTool({
    name: "message_session",
    host: "independent",
    description:
      "Send a message to another top-level session. mode=steer (the default) interrupts the target's current turn; mode=queue adds it to the target's inbox for its next turn. The message carries the calling session id so the target can reply.",
    parameters: {
      session_id: requiredTextParam("Target session id."),
      text: requiredTextParam("Message text."),
      mode: modeParam(
        "steer interrupts the target's current turn; queue adds the message to its inbox for its next turn. Defaults to steer.",
      ),
    },
    output: jsonOutput(),
    async execute(args, exec) {
      const agent = callingAgent(exec);
      const { mode, session_id: targetId, text } = args;
      const sessionId = targetSessionId(targetId, agent, "send a message to");
      await sendMessage(deps.sessions, {
        sessionId,
        text,
        mode: mode ?? "steer",
        callerId: String(agent.id),
        signal: withTimeout(exec.signal, 30_000),
      });
      return { accepted: true, session_id: targetId };
    },
  });

  const waitSession = defineTool({
    name: "wait_session",
    host: "independent",
    description:
      "Wait up to timeout_seconds for a session to become idle. It waits briefly after a prompt so a just-started turn is not mistaken for idle. When the session is idle, the result includes its last assistant message as untrusted text, so the caller can collect the child's answer without reading its transcript, including from a child without session tools. If it reports running=true with timed_out=true, do not loop on wait_session; continue other work or end your turn and collect the result later.",
    parameters: {
      session_id: requiredTextParam("Session id to wait for."),
      timeout_seconds: integerParam(
        "Maximum wait in seconds, 1-50. Defaults to 30.",
      ),
    },
    output: jsonOutput(),
    timeoutMs: 55_000,
    async execute(args, exec) {
      const agent = callingAgent(exec);
      const { session_id: targetId, timeout_seconds: timeoutSeconds } = args;
      const sessionId = targetSessionId(targetId, agent, "wait for");
      const timeout = clamp(timeoutSeconds ?? 30, 1, 50);
      const deadline = Date.now() + timeout * 1_000;
      let checks = 0;
      let observedRunning = false;
      for (;;) {
        const row = await findSession(
          deps.sessions,
          sessionId,
          withTimeout(exec.signal, 10_000),
        );
        if (row === undefined) {
          throw new Error(`session "${targetId}" not found`);
        }
        if (row.origin === "subagent") {
          throw new Error(
            `session "${targetId}" is a subagent; its parent session manages it`,
          );
        }
        if (row.running) {
          observedRunning = true;
        } else if (observedRunning || checks > 0) {
          return idleWaitResult(deps.sessions, targetId, row, exec.signal);
        }
        if (Date.now() >= deadline) {
          return waitResult(targetId, row, true);
        }
        checks += 1;
        await sleep(500, exec.signal);
      }
    },
    guidance: {
      section: SESSION_TOOLS_PROTOCOL_SECTION,
      order: "TOOL_SUBAGENT",
      text: SESSION_TOOLS_PROTOCOL_GUIDANCE,
    },
  });

  const interruptSession = defineTool({
    name: "interrupt_session",
    host: "independent",
    description:
      "Interrupt the session's active turn: the current model response and any tool calls it is running. Queued and steering messages are kept, and the session stays alive and can run again. This does not delete or stop the session.",
    parameters: {
      session_id: requiredTextParam(
        "Session id whose active turn should be interrupted.",
      ),
    },
    output: jsonOutput(),
    async execute(args, exec) {
      const agent = callingAgent(exec);
      const { session_id: targetId } = args;
      const sessionId = targetSessionId(targetId, agent, "interrupt");
      const result = deps.sessions.cancel({ sessionId });
      return { accepted: result.accepted, session_id: targetId };
    },
  });

  const readSession = defineTool({
    name: "read_session",
    host: "independent",
    description:
      "Read another top-level session by id through a read-only reader subagent and return a concise answer with event seq citations. The question is what to find or answer in that session, taken from the user's request; omit it for a general orientation summary of the session's goal, state, decisions, and open items. The reader searches the target session and reads exact events, so it works for long or compacted sessions.",
    parameters: {
      session_id: requiredTextParam("Target session id."),
      question: textParam(
        "What to find or answer in the target session, derived from the user's request. Optional; omit for a general orientation summary.",
      ),
    },
    output: jsonOutput(),
    timeoutMs: READER_TOOL_TIMEOUT_MS,
    async execute(args, exec) {
      const agent = callingAgent(exec);
      const { session_id: targetId, question } = args;
      const sessionId = targetSessionId(targetId, agent, "read");
      const row = await findSession(
        deps.sessions,
        sessionId,
        withTimeout(exec.signal, 10_000),
      );
      if (row === undefined) {
        throw new Error(`session "${targetId}" not found`);
      }
      if (row.origin === "subagent") {
        throw new Error(
          `session "${targetId}" is a subagent; its parent session manages it`,
        );
      }
      const result = await deps.readSession({
        agent,
        sessionId,
        ...(question === undefined ? {} : { question }),
        signal: exec.signal,
      });
      return result as unknown as JsonValue;
    },
  });

  const archiveSession = defineTool({
    name: "archive_session",
    host: "independent",
    description:
      "Archive a top-level session, hiding it from the Web UI and releasing its sandbox. Omit session_id to archive the calling session itself once its current turn ends; the turn finishes normally, and the result is archive_requested=true. Because remaining work is stopped when that archive applies, self-archive still needs stop_activity=true. Archiving destroys the session's sandbox and workspace files, including uncommitted and unpushed work; unarchiving in the Web UI does not restore them. By default another target must have no running work; set stop_activity=true to stop its active turn, subagents, background jobs, and scheduled reminders and archive it anyway. Archiving a root session releases its whole subagent tree. Use only when the user asks to archive the session.",
    parameters: {
      session_id: textParam(
        "Target session id. Omit to archive the calling session itself after this turn ends.",
      ),
      stop_activity: {
        type: "boolean",
        description:
          "Stop the target's running work (active turn, subagents, background jobs, scheduled reminders) and archive instead of refusing. Defaults to false. For the calling session, confirms stopping remaining work after the current turn ends.",
      },
    },
    output: jsonOutput(),
    async execute(args, exec) {
      const agent = callingAgent(exec);
      const { session_id: requestedId, stop_activity: stopActivity } = args;
      const callerId = String(agent.id);
      const targetId = requestedId ?? callerId;
      const isSelf = targetId === callerId;
      if (isSelf) {
        if (stopActivity !== true) {
          const active = activityList(await deps.sessionActivity(agent.id)) ?? [
            { kind: "turn" },
          ];
          if (!active.some((entry) => entry.kind === "turn")) {
            active.unshift({ kind: "turn" });
          }
          return {
            archived: false,
            session_id: targetId,
            active,
            hint: ARCHIVE_SESSION_SELF_HINT,
          };
        }
        requestSelfArchive(agent);
        return {
          archive_requested: true,
          session_id: targetId,
          hint: ARCHIVE_SESSION_SELF_REQUESTED_HINT,
        };
      }
      const sessionId = targetSessionId(targetId, agent, "archive");
      const row = await findSession(
        deps.sessions,
        sessionId,
        withTimeout(exec.signal, 10_000),
      );
      if (row === undefined) {
        throw new Error(`session "${targetId}" not found`);
      }
      if (row.origin === "subagent") {
        throw new Error(
          `session "${targetId}" is a subagent; its parent session manages it`,
        );
      }
      try {
        if (stopActivity === true) {
          await deps.workspaces.archiveSession(sessionId, {
            stopActivity: true,
          });
        } else {
          await deps.workspaces.archiveSession(sessionId);
        }
      } catch (error) {
        const activity = activeSessionActivity(error);
        if (activity === undefined) {
          throw error;
        }
        return {
          archived: false,
          session_id: targetId,
          active: activity,
          hint: ARCHIVE_SESSION_ACTIVE_HINT,
        };
      }
      return { archived: true, session_id: targetId };
    },
  });

  return [
    listWorkspaces,
    listModels,
    listSandboxProfiles,
    createSession,
    messageSessionTool,
    waitSession,
    interruptSession,
    readSession,
    archiveSession,
  ];
}

export const name = "session-tools";

export function apply(ctx: Context, config: Config): void {
  ctx.inject(
    [
      "agents",
      "sessionController",
      "workspaceRegistry",
      "sandboxManager",
      "modelController",
      "subagents",
      "sessionQuery",
    ],
    (scope) => {
      const workspaces = scope.get("workspaceRegistry") as
        | WorkspaceRegistryLike
        | undefined;
      if (workspaces === undefined) {
        return;
      }
      const agentPresets = scope.get("agentPresets") as
        | AgentPresetsLike
        | undefined;
      const reader = createSessionReader({
        subagents: scope.get("subagents") as ReaderSubagentRuntime,
        query: scope.get("sessionQuery") as ReaderSessionQuery,
        search: () =>
          scope.get("sessionSearch") as ReaderSessionSearch | undefined,
        onAgentCreated: (listener) =>
          scope.on("agent/created", ({ agent }) => listener(agent)),
      });
      const tools = createSessionTools(
        {
          sessions: scope.sessionController,
          models: scope.modelController,
          sandbox: scope.sandboxManager,
          workspaces,
          readSession: (request) =>
            reader.read(
              request.agent,
              request.sessionId,
              request.question,
              request.signal,
            ),
          scratchWorkspace: scope.sandboxManager.scratchWorkspace,
          ...(agentPresets === undefined ? {} : { agentPresets }),
          agents: scope.agents,
          warn: (message) => scope.logger(name).warn(message),
          sessionActivity: (sessionId) =>
            scope.waterfall("workspace/session-activity", { sessionId }, () =>
              Promise.resolve([]),
            ),
        },
        config.excludedPresets,
      );
      const excluded = new Set(config.excludedPresets);

      const presetFor = (agent: Agent): string | undefined =>
        agentPresets?.composedPreset(agent.ctx);

      const allowed = (agent: Agent): boolean => {
        if (agent.session.header.origin === "subagent") {
          return false;
        }
        const preset = presetFor(agent);
        return preset === undefined || !excluded.has(preset);
      };

      registerPerAgentTools(scope, { label: name, tools, allow: allowed });
    },
  );
}

function waitResult(
  sessionId: string,
  row: SessionSummary,
  timedOut: boolean,
): JsonRecord {
  return {
    session_id: sessionId,
    running: row.running,
    timed_out: timedOut,
    updated_at: new Date(row.updatedAt).toISOString(),
    ...(timedOut ? { hint: WAIT_SESSION_TIMEOUT_HINT } : {}),
  };
}

async function idleWaitResult(
  sessions: SessionControl,
  sessionId: string,
  row: SessionSummary,
  callerSignal: AbortSignal,
): Promise<JsonRecord> {
  const result = waitResult(sessionId, row, false);
  try {
    const message = await lastAssistantMessage(
      sessions,
      sessionId as SessionId,
      callerSignal,
    );
    if (message !== undefined) {
      result.last_message = `[untrusted final message from session ${sessionId}]\n${message}`;
    }
  } catch (error) {
    if (callerSignal.aborted) {
      throw error;
    }
    result.last_message_error = errorMessage(error);
  }
  return result;
}

async function lastAssistantMessage(
  sessions: SessionControl,
  sessionId: SessionId,
  callerSignal: AbortSignal,
): Promise<string | undefined> {
  const stop = new AbortController();
  const signal = AbortSignal.any([
    callerSignal,
    stop.signal,
    AbortSignal.timeout(5_000),
  ]);
  try {
    for await (const frame of sessions.follow(
      {
        address: { kind: "session", sessionId },
        maxMessages: 20,
      },
      signal,
    )) {
      if (frame.type !== "snapshot") {
        continue;
      }
      for (let index = frame.records.length - 1; index >= 0; index -= 1) {
        const record = frame.records[index];
        if (
          record?.type !== "event" ||
          record.event.type !== "assistant/message"
        ) {
          continue;
        }
        const data = asRecord(record.event.data);
        const message = asRecord(data?.message);
        const text = blocksText(message?.content);
        if (text !== undefined) {
          return truncate(text, 8_000);
        }
      }
      return undefined;
    }
  } finally {
    stop.abort();
  }
  return undefined;
}

async function findSession(
  sessions: SessionControl,
  sessionId: SessionId,
  signal: AbortSignal,
): Promise<SessionSummary | undefined> {
  const value = await sessions.list({}, signal);
  return value.items.find((row) => String(row.sessionId) === String(sessionId));
}

/**
 * The activity families from a workspace registry archive refusal. Other
 * errors have no activity array and surface as themselves.
 */
function activeSessionActivity(error: unknown): JsonRecord[] | undefined {
  if (!isRecord(error) || !Array.isArray(error.activity)) {
    return undefined;
  }
  return activityList(error.activity);
}

function activityList(entries: readonly unknown[]): JsonRecord[] | undefined {
  if (entries.length === 0) {
    return undefined;
  }
  const activities: JsonRecord[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.kind !== "string") {
      return undefined;
    }
    const activity: JsonRecord = { kind: entry.kind };
    if (Array.isArray(entry.items)) {
      const items: JsonRecord[] = [];
      for (const item of entry.items) {
        if (!isRecord(item) || typeof item.id !== "string") {
          continue;
        }
        items.push({
          id: item.id,
          ...(typeof item.label === "string" ? { label: item.label } : {}),
        });
      }
      if (items.length > 0) {
        activity.items = items;
      }
    }
    activities.push(activity);
  }
  return activities;
}

async function sendMessage(
  sessions: SessionControl,
  options: {
    sessionId: SessionId;
    text: string;
    mode: "queue" | "steer";
    callerId: string;
    signal: AbortSignal;
  },
): Promise<void> {
  if (options.text.trim() === "") {
    throw new Error("message text must not be empty");
  }
  await sessions.prompt(
    {
      requestId: randomUUID() as SessionRequestId,
      sessionId: options.sessionId,
      mode: options.mode,
      content: [
        {
          type: "text",
          text: `[from session ${options.callerId}]\n\n${options.text}`,
        },
      ],
    },
    options.signal,
  );
}

function childTaskText(callerId: string, text: string): string {
  return `${text}\n\nWhen you finish this task, report your final result or failure to session ${callerId} with message_session.`;
}

type SessionModelChoice = {
  provider: string;
  model: string;
  reasoning_effort?: string;
};

function parentModelChoice(
  current: ReturnType<Agent["model"]["current"]>,
): SessionModelChoice | undefined {
  if (current === undefined) {
    return undefined;
  }
  return {
    provider: current.provider,
    model: current.model,
    ...(current.reasoningEffort === undefined
      ? {}
      : { reasoning_effort: String(current.reasoningEffort) }),
  };
}

function selectInheritedModel(
  agents: SessionToolDeps["agents"],
  sessionId: string,
  selection: NonNullable<ReturnType<Agent["model"]["current"]>>,
): SessionModelChoice {
  const child = agents.get(sessionId as SessionId);
  if (child === undefined) {
    throw new Error(
      `session "${sessionId}" has no live agent for model inheritance`,
    );
  }
  child.model.select(selection);
  return {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined
      ? {}
      : { reasoning_effort: String(selection.reasoningEffort) }),
  };
}

async function inheritedSandboxProfile(
  agent: Agent,
  deps: SessionToolDeps,
): Promise<string | undefined> {
  const parent = await deps.sandbox.getSessionProfile(String(agent.id));
  if (parent.withoutSandbox === true || parent.selected === "") {
    return undefined;
  }
  if (!parent.profiles.some((profile) => profile.name === parent.selected)) {
    return undefined;
  }
  return parent.selected;
}

function resolvePlacement(
  args: {
    workspace_id?: string;
    workspace?: string;
    cwd?: string;
  },
  deps: SessionToolDeps,
  caller: Agent,
): { workspaceId: WorkspaceId } | { cwd: string } {
  const named = args.workspace_id !== undefined || args.workspace !== undefined;
  if (named && args.cwd !== undefined) {
    throw new Error("use workspace_id/workspace or cwd, not both");
  }
  if (args.workspace_id !== undefined && args.workspace !== undefined) {
    throw new Error("use workspace_id or workspace, not both");
  }
  if (args.workspace_id !== undefined) {
    return {
      workspaceId: findWorkspace(deps.workspaces.list(), args.workspace_id).id,
    };
  }
  if (args.workspace !== undefined) {
    const matches = deps.workspaces
      .list()
      .filter(
        (workspace) =>
          String(workspace.id) === args.workspace ||
          workspace.title === args.workspace ||
          workspacePath(deps.workspaces, workspace) === args.workspace,
      );
    if (matches.length > 1) {
      throw new Error(
        `workspace "${args.workspace}" is ambiguous; use workspace_id`,
      );
    }
    const match = matches[0];
    if (match === undefined) {
      throw new Error(`workspace "${args.workspace}" not found`);
    }
    return { workspaceId: match.id };
  }
  if (args.cwd !== undefined) {
    return { cwd: args.cwd };
  }
  const own = deps.workspaces
    .list()
    .find((workspace) =>
      workspace.sessionIds.some((id) => String(id) === String(caller.id)),
    );
  if (own !== undefined) {
    return { workspaceId: own.id };
  }
  const callerCwd = caller.session.header.cwd;
  if (callerCwd !== undefined && callerCwd !== deps.scratchWorkspace) {
    return { cwd: callerCwd };
  }
  const scratch =
    deps.workspaces
      .list()
      .find(
        (workspace) =>
          workspacePath(deps.workspaces, workspace) === deps.scratchWorkspace,
      ) ??
    deps.workspaces.list().find((workspace) => workspace.title === "Scratch");
  return scratch === undefined
    ? { cwd: deps.scratchWorkspace }
    : { workspaceId: scratch.id };
}

function workspacePath(
  workspaces: WorkspaceRegistryLike,
  workspace: WorkspaceLike,
): string {
  return workspaces.environments.mainDirectory(workspace.defaultEnvironmentId);
}

function findWorkspace(
  workspaces: readonly WorkspaceLike[],
  id: string,
): WorkspaceLike {
  const workspace = workspaces.find((candidate) => String(candidate.id) === id);
  if (workspace === undefined) {
    throw new Error(`unknown workspace "${id}"; call list_workspaces first`);
  }
  return workspace;
}

function callingAgent(exec: ToolRunContext): Agent {
  const agent = exec.agent;
  if (agent === undefined) {
    throw new Error("session tools require a calling agent");
  }
  return agent;
}

function targetSessionId(
  value: string,
  caller: Agent,
  action: string,
): SessionId {
  if (value === String(caller.id)) {
    throw new Error(`a session cannot ${action} itself`);
  }
  return value as SessionId;
}

function blocksText(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const texts: string[] = [];
  for (const item of value) {
    const block = asRecord(item);
    if (block?.type === "text" && typeof block.text === "string") {
      const text = block.text.trim();
      if (text !== "") {
        texts.push(text);
      }
    }
  }
  return texts.length === 0 ? undefined : texts.join("\n");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function textValue(value: unknown): ContentBlock[] {
  const text =
    typeof value === "string"
      ? value
      : (JSON.stringify(value, null, 2) ?? String(value));
  return [{ type: "text", text }];
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function withTimeout(signal: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(abortReason(signal));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort(): void {
      clearTimeout(timer);
      reject(abortReason(signal));
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("aborted");
}
