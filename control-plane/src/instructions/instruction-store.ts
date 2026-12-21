import { JsonStateFile } from "../core/atomic-file.js";
import { isObject, isRecord } from "../core/validation.js";

export const MAX_INSTRUCTIONS_BYTES = 65_536;

interface InstructionFile {
  version: 1;
  global: string;
  workspaces: Record<string, string>;
}

/** Durable UI-managed instruction layers, kept outside repository checkouts. */
export class InstructionStore {
  private state: InstructionFile = { version: 1, global: "", workspaces: {} };
  private readonly file: JsonStateFile<InstructionFile>;

  constructor(path: string) {
    this.file = new JsonStateFile(path, parseInstructionFile, () => ({
      version: 1,
      global: "",
      workspaces: {},
    }));
  }

  async initialize(): Promise<void> {
    this.state = await this.file.initialize();
  }

  global(): string {
    return this.state.global;
  }

  workspace(repositoryUrl: string): string {
    return this.state.workspaces[repositoryUrl] ?? "";
  }

  async setGlobal(content: string): Promise<void> {
    const normalized = normalizeContent(content);
    for (const workspace of Object.values(this.state.workspaces)) {
      assertWithinLimit(normalized, workspace);
    }
    this.state.global = normalized;
    await this.persist();
  }

  async setWorkspace(repositoryUrl: string, content: string): Promise<void> {
    const normalized = normalizeContent(content);
    assertWithinLimit(this.state.global, normalized);
    if (normalized === "") {
      delete this.state.workspaces[repositoryUrl];
    } else {
      this.state.workspaces[repositoryUrl] = normalized;
    }
    await this.persist();
  }

  private persist(): Promise<void> {
    return this.file.write(this.state);
  }
}

function normalizeContent(content: string): string {
  return content.trim() === "" ? "" : content;
}

function assertWithinLimit(global: string, workspace: string): void {
  if (
    Buffer.byteLength(global) + Buffer.byteLength(workspace) >
    MAX_INSTRUCTIONS_BYTES
  ) {
    throw new Error(
      "global and workspace instructions may total at most 65,536 UTF-8 bytes",
    );
  }
}

function parseInstructionFile(value: unknown): InstructionFile {
  if (
    !isObject(value) ||
    value.version !== 1 ||
    typeof value.global !== "string" ||
    !isRecord(value.workspaces) ||
    !Object.values(value.workspaces).every((entry) => typeof entry === "string")
  ) {
    throw new Error("instruction file has an unsupported format");
  }
  const parsed: InstructionFile = {
    version: 1,
    global: value.global,
    workspaces: value.workspaces as Record<string, string>,
  };
  for (const workspace of Object.values(parsed.workspaces)) {
    assertWithinLimit(parsed.global, workspace);
  }
  return parsed;
}
