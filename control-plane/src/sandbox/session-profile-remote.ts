import type {
  InvocationDescriptor,
  RemoteResult,
  TypertSchema,
} from "@deepseek-ai/dsh-typert-protocol";

export interface SessionProfileOption {
  name: string;
  backend: string;
}

export interface SessionProfileView {
  profiles: SessionProfileOption[];
  selected: string;
  /** True once the session has a sandbox; the profile can no longer change. */
  locked: boolean;
  /**
   * The session's preset mounts no file or shell tool, so no sandbox is ever
   * coming for it and there is no profile to pick. Set by `getSessionProfile`
   * only; absent means false.
   */
  withoutSandbox?: boolean;
  /**
   * The presets that never get a sandbox. Boot-time config, so the chip can
   * hide from the session's recorded preset alone, before its agent is live
   * to ask. Set by `getSessionProfile` only.
   */
  noSandboxPresets?: string[];
}

/** The namespace map declaration lives in remote-contributions.ts. */
export interface SessionProfileRemote {
  getSessionProfile(
    sessionId: string,
  ): Promise<RemoteResult<SessionProfileView>>;
  setSessionProfile(
    sessionId: string,
    profile: string,
  ): Promise<RemoteResult<SessionProfileView>>;
}

const stringSchema: TypertSchema<string> = {
  parse(value: unknown): string {
    if (typeof value !== "string") {
      throw new TypeError("expected a string");
    }
    return value;
  },
};

const viewSchema: TypertSchema<SessionProfileView> = {
  parse(value: unknown): SessionProfileView {
    if (
      typeof value !== "object" ||
      value === null ||
      !("profiles" in value) ||
      !Array.isArray(value.profiles) ||
      value.profiles.some(
        (entry: unknown) =>
          typeof entry !== "object" ||
          entry === null ||
          !("name" in entry) ||
          typeof entry.name !== "string" ||
          !("backend" in entry) ||
          typeof entry.backend !== "string",
      ) ||
      !("selected" in value) ||
      typeof value.selected !== "string" ||
      !("locked" in value) ||
      typeof value.locked !== "boolean" ||
      ("withoutSandbox" in value &&
        typeof value.withoutSandbox !== "boolean") ||
      ("noSandboxPresets" in value &&
        (!Array.isArray(value.noSandboxPresets) ||
          value.noSandboxPresets.some((id) => typeof id !== "string")))
    ) {
      throw new TypeError("expected a session profile view");
    }
    return value as SessionProfileView;
  },
};

function describe(method: string, parameters: string[]): InvocationDescriptor {
  const id = `@zhming0/dsh-yawn#sandboxManager/${method}`;
  return {
    id,
    service: "sandboxManager",
    namespace: "sandboxManager",
    method,
    invocation: { kind: "direct" },
    parameters: parameters.map((name) => ({
      name,
      wire: name,
      source: "json",
      codec: {
        mode: "strict",
        typeSymbol: `${id}:${name}`,
        create: () => stringSchema,
      },
    })),
    result: {
      mode: "strict",
      typeSymbol: `${id}:result`,
      create: () => viewSchema,
    },
  };
}

export const sessionProfileDescriptors: InvocationDescriptor[] = [
  describe("getSessionProfile", ["sessionId"]),
  describe("setSessionProfile", ["sessionId", "profile"]),
];
