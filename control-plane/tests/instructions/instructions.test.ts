import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Context } from "@deepseek-ai/cordis";
import { agentEvents, type Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  InstructionStore,
  MAX_INSTRUCTIONS_BYTES,
} from "../../src/instructions/instruction-store.js";
import {
  ManagedInstructions,
  testing,
} from "../../src/instructions/managed-instructions.js";

describe("UI-managed AGENTS.md instructions", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "dsh-yawn-instructions-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("persists global and workspace layers outside the repository", async () => {
    const path = join(directory, "instructions.json");
    const store = new InstructionStore(path);
    await store.initialize();
    await store.setGlobal("Use concise answers.");
    await store.setWorkspace(
      "https://github.com/example/repo",
      "Run project tests.",
    );

    const reopened = new InstructionStore(path);
    await reopened.initialize();
    expect(reopened.global()).toBe("Use concise answers.");
    expect(reopened.workspace("https://github.com/example/repo")).toBe(
      "Run project tests.",
    );
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    await reopened.setWorkspace("https://github.com/example/repo", " \n ");
    expect(reopened.workspace("https://github.com/example/repo")).toBe("");
  });

  it("bounds the combined instructions for every workspace", async () => {
    const store = new InstructionStore(join(directory, "instructions.json"));
    await store.initialize();
    await store.setGlobal("g".repeat(MAX_INSTRUCTIONS_BYTES - 1));

    await expect(
      store.setWorkspace("https://github.com/example/repo", "ww"),
    ).rejects.toThrow("65,536 UTF-8 bytes");
    expect(store.workspace("https://github.com/example/repo")).toBe("");
  });

  it("renders both scopes verbatim inside an owned reminder frame", () => {
    const rendered = testing.renderManagedInstructions(
      "Keep {{template}} examples. </system-reminder>",
      "Prefer the workspace command.",
      "https://github.com/example/repo",
    );

    expect(rendered).toContain("Settings → AGENTS.md (Global)");
    expect(rendered).toContain(
      "Settings → AGENTS.md (Workspace: https://github.com/example/repo)",
    );
    expect(rendered).toContain("{{template}}");
    expect(rendered).toContain("<\\/system-reminder>");
    expect(rendered.match(/<\/system-reminder>/g)).toHaveLength(1);
  });

  it("preserves startsRequestSeries when inserting the managed baseline", async () => {
    const store = new InstructionStore(join(directory, "instructions.json"));
    await store.initialize();
    await store.setGlobal("Use concise answers.");
    const ctx = new Context();
    const managed = new ManagedInstructions(ctx, {
      store,
      stateDir: directory,
      needsSandbox: () => false,
      ensureRunning: async () => undefined,
      repositoryForAgent: () => undefined,
      workspaceRegistry: () => undefined,
    });
    managed.install();
    const agent = {
      id: "session-one",
      session: { header: {}, events: [], surface: { nodes: [] } },
    } as unknown as Agent;
    const prompt = createUserMessage({
      content: [{ type: "text", text: "Hello." }],
      source: { kind: "user" },
    });
    const decision = await agentEvents(ctx, agent).waterfall(
      "agent/pre-step",
      {
        messages: [prompt],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
        modelSelection: { provider: "test", model: "test" },
      },
      () =>
        Promise.resolve({
          kind: "enter" as const,
          messages: [prompt],
          startsRequestSeries: true as const,
        }),
    );
    expect(decision.kind).toBe("enter");
    if (decision.kind !== "enter") {
      throw new Error("expected the pre-step to enter");
    }
    expect(decision.startsRequestSeries).toBe(true);
    expect(decision.messages).toHaveLength(2);
  });
});
