import { Context } from "@deepseek-ai/cordis";
import { describe, expect, it } from "vitest";

import type { RunnerClient } from "../../src/core/runner-client.js";
import {
  SandboxShellExecutor,
  testing as shellTesting,
} from "../../src/sandbox/shell.js";

describe("shell output buffers", () => {
  it("keeps a bounded output tail and reports truncation", () => {
    const shell = new shellTesting.TailBuffer(4);
    shell.append(new TextEncoder().encode("abcdef"));
    expect(shell.collected()).toEqual({ text: "cdef", truncated: true });
  });

  it("keeps the capture whole for observers when a cursor drains", () => {
    const shell = new shellTesting.TailBuffer(64);
    shell.append(new TextEncoder().encode("hello world"));

    // The consuming cursor reads forward...
    const first = shell.readSince(0);
    expect(first).toEqual({
      text: "hello world",
      lossy: false,
      nextCursor: 11,
    });
    const second = shell.readSince(first.nextCursor);
    expect(second.text).toBe("");

    // ...but the capture the observed readers and the foreground result read
    // still holds everything: a drain must not steal bytes from them.
    expect(shell.collected()).toEqual({
      text: "hello world",
      truncated: false,
    });
    expect(shell.readFrom(0)).toEqual({
      text: "hello world",
      nextOffset: 11,
      lossy: false,
    });
  });
});

describe("SandboxShellExecutor platform paths", () => {
  it("maps the workdir with the agent's platform path rules", () => {
    const ctx = new Context();
    ctx.provide("sandboxManager", {
      workspace: "C:\\dsh-yawn\\repository",
      platformForAgent: () => "windows",
    });
    ctx.provide("agents", {
      requireInitiator: () => ({ session: { header: { cwd: "/anchor" } } }),
    });
    const shell = new SandboxShellExecutor(ctx);
    const spec = shell.resolve({
      command: "pwd",
      workdir: "/anchor/src",
      sandboxPolicy: undefined,
    });
    expect(spec.workdir).toBe("C:\\dsh-yawn\\repository\\src");
  });
});

describe("SandboxShellExecutor workspace timing", () => {
  it("translates the workdir after the runner is ready", async () => {
    let workspace = "/tmp/old/repository";
    let releaseClient!: (client: RunnerClient) => void;
    const pendingClient = new Promise<RunnerClient>((resolve) => {
      releaseClient = resolve;
    });
    const execs: { cwd: string }[] = [];
    const client = {
      async *exec(request: { cwd: string }) {
        execs.push(request);
        yield { event: { case: "started", value: { pid: 7n } } };
        yield { event: { case: "exited", value: { exitCode: 0, signal: "" } } };
      },
    } as unknown as RunnerClient;
    const ctx = new Context();
    ctx.provide("sandboxManager", {
      get workspace() {
        return workspace;
      },
      clientForCurrentAgent: () => pendingClient,
      platformForAgent: () => "linux",
    });
    ctx.provide("agents", {
      requireInitiator: () => ({ session: { header: { cwd: "/anchor" } } }),
    });
    const shell = new SandboxShellExecutor(ctx);
    const spec = shell.resolve({
      command: "pwd",
      workdir: "/anchor/sub",
      sandboxPolicy: undefined,
    });
    const pendingExecution = shell.execute(spec);
    await Promise.resolve();
    workspace = "/workspace/repository";
    releaseClient(client);
    const execution = await pendingExecution;
    await execution.result();
    expect(execs).toEqual([
      expect.objectContaining({ cwd: "/workspace/repository/sub" }),
    ]);
  });
});
