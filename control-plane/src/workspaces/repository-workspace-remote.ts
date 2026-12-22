import type {
  InvocationDescriptor,
  RemoteResult,
} from "@deepseek-ai/dsh-typert-protocol";

import { describeRemote, stringSchema } from "../core/typert.js";

/** The namespace map declaration lives in remote-contributions.ts. */
export interface RepositoryWorkspaceRemote {
  createRepositoryWorkspace(
    repositoryUrl: string,
  ): Promise<RemoteResult<string>>;
}

export const repositoryWorkspaceDescriptors: InvocationDescriptor[] = [
  describeRemote("createRepositoryWorkspace", ["repositoryUrl"], stringSchema),
];
