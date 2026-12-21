import type {
  InvocationDescriptor,
  RemoteResult,
  TypertSchema,
} from "@deepseek-ai/dsh-typert-protocol";

import { describeRemote } from "../core/typert.js";
import { isRecord } from "../core/validation.js";

export interface InstructionWorkspaceView {
  repositoryUrl: string;
  title: string;
  content: string;
}

export interface InstructionSettingsView {
  global: string;
  workspaces: InstructionWorkspaceView[];
}

/** The namespace map declaration lives in remote-contributions.ts. */
export interface SandboxInstructionsRemote {
  getInstructions(): Promise<RemoteResult<InstructionSettingsView>>;
  setGlobalInstructions(
    content: string,
  ): Promise<RemoteResult<InstructionSettingsView>>;
  setWorkspaceInstructions(
    repositoryUrl: string,
    content: string,
  ): Promise<RemoteResult<InstructionSettingsView>>;
}

const settingsSchema: TypertSchema<InstructionSettingsView> = {
  parse(value: unknown): InstructionSettingsView {
    if (
      !isRecord(value) ||
      typeof value.global !== "string" ||
      !Array.isArray(value.workspaces) ||
      !value.workspaces.every(
        (entry) =>
          isRecord(entry) &&
          typeof entry.repositoryUrl === "string" &&
          typeof entry.title === "string" &&
          typeof entry.content === "string",
      )
    ) {
      throw new TypeError("expected an instruction settings view");
    }
    return value as unknown as InstructionSettingsView;
  },
};

export const sandboxInstructionsDescriptors: InvocationDescriptor[] = [
  describeRemote("getInstructions", [], settingsSchema),
  describeRemote("setGlobalInstructions", ["content"], settingsSchema),
  describeRemote(
    "setWorkspaceInstructions",
    ["repositoryUrl", "content"],
    settingsSchema,
  ),
];
