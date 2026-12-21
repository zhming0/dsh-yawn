import type {
  InvocationDescriptor,
  RemoteResult,
  TypertSchema,
} from "@deepseek-ai/dsh-typert-protocol";

import { describeRemote } from "../core/typert.js";
import { isRecord, isStringArray } from "../core/validation.js";
import { isGitHostCredential, type GitHostCredential } from "./git-hosts.js";

export interface SecretWorkspaceView {
  repositoryUrl: string;
  title: string;
  names: string[];
}

/** One name list per scope plus the explicit Git host table; no values. */
export interface SecretSettingsView {
  global: string[];
  workspaces: SecretWorkspaceView[];
  gitHosts: GitHostCredential[];
}

/**
 * Browser CRUD surface for the broker's secrets and Git host table. Values
 * flow browser→host only; every method answers with names and host rows, never
 * a value. The namespace map declaration lives in remote-contributions.ts.
 */
export interface SandboxSecretsRemote {
  getSecrets(): Promise<RemoteResult<SecretSettingsView>>;
  setGlobalSecret(
    name: string,
    value: string,
  ): Promise<RemoteResult<SecretSettingsView>>;
  setWorkspaceSecret(
    repositoryUrl: string,
    name: string,
    value: string,
  ): Promise<RemoteResult<SecretSettingsView>>;
  deleteGlobalSecret(name: string): Promise<RemoteResult<SecretSettingsView>>;
  deleteWorkspaceSecret(
    repositoryUrl: string,
    name: string,
  ): Promise<RemoteResult<SecretSettingsView>>;
  setGitHost(
    host: string,
    username: string,
    secret: string,
  ): Promise<RemoteResult<SecretSettingsView>>;
  deleteGitHost(host: string): Promise<RemoteResult<SecretSettingsView>>;
}

const settingsSchema: TypertSchema<SecretSettingsView> = {
  parse(value: unknown): SecretSettingsView {
    if (
      !isRecord(value) ||
      !isStringArray(value.global) ||
      !Array.isArray(value.workspaces) ||
      !value.workspaces.every(isWorkspaceView) ||
      !Array.isArray(value.gitHosts) ||
      !value.gitHosts.every((entry) => isGitHostCredential(entry))
    ) {
      throw new TypeError("expected a secret settings view");
    }
    return value as unknown as SecretSettingsView;
  },
};

function isWorkspaceView(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.repositoryUrl === "string" &&
    typeof value.title === "string" &&
    isStringArray(value.names)
  );
}

export const sandboxSecretsDescriptors: InvocationDescriptor[] = [
  describeRemote("getSecrets", [], settingsSchema),
  describeRemote("setGlobalSecret", ["name", "value"], settingsSchema),
  describeRemote(
    "setWorkspaceSecret",
    ["repositoryUrl", "name", "value"],
    settingsSchema,
  ),
  describeRemote("deleteGlobalSecret", ["name"], settingsSchema),
  describeRemote(
    "deleteWorkspaceSecret",
    ["repositoryUrl", "name"],
    settingsSchema,
  ),
  describeRemote("setGitHost", ["host", "username", "secret"], settingsSchema),
  describeRemote("deleteGitHost", ["host"], settingsSchema),
];
