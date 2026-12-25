import type {
  InvocationDescriptor,
  RemoteResult,
  TypertSchema,
} from "@deepseek-ai/dsh-typert-protocol";

import { describeRemote } from "../core/typert.js";
import { isRecord, isStringRecord } from "../core/validation.js";

/** One profile as the Sandboxes page shows it. */
export interface SandboxProfileOptionView {
  name: string;
  backend: string;
  /** Scalar fields, for the summary and the profile form. */
  fields: Record<string, string>;
  /** The deployment configures it; the page cannot edit or remove it. */
  locked: boolean;
  /** The idle delay this profile applies: its own, else the top-level one. */
  idleMs: number;
  /**
   * The ready timeout this profile applies, for backends that wait for a
   * sandbox; absent for Docker and for a profile the host could not apply.
   */
  readyTimeoutMs?: number;
}

/**
 * The Sandboxes page's whole read model: the deployment's settings combined
 * with the page's own edits, so the page never merges the two itself.
 */
export interface SandboxSettingsView {
  profiles: SandboxProfileOptionView[];
  /** The effective default profile, deployment and page values considered. */
  defaultProfile?: string;
  idleMs: number;
  expiresAfterMs: number;
  /** The top-level ready timeout; absent leaves each backend its default. */
  readyTimeoutMs?: number;
  /** Port the host listens on for runner tunnels, for the form's default URL. */
  tunnelPort: number;
  /** Whether the page overrides each scalar; a reset returns to the base. */
  overridden: {
    defaultProfile: boolean;
    idleMs: boolean;
    expiresAfterMs: boolean;
    readyTimeoutMs: boolean;
  };
  /** The settings revision a write must carry. */
  revision: number;
  /** Whether the profile accepts settings-form writes. */
  writable: boolean;
}

/** The namespace map declaration lives in remote-contributions.ts. */
export interface SandboxSettingsRemote {
  getSandboxSettings(): Promise<RemoteResult<SandboxSettingsView>>;
}

const viewSchema: TypertSchema<SandboxSettingsView> = {
  parse(value: unknown): SandboxSettingsView {
    if (
      !isRecord(value) ||
      !Array.isArray(value.profiles) ||
      value.profiles.some((profile) => !isProfile(profile)) ||
      (value.defaultProfile !== undefined &&
        typeof value.defaultProfile !== "string") ||
      typeof value.idleMs !== "number" ||
      typeof value.expiresAfterMs !== "number" ||
      (value.readyTimeoutMs !== undefined &&
        typeof value.readyTimeoutMs !== "number") ||
      typeof value.tunnelPort !== "number" ||
      !isOverridden(value.overridden) ||
      typeof value.revision !== "number" ||
      typeof value.writable !== "boolean"
    ) {
      throw new TypeError("expected sandbox settings");
    }
    return value as unknown as SandboxSettingsView;
  },
};

function isProfile(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    typeof value.backend === "string" &&
    isStringRecord(value.fields) &&
    typeof value.locked === "boolean" &&
    typeof value.idleMs === "number" &&
    (value.readyTimeoutMs === undefined ||
      typeof value.readyTimeoutMs === "number")
  );
}

function isOverridden(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.defaultProfile === "boolean" &&
    typeof value.idleMs === "boolean" &&
    typeof value.expiresAfterMs === "boolean" &&
    typeof value.readyTimeoutMs === "boolean"
  );
}

export const sandboxSettingsDescriptors: InvocationDescriptor[] = [
  describeRemote("getSandboxSettings", [], viewSchema),
];
