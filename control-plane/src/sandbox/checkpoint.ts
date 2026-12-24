import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "../core/errors.js";
import { readIfExists, writeFileAtomic } from "../core/fs.js";
import { sandboxShellArgv } from "../core/sandbox-shell.js";
import type { SandboxPlatform } from "../core/types.js";

import { artifactsDirectory } from "./artifacts.js";
import type { RunnerClient } from "../core/runner-client.js";

/**
 * Where a session's work went when its sandbox could not be kept. A backend
 * without hibernation (Buildkite) loses the whole machine on idle, so the
 * manager commits the working tree inside the sandbox, pulls the commits the
 * repository's remote does not have out as a git bundle, keeps that bundle on
 * the host, and unpacks it into the next sandbox. It also carries the
 * artifacts folder, which lives outside the checkout and so cannot ride the
 * bundle.
 *
 * A session without a repository (the Scratch Workspace) has no Git half: its
 * working directory has no remote to diff against, so carrying it would mean
 * carrying all of it. Only the artifacts folder comes back, and the prompt
 * says so up front.
 */
export interface Checkpoint {
  /**
   * HEAD when the sandbox was released, after the checkpoint commit if any.
   * Absent for a session without a repository.
   */
  commit?: string;
  /** Branch the session had checked out, absent when HEAD was detached. */
  branch?: string;
  /**
   * The artifacts folder was left behind: it was over the transfer cap or its
   * save failed. The Git work still came out, and the restore notice tells the
   * model the folder did not.
   */
  artifactsDropped?: boolean;
}

/**
 * A bundle bigger than this fails the checkpoint and keeps the sandbox up. A
 * bundle holds only the commits the remote lacks, so ordinary sessions stay
 * far below it; the cap bounds host memory and disk for the pathological one.
 */
export const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;

/**
 * An artifacts tar bigger than this is left behind instead of carried. The
 * checkpoint rests on the Git bundle, so oversized media must not hold the
 * sandbox, and the build behind it, open; the restore notice says the folder
 * did not come back.
 */
export const MAX_ARTIFACTS_BYTES = 64 * 1024 * 1024;

const COMMIT_MESSAGE = "dsh: checkpoint before the sandbox is released";

/**
 * Shared by both scripts: is HEAD the commit the save script makes? Matching
 * the fixed author and subject means the restore only ever undoes its own
 * commit, and a save retried after a failure does not stack a second one.
 */
const IS_CHECKPOINT_COMMIT = `is_checkpoint_commit() {
  [ "$(git log -1 --format='%ae %s' 2>/dev/null)" = "dsh@localhost ${COMMIT_MESSAGE}" ]
}`;

/**
 * Runs in the sandbox before it is released. Prints two lines, the current
 * branch (empty when detached) and the resulting HEAD, followed by the bundle
 * bytes. The bundle carries every commit between HEAD and its merge base with
 * the remote's default branch, which a fresh clone always has; it is empty
 * when HEAD is already on the remote. Without a usable `origin/HEAD` the
 * bundle is self-contained. The identity is fixed because the runner image
 * configures none.
 */
export const SAVE_SCRIPT = `set -eu
${IS_CHECKPOINT_COMMIT}
branch=$(git symbolic-ref --quiet --short HEAD || true)
if is_checkpoint_commit; then
  git reset -q HEAD~1
fi
git add --all
if ! git diff --cached --quiet; then
  git -c user.name=dsh -c user.email=dsh@localhost commit -q -m "${COMMIT_MESSAGE}"
fi
head=$(git rev-parse HEAD)
base=$(git merge-base HEAD origin/HEAD 2>/dev/null || true)
printf '%s\\n%s\\n' "$branch" "$head"
if [ -z "$base" ]; then
  git bundle create -q - HEAD
elif [ "$base" != "$head" ]; then
  git bundle create -q - "$base..HEAD"
fi
`;

/**
 * Runs in the sandbox after the Git save. Prints `1` and a tar of the
 * artifacts folder, or `0` when there is nothing to carry. The folder is
 * outside the checkout, so the bundle cannot reach it and this second stream
 * is what makes it survive the checkpoint.
 */
export const SAVE_ARTIFACTS_SCRIPT = `set -eu
artifacts="$DSH_YAWN_ARTIFACTS_DIR"
if [ -d "$artifacts" ] && [ -n "$(ls -A "$artifacts")" ]; then
  printf '1\\n'
  tar -C "$artifacts" -cf - .
else
  printf '0\\n'
fi
`;

/**
 * Runs in the new sandbox after the Git restore, with the tar on stdin. The
 * folder was outside the checkout, so the fresh machine does not have it yet.
 */
export const RESTORE_ARTIFACTS_SCRIPT = `set -eu
mkdir -p "$DSH_YAWN_ARTIFACTS_DIR"
tar -x -C "$DSH_YAWN_ARTIFACTS_DIR"
`;

/**
 * Runs in the new sandbox after setup, with the bundle on stdin. Unpacks the
 * commits, puts the session back on its own branch (or a detached HEAD) at
 * the checkpoint, and turns the checkpoint commit back into uncommitted
 * changes. A commit the bundle did not bring and the clone does not have
 * stops the script before it moves anything.
 */
export const RESTORE_SCRIPT = `set -eu
${IS_CHECKPOINT_COMMIT}
if [ "$DSH_YAWN_CHECKPOINT_HAS_BUNDLE" = 1 ]; then
  git bundle unbundle - >/dev/null
fi
git cat-file -e "$DSH_YAWN_CHECKPOINT_COMMIT^{commit}"
if [ -n "$DSH_YAWN_CHECKPOINT_BRANCH" ]; then
  git checkout -q -B "$DSH_YAWN_CHECKPOINT_BRANCH" "$DSH_YAWN_CHECKPOINT_COMMIT"
  git branch -q --set-upstream-to="origin/$DSH_YAWN_CHECKPOINT_BRANCH" 2>/dev/null || true
else
  git checkout -q --detach "$DSH_YAWN_CHECKPOINT_COMMIT"
fi
if is_checkpoint_commit; then
  git reset -q HEAD~1
fi
`;

const WINDOWS_IS_CHECKPOINT_COMMIT = `function Get-GitProbeOutput {
  param([string[]]$GitArgs)
  $ErrorActionPreference = 'Continue'
  $output = & git @GitArgs 2>$null
  return @{ Code = $LASTEXITCODE; Output = $output }
}
function Test-CheckpointCommit {
  $probe = Get-GitProbeOutput -GitArgs @('log', '-1', '--format=%ae %s')
  return ($probe.Code -eq 0 -and (($probe.Output -join ' ').Trim() -eq 'dsh@localhost ${COMMIT_MESSAGE}'))
}`;

/** PowerShell equivalent of SAVE_SCRIPT for native Windows sandboxes. */
export const WINDOWS_SAVE_SCRIPT = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
${WINDOWS_IS_CHECKPOINT_COMMIT}
$branchProbe = Get-GitProbeOutput -GitArgs @('symbolic-ref', '--quiet', '--short', 'HEAD')
$branch = ''
if ($branchProbe.Code -eq 0 -and $null -ne $branchProbe.Output) { $branch = ($branchProbe.Output -join ' ').Trim() }
if (Test-CheckpointCommit) {
  $null = & git reset -q HEAD~1
  if ($LASTEXITCODE -ne 0) { throw "git reset failed" }
}
$null = & git add --all
if ($LASTEXITCODE -ne 0) { throw "git add failed" }
$null = & git diff --cached --quiet
$diffCode = $LASTEXITCODE
if ($diffCode -eq 1) {
  $null = & git -c user.name=dsh -c user.email=dsh@localhost commit -q -m '${COMMIT_MESSAGE}'
  if ($LASTEXITCODE -ne 0) { throw "git commit failed" }
} elseif ($diffCode -ne 0) {
  throw "git diff failed"
}
$headOutput = & git rev-parse HEAD
if ($LASTEXITCODE -ne 0) { throw "git rev-parse failed" }
$head = ($headOutput -join ' ').Trim()
$baseProbe = Get-GitProbeOutput -GitArgs @('merge-base', 'HEAD', 'origin/HEAD')
$base = ''
if ($baseProbe.Code -eq 0 -and $null -ne $baseProbe.Output) { $base = ($baseProbe.Output -join ' ').Trim() }
$bundle = Join-Path ([IO.Path]::GetTempPath()) ('dsh-yawn-checkpoint-' + [guid]::NewGuid().ToString('N') + '.bundle')
try {
  if ([string]::IsNullOrEmpty($base)) {
    $null = & git bundle create -q $bundle HEAD
    if ($LASTEXITCODE -ne 0) { throw "git bundle failed" }
  } elseif ($base -ne $head) {
    $null = & git bundle create -q $bundle ($base + '..HEAD')
    if ($LASTEXITCODE -ne 0) { throw "git bundle failed" }
  }
  $stdout = [Console]::OpenStandardOutput()
  $newline = [string][char]10
  $header = [Text.Encoding]::UTF8.GetBytes($branch + $newline + $head + $newline)
  $stdout.Write($header, 0, $header.Length)
  if (Test-Path -LiteralPath $bundle) {
    $stream = [IO.File]::OpenRead($bundle)
    try { $stream.CopyTo($stdout) } finally { $stream.Dispose() }
  }
  $stdout.Flush()
} finally {
  if (Test-Path -LiteralPath $bundle) { Remove-Item -LiteralPath $bundle -Force -ErrorAction SilentlyContinue }
}
`;

/** PowerShell equivalent of SAVE_ARTIFACTS_SCRIPT for native Windows. */
export const WINDOWS_SAVE_ARTIFACTS_SCRIPT = `$ErrorActionPreference = 'Stop'
$stdout = [Console]::OpenStandardOutput()
$newline = [string][char]10
$directory = $env:DSH_YAWN_ARTIFACTS_DIR
$nonEmpty = $false
if (Test-Path -LiteralPath $directory -PathType Container) {
  $entry = Get-ChildItem -LiteralPath $directory -Force | Select-Object -First 1
  $nonEmpty = $null -ne $entry
}
if (-not $nonEmpty) {
  $header = [Text.Encoding]::ASCII.GetBytes('0' + $newline)
  $stdout.Write($header, 0, $header.Length)
  $stdout.Flush()
  exit 0
}
$tar = Join-Path ([IO.Path]::GetTempPath()) ('dsh-yawn-artifacts-' + [guid]::NewGuid().ToString('N') + '.tar')
try {
  $null = & tar.exe -C $directory -cf $tar .
  if ($LASTEXITCODE -ne 0) { throw "tar failed" }
  $header = [Text.Encoding]::ASCII.GetBytes('1' + $newline)
  $stdout.Write($header, 0, $header.Length)
  $stream = [IO.File]::OpenRead($tar)
  try { $stream.CopyTo($stdout) } finally { $stream.Dispose() }
  $stdout.Flush()
} finally {
  if (Test-Path -LiteralPath $tar) { Remove-Item -LiteralPath $tar -Force -ErrorAction SilentlyContinue }
}
`;

/** PowerShell equivalent of RESTORE_ARTIFACTS_SCRIPT for native Windows. */
export const WINDOWS_RESTORE_ARTIFACTS_SCRIPT = `$ErrorActionPreference = 'Stop'
$directory = $env:DSH_YAWN_ARTIFACTS_DIR
$null = New-Item -ItemType Directory -Force -Path $directory
$tar = Join-Path ([IO.Path]::GetTempPath()) ('dsh-yawn-artifacts-' + [guid]::NewGuid().ToString('N') + '.tar')
try {
  $stdin = [Console]::OpenStandardInput()
  $stream = [IO.File]::Open($tar, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try { $stdin.CopyTo($stream) } finally { $stream.Dispose() }
  $null = & tar.exe -xf $tar -C $directory
  if ($LASTEXITCODE -ne 0) { throw "tar failed" }
} finally {
  if (Test-Path -LiteralPath $tar) { Remove-Item -LiteralPath $tar -Force -ErrorAction SilentlyContinue }
}
`;

/** PowerShell equivalent of RESTORE_SCRIPT for native Windows sandboxes. */
export const WINDOWS_RESTORE_SCRIPT = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
${WINDOWS_IS_CHECKPOINT_COMMIT}
$bundle = Join-Path ([IO.Path]::GetTempPath()) ('dsh-yawn-checkpoint-' + [guid]::NewGuid().ToString('N') + '.bundle')
try {
  if ($env:DSH_YAWN_CHECKPOINT_HAS_BUNDLE -eq '1') {
    $stdin = [Console]::OpenStandardInput()
    $stream = [IO.File]::Open($bundle, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stdin.CopyTo($stream) } finally { $stream.Dispose() }
    $null = & git bundle unbundle $bundle
    if ($LASTEXITCODE -ne 0) { throw "git bundle unbundle failed" }
  }
  $commit = $env:DSH_YAWN_CHECKPOINT_COMMIT
  $null = & git cat-file -e ($commit + '^{commit}')
  if ($LASTEXITCODE -ne 0) { throw "checkpoint commit not found" }
  $branch = $env:DSH_YAWN_CHECKPOINT_BRANCH
  if (-not [string]::IsNullOrEmpty($branch)) {
    $null = & git checkout -q -B $branch $commit
    if ($LASTEXITCODE -ne 0) { throw "git checkout failed" }
    $null = Get-GitProbeOutput -GitArgs @('branch', '-q', ('--set-upstream-to=origin/' + $branch))
  } else {
    $null = & git checkout -q --detach $commit
    if ($LASTEXITCODE -ne 0) { throw "git checkout failed" }
  }
  if (Test-CheckpointCommit) {
    $null = & git reset -q HEAD~1
    if ($LASTEXITCODE -ne 0) { throw "git reset failed" }
  }
} finally {
  if (Test-Path -LiteralPath $bundle) { Remove-Item -LiteralPath $bundle -Force -ErrorAction SilentlyContinue }
}
`;

/** The scripts one platform uses to save and restore a checkpoint. */
export interface CheckpointScripts {
  readonly save: string;
  readonly saveArtifacts: string;
  readonly restore: string;
  readonly restoreArtifacts: string;
}

const POSIX_CHECKPOINT_SCRIPTS: CheckpointScripts = {
  save: SAVE_SCRIPT,
  saveArtifacts: SAVE_ARTIFACTS_SCRIPT,
  restore: RESTORE_SCRIPT,
  restoreArtifacts: RESTORE_ARTIFACTS_SCRIPT,
};

const WINDOWS_CHECKPOINT_SCRIPTS: CheckpointScripts = {
  save: WINDOWS_SAVE_SCRIPT,
  saveArtifacts: WINDOWS_SAVE_ARTIFACTS_SCRIPT,
  restore: WINDOWS_RESTORE_SCRIPT,
  restoreArtifacts: WINDOWS_RESTORE_ARTIFACTS_SCRIPT,
};

/** Select the checkpoint scripts for a sandbox platform. */
export function checkpointScripts(
  platform: SandboxPlatform,
): CheckpointScripts {
  switch (platform) {
    case "linux":
    case "macos":
      return POSIX_CHECKPOINT_SCRIPTS;
    case "windows":
      return WINDOWS_CHECKPOINT_SCRIPTS;
  }
}

/** The Git half of a checkpoint: what the first save script prints. */
export interface GitCheckpoint {
  checkpoint: Checkpoint & { commit: string };
  /** Git bundle bytes; empty when the remote already has the commit. */
  bundle: Uint8Array;
}

export interface SavedCheckpoint {
  checkpoint: Checkpoint;
  /** Git bundle bytes; empty when the remote has the commit or there is no repository. */
  bundle: Uint8Array;
  /** Tar of the artifacts folder; empty when there was nothing or it was dropped. */
  artifacts: Uint8Array;
  /**
   * Why the folder was left behind, when it was. The checkpoint still
   * succeeds; the host warning carries this so a failure can be told from a
   * folder that was simply over the cap.
   */
  artifactsError?: string;
}

const BUNDLE_HEADER = /^# v\d+ git bundle\n/;

export function parseSaveOutput(output: Uint8Array): GitCheckpoint {
  const buffer = outputBuffer(output);
  const first = buffer.indexOf("\n");
  const second = first === -1 ? -1 : buffer.indexOf("\n", first + 1);
  const branch = second === -1 ? "" : buffer.subarray(0, first).toString();
  const commit =
    second === -1 ? "" : buffer.subarray(first + 1, second).toString();
  const bundle = second === -1 ? buffer : buffer.subarray(second + 1);
  if (
    !/^[0-9a-f]{40}$/.test(commit) ||
    (bundle.length > 0 &&
      !BUNDLE_HEADER.test(bundle.subarray(0, 32).toString("latin1")))
  ) {
    throw unexpectedOutput("checkpoint", buffer);
  }
  return {
    checkpoint: { commit, ...(branch === "" ? {} : { branch }) },
    bundle,
  };
}

/** Offset of the POSIX tar magic in a tar header. */
const TAR_MAGIC_OFFSET = 257;
/** A tar is a whole number of these, closed by two zero blocks. */
const TAR_BLOCK_BYTES = 512;
const TAR_END_BLOCKS = 2;

/**
 * The artifacts save script's output: a `0` line when the folder was empty,
 * or a `1` line followed by a tar. A stream cut short or replaced by something
 * else is rejected here, because a tar that fails to unpack would fail the
 * restore every time the session is woken.
 */
export function parseArtifactsOutput(output: Uint8Array): Uint8Array {
  const buffer = outputBuffer(output);
  const first = buffer.indexOf("\n");
  const header = first === -1 ? "" : buffer.subarray(0, first).toString();
  if (header === "0") {
    return new Uint8Array();
  }
  const tar = buffer.subarray(first + 1);
  if (header !== "1" || !isCompleteTar(tar)) {
    throw unexpectedOutput("artifacts", buffer);
  }
  return new Uint8Array(tar);
}

function outputBuffer(output: Uint8Array): Buffer {
  return Buffer.from(output.buffer, output.byteOffset, output.byteLength);
}

function unexpectedOutput(kind: string, buffer: Buffer): Error {
  return new Error(
    `unexpected ${kind} output: ${JSON.stringify(buffer.subarray(0, 120).toString("latin1"))}`,
  );
}

/**
 * Whether the tar the save script wrote arrived whole: the POSIX magic in its
 * first header, whole 512-byte blocks, and the two zero blocks that close an
 * archive. Anything the output cap or a broken stream cut short fails here, so
 * it is left behind at save time instead of stored to fail the restore.
 */
function isCompleteTar(tar: Buffer): boolean {
  if (
    tar.length < TAR_BLOCK_BYTES * TAR_END_BLOCKS ||
    tar.length % TAR_BLOCK_BYTES !== 0 ||
    tar.subarray(TAR_MAGIC_OFFSET, TAR_MAGIC_OFFSET + 5).toString("latin1") !==
      "ustar"
  ) {
    return false;
  }
  const trailer = tar.subarray(tar.length - TAR_BLOCK_BYTES * TAR_END_BLOCKS);
  for (const byte of trailer) {
    if (byte !== 0) {
      return false;
    }
  }
  return true;
}

export function restoreEnvironment(
  checkpoint: Checkpoint & { commit: string },
  bundle: Uint8Array,
): Record<string, string> {
  return {
    DSH_YAWN_CHECKPOINT_COMMIT: checkpoint.commit,
    DSH_YAWN_CHECKPOINT_BRANCH: checkpoint.branch ?? "",
    DSH_YAWN_CHECKPOINT_HAS_BUNDLE: bundle.length > 0 ? "1" : "0",
  };
}

/**
 * Commit the session's working tree in the still-running sandbox and pull the
 * bundle and the artifacts folder out. A failed or oversized artifacts save
 * does not fail the checkpoint: the Git work is what must not be lost, so the
 * folder is left behind and recorded as dropped instead. Without a repository
 * there is no Git work, and the checkpoint is the artifacts folder alone.
 */
export async function saveCheckpoint(
  client: RunnerClient,
  workspace: string,
  withRepository: boolean,
  platform: SandboxPlatform = "linux",
): Promise<SavedCheckpoint> {
  const scripts = checkpointScripts(platform);
  const git = withRepository
    ? parseSaveOutput(
        await runScript(
          client,
          workspace,
          scripts.save,
          {
            env: {},
            stdin: new Uint8Array(),
            stdoutMaxBytes: MAX_BUNDLE_BYTES,
          },
          platform,
        ),
      )
    : { checkpoint: {}, bundle: new Uint8Array() };
  const artifacts = await saveArtifacts(client, workspace, platform, scripts);
  if ("error" in artifacts) {
    return {
      checkpoint: { ...git.checkpoint, artifactsDropped: true },
      bundle: git.bundle,
      artifacts: new Uint8Array(),
      artifactsError: artifacts.error,
    };
  }
  return { ...git, artifacts: artifacts.tar };
}

/** The artifacts tar, or the reason the folder could not be carried. */
async function saveArtifacts(
  client: RunnerClient,
  workspace: string,
  platform: SandboxPlatform,
  scripts: CheckpointScripts,
): Promise<{ tar: Uint8Array } | { error: string }> {
  try {
    const output = await runScript(
      client,
      workspace,
      scripts.saveArtifacts,
      {
        env: {
          DSH_YAWN_ARTIFACTS_DIR: artifactsDirectory(workspace, platform),
        },
        stdin: new Uint8Array(),
        stdoutMaxBytes: MAX_ARTIFACTS_BYTES,
      },
      platform,
    );
    return { tar: parseArtifactsOutput(output) };
  } catch (error) {
    return {
      error: errorMessage(error),
    };
  }
}

/**
 * Turn a fresh clone back into the session's tree, then put the artifacts
 * folder back into place. Without a repository there is no tree to restore. A
 * repository checkpoint with no commit is a damaged record: refuse it rather
 * than hand back a bare clone as if the work had come back.
 */
export async function restoreCheckpoint(
  client: RunnerClient,
  workspace: string,
  withRepository: boolean,
  checkpoint: Checkpoint,
  bundle: Uint8Array,
  artifacts: Uint8Array,
  platform: SandboxPlatform = "linux",
): Promise<void> {
  const scripts = checkpointScripts(platform);
  if (withRepository) {
    const { commit } = checkpoint;
    if (commit === undefined) {
      throw new Error("the checkpoint of a repository session has no commit");
    }
    await runScript(
      client,
      workspace,
      scripts.restore,
      {
        env: restoreEnvironment({ ...checkpoint, commit }, bundle),
        stdin: bundle,
        stdoutMaxBytes: 4096,
      },
      platform,
    );
  }
  if (artifacts.length > 0) {
    await runScript(
      client,
      workspace,
      scripts.restoreArtifacts,
      {
        env: {
          DSH_YAWN_ARTIFACTS_DIR: artifactsDirectory(workspace, platform),
        },
        stdin: artifacts,
        stdoutMaxBytes: 4096,
      },
      platform,
    );
  }
}

/**
 * One bundle and, when the session had one, one artifacts tar per
 * checkpointed session, next to the file index in the host's state directory.
 * Same trust domain as a hibernated sandbox's disk: whatever the working tree
 * or the artifacts folder held, ignored files aside, is in here.
 */
export class CheckpointStore {
  constructor(private readonly directory: string) {}

  async save(
    sessionId: string,
    bundle: Uint8Array,
    artifacts: Uint8Array,
  ): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeFileAtomic(this.filePath(sessionId, "bundle"), bundle);
    if (artifacts.length > 0) {
      await writeFileAtomic(
        this.filePath(sessionId, "artifacts.tar"),
        artifacts,
      );
    } else {
      // A save retried after a crash runs while the record is still running,
      // so a previous tar can be on disk. Removing it keeps the pair matching
      // the record: otherwise the restore unpacks files from an older sandbox
      // while the notice says the folder came back.
      await rm(this.filePath(sessionId, "artifacts.tar"), { force: true });
    }
  }

  async load(sessionId: string): Promise<Uint8Array | undefined> {
    return readIfExists(this.filePath(sessionId, "bundle"));
  }

  /** The artifacts tar, absent when the folder was empty or left behind. */
  async loadArtifacts(sessionId: string): Promise<Uint8Array | undefined> {
    return readIfExists(this.filePath(sessionId, "artifacts.tar"));
  }

  async remove(sessionId: string): Promise<void> {
    await Promise.all([
      rm(this.filePath(sessionId, "bundle"), { force: true }),
      rm(this.filePath(sessionId, "artifacts.tar"), { force: true }),
    ]);
  }

  private filePath(sessionId: string, extension: string): string {
    return join(
      this.directory,
      `${encodeURIComponent(sessionId)}.${extension}`,
    );
  }
}

/**
 * Run a bash script in the workspace and return its stdout. Plain `bash -c`,
 * not a login shell: profile output would land in the parsed stdout.
 */
async function runScript(
  client: RunnerClient,
  workspace: string,
  script: string,
  options: {
    env: Record<string, string>;
    stdin: Uint8Array;
    stdoutMaxBytes: number;
  },
  platform: SandboxPlatform,
): Promise<Uint8Array> {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  let stdoutBytes = 0;
  let exited = false;
  const stream = client.exec({
    argv: sandboxShellArgv(platform, script),
    cwd: workspace,
    env: options.env,
    stdin: options.stdin,
  });
  for await (const { event } of stream) {
    if (event.case === "stdout") {
      stdoutBytes += event.value.byteLength;
      if (stdoutBytes > options.stdoutMaxBytes) {
        throw new Error(
          `checkpoint script output exceeds ${options.stdoutMaxBytes} bytes`,
        );
      }
      stdout.push(event.value);
    } else if (event.case === "stderr") {
      stderr.push(event.value);
    } else if (event.case === "exited") {
      exited = true;
      if (event.value.exitCode !== 0) {
        throw new Error(
          `checkpoint script failed with exit code ${event.value.exitCode}: ${Buffer.concat(stderr).toString().trim()}`,
        );
      }
    }
  }
  if (!exited) {
    throw new Error("checkpoint script ended without an exit status");
  }
  return Buffer.concat(stdout);
}
