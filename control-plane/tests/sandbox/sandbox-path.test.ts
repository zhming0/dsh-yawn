import { describe, expect, it } from "vitest";

import {
  isInsideSandboxWorkspace,
  pathInSandbox,
} from "../../src/sandbox/sandbox-path.js";

describe("sandbox path mapping", () => {
  it("maps dsh workspace paths into the sandbox workspace", () => {
    const sessionWorkspace = "/home/user/project";
    const sandboxWorkspace = "/workspace/repository";

    expect(
      pathInSandbox(sessionWorkspace, sessionWorkspace, sandboxWorkspace),
    ).toBe("/workspace/repository");
    expect(
      pathInSandbox(
        "/home/user/project/packages/api",
        sessionWorkspace,
        sandboxWorkspace,
      ),
    ).toBe("/workspace/repository/packages/api");
    expect(
      pathInSandbox(
        "/workspace/repository/packages/web",
        sessionWorkspace,
        sandboxWorkspace,
      ),
    ).toBe("/workspace/repository/packages/web");
    expect(
      pathInSandbox(
        "/home/user/another-project",
        sessionWorkspace,
        sandboxWorkspace,
      ),
    ).toBe("/home/user/another-project");
    expect(
      pathInSandbox(
        "/home/user/project/../outside",
        sessionWorkspace,
        sandboxWorkspace,
      ),
    ).toBe("/home/user/project/../outside");
    expect(
      pathInSandbox("packages/worker", sessionWorkspace, sandboxWorkspace),
    ).toBe("packages/worker");
  });

  it("maps native Windows sandbox paths with win32 rules", () => {
    const sessionWorkspace = "/home/user/project";
    const sandboxWorkspace = "C:\\dsh-yawn\\repository";

    expect(
      pathInSandbox(
        "/home/user/project/src/main.ts",
        sessionWorkspace,
        sandboxWorkspace,
        "windows",
      ),
    ).toBe("C:\\dsh-yawn\\repository\\src\\main.ts");
    expect(
      pathInSandbox(
        "C:\\dsh-yawn\\repository\\src\\main.ts",
        sessionWorkspace,
        sandboxWorkspace,
        "windows",
      ),
    ).toBe("C:\\dsh-yawn\\repository\\src\\main.ts");
    expect(
      isInsideSandboxWorkspace(
        "c:\\DSH-YAWN\\repository\\src",
        sandboxWorkspace,
        "windows",
      ),
    ).toBe(true);
    expect(
      isInsideSandboxWorkspace(
        "C:\\dsh-yawn\\elsewhere",
        sandboxWorkspace,
        "windows",
      ),
    ).toBe(false);
  });

  it("does not treat every path as inside a root workspace", () => {
    expect(isInsideSandboxWorkspace("/home/user/project", "/")).toBe(false);
    expect(
      pathInSandbox(
        "/home/user/project/packages/api",
        "/home/user/project",
        "/",
      ),
    ).toBe("/packages/api");
  });
});
