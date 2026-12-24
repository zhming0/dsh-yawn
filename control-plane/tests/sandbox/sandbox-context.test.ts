import { createVolatile } from "@deepseek-ai/cosmokit";
import { Context } from "@deepseek-ai/cordis";
import { SystemPrompt, renderPrompt } from "@deepseek-ai/dsh-system-prompt";
import { describe, expect, it } from "vitest";

import {
  NO_REPOSITORY_ENVIRONMENT_PROMPT,
  SANDBOX_ENVIRONMENT_PROMPT,
  SANDBOX_ENVIRONMENT_SECTION,
  installSandboxContext,
  sandboxEnvironmentPrompt,
} from "../../src/sandbox/sandbox-context.js";
import type { BackendCapabilities } from "../../src/core/types.js";

/** A recording systemPrompt stub. */
function makeSystemPromptStub() {
  const sections: Array<{
    name: string;
    order: number;
    text: string | (() => string);
  }> = [];
  const variables = new Map<string, (context: unknown) => string | undefined>();
  return {
    sections,
    variables,
    getSectionOrder: () => 0,
    section(section: {
      name: string;
      order: number;
      text: string | (() => string);
    }) {
      sections.push(section);
    },
    variable(name: string, provider: (context: unknown) => string | undefined) {
      variables.set(name, provider);
    },
  };
}

function textOf(
  section: { text: string | (() => string) } | undefined,
): string | undefined {
  if (section === undefined) {
    return undefined;
  }
  return typeof section.text === "function" ? section.text() : section.text;
}

describe("installSandboxContext", () => {
  it("names the preview address once the sandbox has one", () => {
    const systemPrompt = makeSystemPromptStub();
    installSandboxContext(
      systemPrompt,
      () => "/workspace/repository",
      () => undefined,
      () => "https://sandbox-one-pPORT.sandbox.example.com/",
    );
    expect(systemPrompt.variables.get("preview")?.({})).toBe(
      "HTTP servers you leave running on a sandbox port are served to the user's browser at https://sandbox-one-pPORT.sandbox.example.com/, with PORT replaced by the port the server listens on: start such servers detached so they outlive the command, and give the user that address to open.",
    );
  });

  it("registers the environment section and the sandbox variables", () => {
    const systemPrompt = makeSystemPromptStub();
    installSandboxContext(
      systemPrompt,
      () => "/workspace/repository",
      () => undefined,
      () => undefined,
    );
    expect(systemPrompt.variables.get("preview")?.({})).toBe("");
    expect(systemPrompt.sections).toHaveLength(1);
    expect(systemPrompt.sections[0]?.name).toBe(SANDBOX_ENVIRONMENT_SECTION);
    expect(systemPrompt.sections[0]?.order).toBe(0);
    expect(textOf(systemPrompt.sections[0])).toBe(SANDBOX_ENVIRONMENT_PROMPT);
    expect(systemPrompt.variables.get("cwd")?.({})).toBe(
      "/workspace/repository",
    );
    expect(systemPrompt.variables.get("workspace_root")?.({})).toBe(
      "/workspace",
    );
    expect(systemPrompt.variables.get("artifacts")?.({})).toBe(
      "/workspace/artifacts",
    );
  });

  it("resolves the workspace lazily on each assembly", () => {
    const systemPrompt = makeSystemPromptStub();
    let workspace = "/workspace/one";
    installSandboxContext(
      systemPrompt,
      () => workspace,
      () => undefined,
      () => undefined,
    );
    expect(systemPrompt.variables.get("cwd")?.({})).toBe("/workspace/one");
    expect(systemPrompt.variables.get("workspace_root")?.({})).toBe(
      "/workspace",
    );
    expect(systemPrompt.variables.get("artifacts")?.({})).toBe(
      "/workspace/artifacts",
    );
    workspace = "/workspace/two";
    expect(systemPrompt.variables.get("cwd")?.({})).toBe("/workspace/two");
  });

  it("resolves both sandbox paths from one workspace", () => {
    const systemPrompt = makeSystemPromptStub();
    installSandboxContext(
      systemPrompt,
      () => "/host/checkout",
      () => undefined,
      () => "https://sandbox-one-pPORT.sandbox.example.com/",
    );
    expect(systemPrompt.variables.get("cwd")?.({})).toBe("/host/checkout");
    expect(systemPrompt.variables.get("workspace_root")?.({})).toBe("/host");
    expect(systemPrompt.variables.get("artifacts")?.({})).toBe(
      "/host/artifacts",
    );
  });

  it("uses an explicit retention root for workspace_root and retention text", () => {
    const systemPrompt = makeSystemPromptStub();
    installSandboxContext(
      systemPrompt,
      () => "/workspace/project/repository",
      () => ({ supportsHibernate: true, wakeKeepsFilesystem: false }),
      () => undefined,
      true,
      () => "/workspace",
    );
    expect(systemPrompt.variables.get("workspace_root")?.({})).toBe(
      "/workspace",
    );
    expect(systemPrompt.variables.get("artifacts")?.({})).toBe(
      "/workspace/project/artifacts",
    );
    expect(systemPrompt.variables.get("tool_retention")?.({})).toContain(
      "files under /workspace come back",
    );
  });

  it("uses the native Windows prompt and PowerShell hook", () => {
    const systemPrompt = makeSystemPromptStub();
    installSandboxContext(
      systemPrompt,
      () => "C:\\dsh-yawn\\repository",
      () => ({ supportsHibernate: false }),
      () => undefined,
      true,
      () => "C:\\dsh-yawn",
      () => "windows",
    );
    const prompt = sandboxEnvironmentPrompt("windows", true);
    expect(textOf(systemPrompt.sections[0])).toBe(prompt);
    expect(prompt).toContain("Windows PowerShell");
    expect(prompt).toContain(".agents/setup.ps1");
    expect(systemPrompt.variables.get("artifacts")?.({})).toBe(
      "C:\\dsh-yawn\\artifacts",
    );
    expect(systemPrompt.variables.get("workspace_retention")?.({})).toContain(
      "`.agents/setup.ps1`",
    );
    expect(sandboxEnvironmentPrompt("windows", false)).toContain(
      "Windows PowerShell",
    );
  });

  it("references the workspace variables from the section text", () => {
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("{{cwd}}");
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("{{workspace_retention}}");
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("{{artifacts}}");
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("{{preview}}");
  });

  it("carries the GUI paragraph's still-true this-page mapping", () => {
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain('"this page"');
  });

  it("tells the model how to install tools, and that sudo is available", () => {
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("passwordless sudo");
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("outside $HOME");
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("mise use -g");
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("uv tool install");
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("npm install -g");
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("{{tool_retention}}");
  });

  it("states the wake rule according to what the backend keeps", () => {
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("{{workspace_retention}}");
    const retention = (capabilities: BackendCapabilities | undefined) => {
      const systemPrompt = makeSystemPromptStub();
      installSandboxContext(
        systemPrompt,
        () => "/workspace/repository",
        () => capabilities,
        () => undefined,
      );
      return systemPrompt.variables.get("workspace_retention")?.({});
    };
    expect(retention(undefined)).toContain("`.agents/setup`");
    expect(retention(undefined)).toContain("may replace this machine");
    expect(retention({ supportsHibernate: false })).toContain(
      "Git work and the artifacts folder",
    );
    expect(retention({ supportsHibernate: false })).toContain("do not survive");
    expect(
      retention({ supportsHibernate: true, wakeKeepsFilesystem: true }),
    ).toContain("keeps this machine's files");
    expect(
      retention({ supportsHibernate: true, wakeKeepsFilesystem: false }),
    ).toContain("under /workspace");
  });

  it("tells the model what this backend keeps across a sleep", () => {
    const retention = (capabilities: BackendCapabilities | undefined) => {
      const systemPrompt = makeSystemPromptStub();
      installSandboxContext(
        systemPrompt,
        () => "/workspace/repository",
        () => capabilities,
        () => undefined,
      );
      return systemPrompt.variables.get("tool_retention")?.({});
    };
    expect(retention(undefined)).toContain("may not keep");
    expect(retention({ supportsHibernate: false })).toContain("does not keep");
    expect(
      retention({ supportsHibernate: true, wakeKeepsFilesystem: true }),
    ).toContain("comes back with its files");
    expect(
      retention({ supportsHibernate: true, wakeKeepsFilesystem: false }),
    ).toContain("come back with the new machine");
  });

  it("sends output that must outlive the sandbox to the artifacts folder", () => {
    expect(SANDBOX_ENVIRONMENT_PROMPT).toContain("always comes back");
  });

  it("describes a session without a repository without naming a checkout", () => {
    const install = (capabilities: BackendCapabilities | undefined) => {
      const systemPrompt = makeSystemPromptStub();
      installSandboxContext(
        systemPrompt,
        () => "/workspace/repository",
        () => capabilities,
        () => undefined,
        false,
      );
      return systemPrompt;
    };
    expect(install(undefined).sections).toHaveLength(1);
    expect(textOf(install(undefined).sections[0])).toBe(
      NO_REPOSITORY_ENVIRONMENT_PROMPT,
    );
    expect(NO_REPOSITORY_ENVIRONMENT_PROMPT).not.toMatch(
      /repository|checkout is mounted|\.agents\/setup/,
    );
    expect(NO_REPOSITORY_ENVIRONMENT_PROMPT).toContain("started empty");
    expect(NO_REPOSITORY_ENVIRONMENT_PROMPT).toContain("always comes back");

    const retention = (capabilities: BackendCapabilities | undefined) =>
      install(capabilities).variables.get("workdir_retention")?.({});
    expect(retention(undefined)).toContain("may not keep");
    expect(retention({ supportsHibernate: false })).toBe(
      "A sleep replaces this machine and does not keep your working directory.",
    );
    expect(
      retention({ supportsHibernate: true, wakeKeepsFilesystem: true }),
    ).toContain("comes back with its files");
    expect(
      retention({ supportsHibernate: true, wakeKeepsFilesystem: false }),
    ).toContain("your working directory included");
  });

  it("uses macOS instructions for a macOS profile", () => {
    const systemPrompt = makeSystemPromptStub();
    installSandboxContext(
      systemPrompt,
      () => "/tmp/dsh-yawn/repository",
      () => ({ supportsHibernate: false }),
      () => undefined,
      true,
      () => "/tmp/dsh-yawn",
      () => "macos",
    );
    const text = textOf(systemPrompt.sections[0]) ?? "";
    expect(text).toBe(sandboxEnvironmentPrompt("macos", true));
    expect(text).toContain("natively on macOS");
    expect(text).not.toContain("The sandbox user has passwordless sudo");
    expect(text).not.toContain("mise use -g");
    expect(text).toContain("`.agents/setup`");
    expect(systemPrompt.variables.get("workspace_retention")?.({})).toContain(
      "`.agents/setup`",
    );
    expect(systemPrompt.variables.get("cwd")?.({})).toBe(
      "/tmp/dsh-yawn/repository",
    );
    expect(systemPrompt.variables.get("artifacts")?.({})).toBe(
      "/tmp/dsh-yawn/artifacts",
    );
  });

  it("uses macOS Scratch instructions without claiming a repository", () => {
    const systemPrompt = makeSystemPromptStub();
    installSandboxContext(
      systemPrompt,
      () => "/tmp/dsh-yawn/repository",
      () => ({ supportsHibernate: false }),
      () => undefined,
      false,
      () => "/tmp/dsh-yawn",
      () => "macos",
    );
    const text = textOf(systemPrompt.sections[0]) ?? "";
    expect(text).toBe(sandboxEnvironmentPrompt("macos", false));
    expect(text).toContain("natively on macOS");
    expect(text).not.toMatch(/repository|checkout is mounted|\.agents\/setup/);
    expect(text).toContain("started empty");
  });
});

describe("against the pinned dsh-system-prompt service", () => {
  it("resolves the sandbox variables in a real assembly", async () => {
    const ctx = new Context();
    const systemPrompt = new SystemPrompt(ctx, {
      personaPrefix: createVolatile(""),
      personaSuffix: createVolatile(""),
      includeHarnessIdentity: false,
      includeRuntimeContext: false,
    });
    installSandboxContext(
      systemPrompt,
      () => "/workspace/repository",
      () => ({ supportsHibernate: false }),
      () => "https://sandbox-one-pPORT.sandbox.example.com/",
    );

    const assembly = await systemPrompt.assemble({});
    const rendered = renderPrompt(assembly);
    expect(rendered).toContain("/workspace/artifacts");
    expect(rendered).toContain(
      "HTTP servers you leave running on a sandbox port are served to the user's browser at https://sandbox-one-pPORT.sandbox.example.com/",
    );
    expect(rendered).toContain(
      "A sleep does not keep them, so reinstall what you need.",
    );
  });
});
