import { readFile, realpath } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";

import { Code, ConnectError } from "@connectrpc/connect";
import type { Context } from "@deepseek-ai/cordis";
import type { GenerateOptions, StreamChunk } from "@deepseek-ai/dsh-llm";
import {
  FileSystem,
  FsError,
  FsTargetKey,
  FsVersion,
  type FsDeleteOutcome,
  type FsDirEntry,
  type FsEditOutcome,
  type FsEditRequest,
  type FsInfo,
  type FsMoveOutcome,
  type FsPathInfo,
  type FsTarget,
  type FsWriteIntent,
  type FsWriteOutcome,
} from "@deepseek-ai/dsh-fs";
import { applyHunks, type PatchHunk } from "@deepseek-ai/dsh-fs-patch";

import {
  AttachmentCopies,
  collectFileAttachments,
  type FileAttachmentRef,
} from "./attachment-copies.js";
import type { RunnerClient } from "../core/runner-client.js";
import { sandboxPathOps } from "../core/sandbox-paths.js";
import { SandboxNotStartedError, type SandboxPlatform } from "../core/types.js";
import { FileType } from "../gen/dsh/yawn/v1/runner_pb.js";
import { pathInSandbox } from "./sandbox-path.js";

const textDecoder = new TextDecoder("utf-8", { fatal: true });
const MAX_TEXT_BYTES = 64 * 1024 * 1024;

export class SandboxFileSystem extends FileSystem {
  static inject = ["sandboxManager", "agents"];

  private readonly attachmentCopies: AttachmentCopies;

  constructor(ctx: Context) {
    super(ctx);
    this.attachmentCopies = new AttachmentCopies({
      workspace: () => ctx.sandboxManager.workspace,
      sessionKey: () => ctx.sandboxManager.rootSessionIdForCurrentAgent(),
      client: () => ctx.sandboxManager.clientForCurrentAgent(),
      hostPath: (ref) => attachmentsOf(ctx)?.fileHostPath(ref),
      platform: () => {
        const agent = ctx.agents.currentInitiator();
        return agent === undefined
          ? "linux"
          : ctx.sandboxManager.platformForAgent(agent);
      },
      readBytes: (hostPath, signal) =>
        readFile(hostPath, signal === undefined ? {} : { signal }),
      warn: (message) =>
        ctx.logger("sandbox").warn(`attachment copy: ${message}`),
    });
    ctx.on("llm/stream", (options, next) =>
      this.copyAttachmentsThenStream(options, next),
    );
  }

  private platform(): SandboxPlatform {
    const initiator = this.ctx.agents.currentInitiator();
    return initiator === undefined
      ? "linux"
      : this.ctx.sandboxManager.platformForAgent(initiator);
  }

  async resolve(
    path: string,
    options?: { cwd?: string; signal?: AbortSignal },
  ): Promise<FsTarget> {
    if (path.trim().length === 0) {
      throw new FsError("file path must not be empty", "FS_NOT_FOUND");
    }
    const initiator = this.ctx.agents.currentInitiator();
    if (initiator === undefined) {
      // dsh canonicalizes a new Session's header cwd before any Agent exists
      // (SessionController.createAgent -> canonical -> fs.resolve). There is no
      // sandbox to reach yet, and the header must keep the host anchor, so this
      // one call runs in the host world. Reads and later resolves still need an
      // initiator; only the pre-Agent canonicalization takes this branch.
      return this.resolveHostPath(path, options);
    }
    const sessionWorkspace = initiator.session.header.cwd;
    const platform = this.platform();
    const client = await this.runner(options?.signal);
    // A queued release can replace the sandbox before the runner answers;
    // resolve the workspace against the runner this request actually got.
    const sandboxWorkspace = this.ctx.sandboxManager.workspace;
    try {
      const result = await client.resolvePath(
        {
          path: pathInSandbox(
            path,
            sessionWorkspace,
            sandboxWorkspace,
            platform,
          ),
          cwd: pathInSandbox(
            options?.cwd ?? sandboxWorkspace,
            sessionWorkspace,
            sandboxWorkspace,
            platform,
          ),
        },
        signalOptions(options?.signal),
      );
      return {
        targetKey: FsTargetKey(result.canonicalPath),
        displayPath: result.displayPath,
      };
    } catch (error) {
      throw mapFileError(error, "resolve", path, options?.signal);
    }
  }

  /**
   * Canonicalize a path in the host world for the pre-Agent session-creation
   * call. The path does not have to exist yet: a missing directory keeps its
   * absolute spelling, because the Session header records what the caller
   * chose and the sandbox maps that anchor later.
   */
  private async resolveHostPath(
    path: string,
    options?: { cwd?: string; signal?: AbortSignal },
  ): Promise<FsTarget> {
    const cwd = options?.cwd ?? process.cwd();
    const absolute = resolvePath(cwd, path);
    options?.signal?.throwIfAborted();
    let canonical: string;
    try {
      canonical = await realpath(absolute);
    } catch {
      canonical = absolute;
    }
    options?.signal?.throwIfAborted();
    return {
      targetKey: FsTargetKey(canonical),
      displayPath: canonical,
    };
  }

  processPath(target: FsTarget): string {
    return String(target.targetKey);
  }

  fileUrl(target: FsTarget): string {
    return pathToFileURL(this.processPath(target)).href;
  }

  /**
   * Map a host attachment path to the copy this request already placed in the
   * sandbox. Synchronous by contract and called during request assembly, so
   * it never does I/O and never throws; an unknown path stays unmapped and
   * the model keeps dsh's placeholder for it.
   */
  processPathFromHostPath(hostPath: string): string | undefined {
    return this.attachmentCopies.lookup(hostPath);
  }

  contains(parent: FsTarget, child: FsTarget): boolean {
    const paths = sandboxPathOps(this.platform());
    const relative = paths.relative(
      this.processPath(parent),
      this.processPath(child),
    );
    return (
      relative === "" ||
      (relative !== ".." &&
        !relative.startsWith(`..${paths.sep}`) &&
        !paths.isAbsolute(relative))
    );
  }

  async stat(
    target: FsTarget,
    signal?: AbortSignal,
  ): Promise<FsInfo | undefined> {
    const client = await this.runner(signal);
    return this.fileCall("stat", target.displayPath, signal, async () => {
      const result = await client.stat(
        { path: this.processPath(target), followSymlinks: true },
        signalOptions(signal),
      );
      if (!result.exists) {
        return undefined;
      }
      return entryInfo(result, fsType(result.type));
    });
  }

  async lstat(
    path: string,
    options?: { cwd?: string },
    signal?: AbortSignal,
  ): Promise<FsPathInfo | undefined> {
    const target = await this.resolve(path, {
      ...options,
      ...(signal === undefined ? {} : { signal }),
    });
    const client = await this.runner(signal);
    return this.fileCall("lstat", target.displayPath, signal, async () => {
      const result = await client.stat(
        { path: target.displayPath, followSymlinks: false },
        signalOptions(signal),
      );
      if (!result.exists) {
        return undefined;
      }
      return entryInfo(result, pathType(result.type));
    });
  }

  async readText(target: FsTarget, signal?: AbortSignal): Promise<string> {
    const bytes = await this.readBytes(target, signal, MAX_TEXT_BYTES);
    return decodeText(bytes, target.displayPath);
  }

  async streamText(
    target: FsTarget,
    signal?: AbortSignal,
  ): Promise<AsyncIterable<string>> {
    const text = await this.readText(target, signal);
    return {
      async *[Symbol.asyncIterator]() {
        yield text;
      },
    };
  }

  async readBytes(
    target: FsTarget,
    signal: AbortSignal | undefined,
    maxBytes: number,
  ): Promise<Uint8Array> {
    const client = await this.runner(signal);
    return this.fileCall("read", target.displayPath, signal, async () => {
      const result = await client.readFile(
        { path: this.processPath(target), maxBytes: BigInt(maxBytes) },
        signalOptions(signal),
      );
      return result.content;
    });
  }

  async readByteRange(
    target: FsTarget,
    range: { offset: number; length: number },
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const client = await this.runner(signal);
    return this.fileCall("read", target.displayPath, signal, async () => {
      const result = await client.readFileRange(
        {
          path: this.processPath(target),
          offset: BigInt(range.offset),
          length: BigInt(range.length),
        },
        signalOptions(signal),
      );
      return result.content;
    });
  }

  async listDir(target: FsTarget, signal?: AbortSignal): Promise<FsDirEntry[]> {
    const client = await this.runner(signal);
    return this.fileCall("list", target.displayPath, signal, async () => {
      const result = await client.list(
        this.processPath(target),
        signalOptions(signal),
      );
      return result.entries.map((entry) => ({
        name: entry.name,
        type: fsType(entry.type),
        target: {
          targetKey: FsTargetKey(entry.canonicalPath),
          displayPath: sandboxPathOps(this.platform()).join(
            target.displayPath,
            entry.name,
          ),
        },
        version: FsVersion(entry.version),
        ...(entry.type === FileType.REGULAR
          ? { size: safeNumber(entry.size) }
          : {}),
      }));
    });
  }

  async writeText(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
  ): Promise<FsWriteOutcome> {
    return this.writeTextWithMode(target, content, expected, signal);
  }

  private async writeTextWithMode(
    target: FsTarget,
    content: string,
    expected?: FsWriteIntent,
    signal?: AbortSignal,
    mode?: number,
  ): Promise<FsWriteOutcome> {
    const client = await this.runner(signal);
    return this.fileCall("write", target.displayPath, signal, async () => {
      const result = await client.writeFile(
        {
          path: this.processPath(target),
          content: new TextEncoder().encode(content),
          guard:
            expected?.kind === "createIfAbsent"
              ? { case: "createIfAbsent", value: true }
              : expected?.kind === "replaceIfVersion"
                ? { case: "expectedVersion", value: String(expected.version) }
                : { case: undefined },
          mode: mode ?? 0,
        },
        signalOptions(signal),
      );
      return {
        operation: result.created ? "create" : "update",
        version: FsVersion(result.version),
        before: result.hadBefore
          ? normalizeLineEndings(decodeText(result.before, target.displayPath))
          : null,
        after: normalizeLineEndings(content),
      };
    });
  }

  async editText(
    target: FsTarget,
    edit: FsEditRequest,
    expected?: { version: ReturnType<typeof FsVersion> },
    signal?: AbortSignal,
  ): Promise<FsEditOutcome> {
    if (edit.oldString.length === 0) {
      throw new FsError("old_string must not be empty", "FS_EDIT_NOT_FOUND");
    }
    const client = await this.runner(signal);
    return this.fileCall("edit", target.displayPath, signal, async () => {
      const result = await client.editFile(
        {
          path: this.processPath(target),
          oldString: edit.oldString,
          newString: edit.newString,
          replaceAll: edit.replaceAll,
          expectedVersion:
            expected === undefined ? "" : String(expected.version),
        },
        signalOptions(signal),
      );
      return {
        version: FsVersion(result.version),
        before: normalizeLineEndings(
          decodeText(result.before, target.displayPath),
        ),
        after: normalizeLineEndings(
          decodeText(result.after, target.displayPath),
        ),
      };
    });
  }

  async patchText(
    target: FsTarget,
    hunks: readonly PatchHunk[],
    expected?: { version: ReturnType<typeof FsVersion> },
    signal?: AbortSignal,
  ): Promise<FsEditOutcome> {
    const original = await this.readText(target, signal);
    const before = normalizeLineEndings(original);
    const after = applyPatchHunks(target, before, hunks);
    const content = restoreLineEndings(after, detectLineEndings(original));
    const written = await this.writeText(
      target,
      content,
      expected === undefined
        ? undefined
        : { kind: "replaceIfVersion", version: expected.version },
      signal,
    );
    return {
      version: written.version,
      before,
      after,
    };
  }

  async deleteFile(
    target: FsTarget,
    expected?: { version: ReturnType<typeof FsVersion> },
    signal?: AbortSignal,
  ): Promise<FsDeleteOutcome> {
    const before = await this.readTextForDiff(target, signal);
    await this.removeFile(target, expected, signal);
    return { before };
  }

  /**
   * Remove one file without reading a diff basis first. A move already holds
   * the source text, so reading it again would transfer the file twice.
   */
  private async removeFile(
    target: FsTarget,
    expected?: { version: ReturnType<typeof FsVersion> },
    signal?: AbortSignal,
  ): Promise<void> {
    const client = await this.runner(signal);
    await this.fileCall("delete", target.displayPath, signal, async () => {
      await client.deleteFile(
        {
          path: this.processPath(target),
          expectedVersion:
            expected === undefined ? "" : String(expected.version),
        },
        signalOptions(signal),
      );
    });
  }

  async moveFile(
    source: FsTarget,
    destination: FsTarget,
    options: {
      hunks?: readonly PatchHunk[];
      expectedSource?: { version: ReturnType<typeof FsVersion> };
      expectedDestination?: FsWriteIntent;
    },
    signal?: AbortSignal,
  ): Promise<FsMoveOutcome> {
    if (this.processPath(source) === this.processPath(destination)) {
      throw new FsError(
        `cannot move "${source.displayPath}" to itself`,
        "FS_SAME_TARGET",
      );
    }
    const sourceInfo = await this.runnerStat(source, signal);
    if (sourceInfo === undefined) {
      throw staleMoveError(source);
    }
    if (
      options.expectedSource !== undefined &&
      sourceInfo.version !== String(options.expectedSource.version)
    ) {
      throw staleMoveError(source);
    }
    const original = await this.readText(source, signal);
    const sourceBefore = normalizeLineEndings(original);
    const after =
      options.hunks === undefined
        ? sourceBefore
        : applyPatchHunks(source, sourceBefore, options.hunks);
    const content =
      options.hunks === undefined
        ? original
        : restoreLineEndings(after, detectLineEndings(original));
    const destinationOutcome = await this.writeTextWithMode(
      destination,
      content,
      options.expectedDestination,
      signal,
      sourceInfo.mode,
    );
    try {
      await this.removeFile(
        source,
        options.expectedSource ?? { version: FsVersion(sourceInfo.version) },
        signal,
      );
    } catch (error) {
      if (signal?.aborted === true) {
        throw error;
      }
      const failure =
        error instanceof FsError
          ? error
          : mapFileError(error, "move", source.displayPath, signal);
      return {
        sourceBefore,
        destination: destinationOutcome,
        sourceDeleted: false,
        sourceFailure: { code: failure.code, message: failure.message },
      };
    }
    return {
      sourceBefore,
      destination: destinationOutcome,
      sourceDeleted: true,
    };
  }

  /**
   * The session's runner. Resolving it provisions, wakes, or reattaches the
   * sandbox and runs the repository's setup, so it can fail for reasons about
   * the sandbox rather than the path a caller asked for. Every method acquires
   * the runner before it starts mapping a file RPC's error, so a sandbox
   * failure keeps its own message instead of becoming "cannot read <path>".
   * The failure is still a typed `FsError`: tools and transport validators
   * key their behavior off that type and its code.
   */
  private async runner(signal?: AbortSignal): Promise<RunnerClient> {
    try {
      return await this.ctx.sandboxManager.clientForCurrentAgent();
    } catch (error) {
      if (signal?.aborted === true) {
        throw new FsError("sandbox access aborted", "FS_ABORTED", {
          cause: error,
        });
      }
      if (error instanceof SandboxNotStartedError) {
        // A session that has not started a sandbox is a normal state with an
        // instruction for the user, not an outage.
        throw new FsError(error.message, "FS_IO_ERROR", { cause: error });
      }
      throw new FsError("the session's sandbox is unavailable", "FS_IO_ERROR", {
        cause: error,
      });
    }
  }

  /** Stat a target directly, including the permission bits a move carries. */
  private async runnerStat(
    target: FsTarget,
    signal?: AbortSignal,
  ): Promise<{ version: string; mode: number } | undefined> {
    const client = await this.runner(signal);
    return this.fileCall("stat", target.displayPath, signal, async () => {
      const result = await client.stat(
        { path: this.processPath(target), followSymlinks: true },
        signalOptions(signal),
      );
      return result.exists
        ? { version: result.version, mode: result.mode }
        : undefined;
    });
  }

  private async fileCall<T>(
    operation: string,
    path: string,
    signal: AbortSignal | undefined,
    call: () => Promise<T>,
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      throw mapFileError(error, operation, path, signal);
    }
  }

  /**
   * Read a text basis for a removal diff. Binary, oversized, or unreadable
   * content has no basis, matching the local provider; cancellation still
   * propagates.
   */
  private async readTextForDiff(
    target: FsTarget,
    signal?: AbortSignal,
  ): Promise<string | null> {
    try {
      return normalizeLineEndings(await this.readText(target, signal));
    } catch (error) {
      if (
        error instanceof FsError &&
        (error.code === "FS_NOT_TEXT" ||
          error.code === "FS_TOO_LARGE" ||
          error.code === "FS_PERMISSION_DENIED")
      ) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Copy the request's attachments into the sandbox before request assembly
   * resolves their handle text. A preset without file tools never reads the
   * copy, so its requests skip this and keep dsh's unmapped handle rather than
   * start a sandbox for the copy. The generator defers the copy to first
   * iteration, which still runs before `next()` and so before the projection
   * that asks `processPathFromHostPath` for each reference.
   */
  private async *copyAttachmentsThenStream(
    options: GenerateOptions,
    next: () => AsyncIterable<StreamChunk>,
  ): AsyncGenerator<StreamChunk> {
    const agent = this.ctx.agents.currentInitiator();
    if (agent === undefined || this.ctx.sandboxManager.needsSandbox(agent)) {
      await this.attachmentCopies.ensure(
        collectFileAttachments(options.messages),
        options.signal,
      );
    }
    yield* next();
  }
}

/** The attachment fields this module reads; dsh owns the service surface. */
interface AttachmentsLookup {
  fileHostPath(ref: FileAttachmentRef): string | undefined;
}

function attachmentsOf(ctx: Context): AttachmentsLookup | undefined {
  return ctx.get("attachments");
}

function mapFileError(
  error: unknown,
  operation: string,
  path: string,
  signal?: AbortSignal,
): FsError {
  if (error instanceof FsError) {
    return error;
  }
  if (signal?.aborted === true) {
    return new FsError(`${operation} aborted`, "FS_ABORTED", { cause: error });
  }
  const connect = ConnectError.from(error);
  const message = connect.rawMessage.toLowerCase();
  let code: ConstructorParameters<typeof FsError>[1] = "FS_IO_ERROR";
  if (connect.code === Code.NotFound) {
    code = message.includes("old_string")
      ? "FS_EDIT_NOT_FOUND"
      : "FS_NOT_FOUND";
  } else if (connect.code === Code.PermissionDenied) {
    code = "FS_PERMISSION_DENIED";
  } else if (connect.code === Code.ResourceExhausted) {
    code = "FS_TOO_LARGE";
  } else if (connect.code === Code.AlreadyExists) {
    code = "FS_NOT_OBSERVED";
  } else if (connect.code === Code.FailedPrecondition) {
    code = message.includes("ambiguous")
      ? "FS_AMBIGUOUS_EDIT"
      : "FS_STALE_VERSION";
  } else if (connect.code === Code.Canceled) {
    code = "FS_ABORTED";
  }
  return new FsError(
    `cannot ${operation} "${path}": ${connect.rawMessage}`,
    code,
    { cause: error },
  );
}

function applyPatchHunks(
  target: FsTarget,
  before: string,
  hunks: readonly PatchHunk[],
): string {
  const result = applyHunks(before, hunks);
  if (!result.ok) {
    throw new FsError(
      `cannot patch "${target.displayPath}": hunk at patch line ` +
        `${result.failure.hunkLineNumber} (${result.failure.stage}) does not match`,
      "FS_PATCH_MISMATCH",
    );
  }
  return result.after;
}

function detectLineEndings(value: string): "LF" | "CRLF" {
  const sample = value.slice(0, 4096);
  const crlf = sample.split("\r\n").length - 1;
  const lf = sample.split("\n").length - 1 - crlf;
  return crlf > lf ? "CRLF" : "LF";
}

function restoreLineEndings(value: string, lineEndings: "LF" | "CRLF"): string {
  return lineEndings === "LF"
    ? value
    : normalizeLineEndings(value).split("\n").join("\r\n");
}

function decodeText(bytes: Uint8Array, path: string): string {
  if (bytes.subarray(0, 8192).includes(0)) {
    throw new FsError(`cannot read "${path}": binary file`, "FS_NOT_TEXT");
  }
  try {
    return textDecoder.decode(bytes);
  } catch (error) {
    throw new FsError(`cannot read "${path}": invalid UTF-8`, "FS_NOT_TEXT", {
      cause: error,
    });
  }
}

function fsType(type: FileType): "file" | "directory" | "other" {
  if (type === FileType.REGULAR) {
    return "file";
  }
  if (type === FileType.DIRECTORY) {
    return "directory";
  }
  return "other";
}

function entryInfo<T extends FsPathInfo["type"]>(
  result: { version: string; type: FileType; size: bigint },
  type: T,
): { version: ReturnType<typeof FsVersion>; type: T; size?: number } {
  return {
    version: FsVersion(result.version),
    type,
    ...(result.type === FileType.REGULAR
      ? { size: safeNumber(result.size) }
      : {}),
  };
}

function staleMoveError(source: FsTarget): FsError {
  return new FsError(
    `cannot move "${source.displayPath}": file changed since it was read`,
    "FS_STALE_VERSION",
  );
}

function pathType(type: FileType): "file" | "directory" | "symlink" | "other" {
  if (type === FileType.SYMLINK) {
    return "symlink";
  }
  return fsType(type);
}

function normalizeLineEndings(value: string): string {
  return value.replaceAll("\r\n", "\n");
}

function signalOptions(signal?: AbortSignal): { signal?: AbortSignal } {
  return signal === undefined ? {} : { signal };
}

function safeNumber(value: bigint): number {
  return Number(
    value > BigInt(Number.MAX_SAFE_INTEGER)
      ? BigInt(Number.MAX_SAFE_INTEGER)
      : value,
  );
}

export default SandboxFileSystem;
