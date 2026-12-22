import type {
  InvocationDescriptor,
  RemoteResult,
  TypertSchema,
} from "@deepseek-ai/dsh-typert-protocol";

import { describeRemote } from "../core/typert.js";
import { isRecord } from "../core/validation.js";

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

const viewSchema: TypertSchema<SessionProfileView> = {
  parse(value: unknown): SessionProfileView {
    if (
      !isRecord(value) ||
      !Array.isArray(value.profiles) ||
      value.profiles.some(
        (entry) =>
          !isRecord(entry) ||
          typeof entry.name !== "string" ||
          typeof entry.backend !== "string",
      ) ||
      typeof value.selected !== "string" ||
      typeof value.locked !== "boolean" ||
      ("withoutSandbox" in value &&
        typeof value.withoutSandbox !== "boolean") ||
      ("noSandboxPresets" in value &&
        (!Array.isArray(value.noSandboxPresets) ||
          value.noSandboxPresets.some((id) => typeof id !== "string")))
    ) {
      throw new TypeError("expected a session profile view");
    }
    return value as unknown as SessionProfileView;
  },
};

export const sessionProfileDescriptors: InvocationDescriptor[] = [
  describeRemote("getSessionProfile", ["sessionId"], viewSchema),
  describeRemote("setSessionProfile", ["sessionId", "profile"], viewSchema),
];
