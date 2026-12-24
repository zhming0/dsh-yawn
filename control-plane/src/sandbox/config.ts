import { homedir } from "node:os";
import { join } from "node:path";

import z from "@deepseek-ai/schemastery";
import type { Volatile } from "@deepseek-ai/cosmokit";
import { parse as parseYaml } from "yaml";

import { errorMessage } from "../core/errors.js";
import {
  DEFAULT_WORKSPACE,
  backendSupportsPlatform,
  defaultWorkspaceForProfile,
} from "../core/sandbox-platform.js";
import {
  isSandboxRoot,
  sandboxPathOps,
  trimSandboxTrailingSeparators,
} from "../core/sandbox-paths.js";
import { isObject, isRecord } from "../core/validation.js";
import { DEFAULT_RUNNER_IMAGE } from "./runner-image.js";
import type { SandboxPlatform, SandboxProfile } from "../core/types.js";

// Queue wait is the unknown here: a hosted queue dispatches in seconds, a
// self-hosted one may be busy.
export const DEFAULT_BUILDKITE_READY_TIMEOUT_MS = 10 * 60_000;
export const DEFAULT_KAS_READY_TIMEOUT_MS = 3 * 60_000;

/**
 * Agent presets whose sessions never need a sandbox. The stock `chat` preset
 * has no file or shell tool (its native tool root allows only `web_search`
 * and `web_fetch`), so a sandbox for it would only sit idle.
 * `SandboxManager.needsSandbox` reads the list.
 */
export const DEFAULT_NO_SANDBOX_PRESETS = ["chat"] as const;

interface ProfileCommon {
  workspace?: string;
  platform?: SandboxPlatform;
  idleMs?: number;
}

/** A profile as written in the settings file: a backend plus its settings. */
export type ProfileConfig =
  | ({
      backend: "docker";
      image?: string;
      binary?: string;
      controlPlaneUrl?: string;
    } & ProfileCommon)
  | ({
      backend: "kas";
      namespace?: string;
      warmPool?: string;
      readyTimeoutMs?: number;
      kubeconfig?: string;
    } & ProfileCommon)
  | ({
      backend: "buildkite";
      organization: string;
      pipeline: string;
      controlPlaneUrl: string;
      image?: string;
      readyTimeoutMs?: number;
      tokenCredential?: string;
    } & ProfileCommon);

/**
 * One runtime setting as it can arrive: a volatile reference when the Loader
 * mounted the row (the settings form edits those live), a plain value in
 * tests and static overlays.
 */
export type RuntimeSetting<T> = Volatile<T | undefined> | T | undefined;

/** Read the current value of one runtime setting, whatever form it takes. */
interface VolatileReader<T> {
  get(): T | undefined;
}

export function readSetting<T>(value: RuntimeSetting<T>): T | undefined {
  // The snapshot type is structural; the reference owns the value's type.
  return isObject(value) && typeof value.get === "function"
    ? (value as unknown as VolatileReader<T>).get()
    : (value as T | undefined);
}

export interface Config {
  /**
   * Named sandbox profiles a session can choose from before its first prompt.
   * An empty map is allowed: the host boots and serves sessions, but no
   * sandbox can be provisioned until a profile is added. Volatile: the Web
   * Sandboxes page edits these live through the settings form.
   */
  profiles?: RuntimeSetting<Record<string, ProfileConfig>>;
  /** Profile used when the session did not pick one. Defaults to the first. */
  defaultProfile?: RuntimeSetting<string>;
  stateDir?: string;
  repository?: string;
  revision?: string;
  workspace?: string;
  /** Idle delay for profiles that do not set their own `idleMs`. */
  idleMs?: RuntimeSetting<number>;
  expiresAfterMs?: RuntimeSetting<number>;
  /**
   * Ready timeout for profiles that do not set their own `readyTimeoutMs`.
   * Unset leaves each backend its own default.
   */
  readyTimeoutMs?: RuntimeSetting<number>;
  tunnel?: {
    port?: number;
    bind?: string;
  };
  /**
   * Agent preset ids whose sessions run without a sandbox. Read at boot. A
   * session's preset is read live at each step, so moving a session onto or
   * off one of these presets takes effect at its next prompt.
   */
  noSandboxPresets?: string[];
  /**
   * Previews: each sandbox port is served at its own origin,
   * `<sandboxId>-p<port>.<domain>`. Without a domain the preview listener
   * does not start and the Preview tab explains what is missing.
   */
  preview?: {
    /** A bare host, no scheme, such as `sandbox.example.com`. */
    domain?: string;
    port?: number;
    bind?: string;
  };
}

export interface ResolvedConfig {
  profiles: Record<string, SandboxProfile>;
  /**
   * Undefined when no profile is configured. Provisioning then fails with a
   * message naming the missing settings instead of the host failing to boot.
   */
  defaultProfile: string | undefined;
  stateDir: string;
  repository?: string;
  revision: string;
  workspace: string;
  idleMs: number;
  expiresAfterMs: number;
  readyTimeoutMs: number | undefined;
  tunnel: { port: number; bind: string };
  noSandboxPresets: string[];
  preview: { domain: string | undefined; port: number; bind: string };
}

/**
 * The settings that can change while the host runs: sandbox profiles, the
 * idle and expiry timers, and the ready timeout. Everything else in {@link Config} shapes the boot
 * (state directories, the tunnel listener) and is read once.
 */
export type RuntimeConfig = Pick<
  Config,
  "profiles" | "defaultProfile" | "idleMs" | "expiresAfterMs" | "readyTimeoutMs"
>;

/** {@link ResolvedConfig} minus the boot-only fields. */
export interface ResolvedRuntime {
  profiles: Record<string, SandboxProfile>;
  /**
   * Undefined when no profile is configured. Provisioning then fails with a
   * message naming the missing settings instead of the host failing to boot.
   */
  defaultProfile: string | undefined;
  idleMs: number;
  expiresAfterMs: number;
  /** Already folded into each profile; kept for the settings page. */
  readyTimeoutMs: number | undefined;
}

/**
 * The fields of the runtime slice, built fresh for each schema so the row
 * schema and the settings namespace schema can never share a schema instance
 * or disagree about a default.
 */
const runtimeFields = () => ({
  profiles: z
    .dict(
      z.union([
        z.object({
          backend: z.const("docker").required(),
          image: z.string().default(DEFAULT_RUNNER_IMAGE),
          binary: z.string(),
          workspace: z.string(),
          platform: z.union([
            z.const("linux"),
            z.const("macos"),
            z.const("windows"),
          ]),
          controlPlaneUrl: z.string(),
          idleMs: z.number().min(1),
        }),
        z.object({
          backend: z.const("kas").required(),
          namespace: z.string().default("dsh-yawn"),
          warmPool: z.string().default("dsh-yawn-universal"),
          workspace: z.string(),
          platform: z.union([
            z.const("linux"),
            z.const("macos"),
            z.const("windows"),
          ]),
          // No schema default: an unset value falls back to the top-level
          // readyTimeoutMs, then to the backend's own default.
          readyTimeoutMs: z.number().min(1),
          kubeconfig: z.string(),
          idleMs: z.number().min(1),
        }),
        z.object({
          backend: z.const("buildkite").required(),
          organization: z.string().required(),
          pipeline: z.string().required(),
          controlPlaneUrl: z.string().required(),
          image: z.string().default(DEFAULT_RUNNER_IMAGE),
          workspace: z.string(),
          platform: z.union([
            z.const("linux"),
            z.const("macos"),
            z.const("windows"),
          ]),
          readyTimeoutMs: z.number().min(1),
          idleMs: z.number().min(1),
          tokenCredential: z.string(),
        }),
      ]),
    )
    .default({}),
  defaultProfile: z.string(),
  // No schema default for the timers, as for defaultProfile and
  // readyTimeoutMs: an unset value falls back to the deployment's, then to the
  // resolver's own default. A default here would be applied to every row
  // config the Loader validates, and would hide the deployment's value.
  idleMs: z.number().min(1),
  expiresAfterMs: z.number().min(1),
  readyTimeoutMs: z.number().min(1),
});

/**
 * The schema cordis validates the row config against. The runtime slice is
 * volatile, so the settings service projects exactly those fields as this
 * row's live form and edits reach the running host through the Loader's
 * volatile update. A default here is a default for every row config, so the
 * fields the deployment base can supply (`defaultProfile`, the timers,
 * `readyTimeoutMs`) carry none; the resolvers apply their defaults last.
 */
const volatileRuntimeFields = () => {
  const fields = runtimeFields();
  return {
    profiles: fields.profiles.volatile(),
    defaultProfile: fields.defaultProfile.volatile(),
    idleMs: fields.idleMs.volatile(),
    expiresAfterMs: fields.expiresAfterMs.volatile(),
    readyTimeoutMs: fields.readyTimeoutMs.volatile(),
  };
};

// The volatile field wrappers widen the schema's inferred output past what
// the annotation can express, so the assembled schema is asserted onto the
// Config shape the rest of the package reads.
export const configSchema = z.object({
  ...volatileRuntimeFields(),
  stateDir: z.string(),
  repository: z.string(),
  revision: z.string().default(""),
  workspace: z.string().default(DEFAULT_WORKSPACE),
  tunnel: z.object({
    port: z.natural().min(1).max(65_535).default(8081),
    bind: z.string().default("0.0.0.0"),
  }),
  noSandboxPresets: z
    .array(z.string())
    .default([...DEFAULT_NO_SANDBOX_PRESETS]),
  preview: z.object({
    domain: z.string(),
    port: z.natural().min(1).max(65_535).default(8082),
    bind: z.string().default("0.0.0.0"),
  }),
});

/**
 * The `sandboxManager` section of the deployment document: the runtime slice
 * alone — profiles, the default profile, and the timers. Startup settings
 * stay in the profile patch, where the deployment's own values already are.
 *
 * The top-level key is part of the chart-to-image contract: people run an
 * image tag that is not the chart's, so a document may carry sections this
 * image does not know yet, and they are ignored. It stays specific to this
 * package; other plugins own their own settings.
 */
const deploymentSettingsSchema = z.object(runtimeFields());

/**
 * Parse one deployment settings document. A malformed document fails the row
 * loudly: it is operator configuration, and a silent fallback to no profiles
 * would look like the sandbox feature vanished.
 *
 * @param raw - The document text, or undefined when there is none.
 * @param source - What to name the document in errors, usually its path.
 */
export function parseDeploymentSettings(
  raw: string | undefined,
  source = "the deployment settings",
): RuntimeConfig {
  if (raw === undefined || raw.trim() === "") {
    return {};
  }
  let value: unknown;
  try {
    value = parseYaml(raw);
  } catch (error) {
    throw new Error(`${source} is not valid YAML: ${errorMessage(error)}`, {
      cause: error,
    });
  }
  if (!isRecord(value)) {
    throw new Error(`${source} must be a YAML mapping`);
  }
  const section = value.sandboxManager;
  if (section === undefined) {
    return {};
  }
  if (!isRecord(section)) {
    throw new Error(
      `${source}'s sandboxManager section must be a YAML mapping`,
    );
  }
  try {
    return deploymentSettingsSchema(section);
  } catch (error) {
    throw new Error(
      `${source} does not match the sandbox-manager settings: ${errorMessage(error)}`,
      { cause: error },
    );
  }
}

/**
 * One runtime slice with the deployment settings as the base. The deployment
 * owns its profile names: a page entry with the same name is ignored, because
 * the page shows those profiles as locked. Profiles the deployment does not
 * name are additions, and the page's scalars win over the deployment's.
 */
function withDeploymentBase(
  config: RuntimeConfig,
  base: RuntimeConfig,
): {
  profiles: Record<string, ProfileConfig>;
  defaultProfile: string | undefined;
  idleMs: number | undefined;
  expiresAfterMs: number | undefined;
  readyTimeoutMs: number | undefined;
} {
  const profiles = { ...(readSetting(base.profiles) ?? {}) };
  for (const [name, profile] of Object.entries(
    readSetting(config.profiles) ?? {},
  )) {
    profiles[name] ??= profile;
  }
  return {
    profiles,
    defaultProfile:
      readSetting(config.defaultProfile) ?? readSetting(base.defaultProfile),
    idleMs: readSetting(config.idleMs) ?? readSetting(base.idleMs),
    expiresAfterMs:
      readSetting(config.expiresAfterMs) ?? readSetting(base.expiresAfterMs),
    readyTimeoutMs:
      readSetting(config.readyTimeoutMs) ?? readSetting(base.readyTimeoutMs),
  };
}

/**
 * The boot resolver. Since dsh 0.1.7, settings-form writes persist into the
 * profile's own `cordis.patch.yml` — the same file the Loader reads at boot —
 * and the form validates against the row schema alone, so a semantically bad
 * but schema-valid value (a `defaultProfile` naming no profile, a
 * `controlPlaneUrl` that is not a WebSocket URL) can be saved. The boot
 * resolver degrades that slice instead of throwing; see
 * {@link resolveDegradingRuntime}. Boot-authored fields (state directories,
 * the tunnel, the preview domain) stay strict — an image that ships them
 * broken must fail loudly.
 */
export function resolveBootConfig(
  config: Config,
  base: RuntimeConfig = {},
): {
  config: ResolvedConfig;
  warnings: string[];
} {
  const { runtime, warnings } = resolveDegradingRuntime(
    config,
    config.tunnel?.port ?? 8081,
    base,
  );
  return { config: assembleConfig(config, runtime), warnings };
}

/**
 * Resolve the runtime slice piece by piece: a broken profile drops with one
 * warning, a `defaultProfile` naming no remaining profile falls back to the
 * first, and an out-of-range timer restores its default. Boot and the
 * running host both read through this, so a value that survives a restart
 * also applies live -- only the pieces that cannot work are ignored. The
 * deployment settings sit beneath the row config, so the chart's profiles
 * still apply when the Web page has never written anything.
 */
export function resolveDegradingRuntime(
  config: RuntimeConfig,
  tunnelPort: number,
  base: RuntimeConfig = {},
): { runtime: ResolvedRuntime; warnings: string[] } {
  const warnings: string[] = [];

  const raw = withDeploymentBase(config, base);
  let readyTimeoutMs = raw.readyTimeoutMs;
  if (
    readyTimeoutMs !== undefined &&
    !(Number.isFinite(readyTimeoutMs) && readyTimeoutMs > 0)
  ) {
    warnings.push(
      `readyTimeoutMs ${readyTimeoutMs} must be positive; using each backend's default`,
    );
    readyTimeoutMs = undefined;
  }
  const profiles: Record<string, SandboxProfile> = {};
  for (const [name, profile] of Object.entries(raw.profiles)) {
    try {
      profiles[name] = resolveProfile(
        name,
        profile,
        tunnelPort,
        readyTimeoutMs,
      );
    } catch (error) {
      warnings.push(
        `ignoring sandbox profile ${name}, which the host cannot apply: ${errorMessage(error)}`,
      );
    }
  }

  const configured = Object.keys(profiles);
  // The first configured profile is the default, so a fresh installation with
  // profiles picks one without an explicit setting.
  let defaultProfile =
    configured.length === 0 ? undefined : (raw.defaultProfile ?? configured[0]);
  if (defaultProfile !== undefined && profiles[defaultProfile] === undefined) {
    warnings.push(
      `defaultProfile ${raw.defaultProfile} names no configured profile; using ${configured[0]}`,
    );
    defaultProfile = configured[0];
  }

  const runtime: ResolvedRuntime = {
    profiles,
    defaultProfile,
    idleMs: bootTimer(raw.idleMs, "idleMs", 10 * 60_000, warnings),
    expiresAfterMs: bootTimer(
      raw.expiresAfterMs,
      "expiresAfterMs",
      7 * 24 * 60 * 60_000,
      warnings,
    ),
    readyTimeoutMs,
  };

  return { runtime, warnings };
}

function assembleConfig(
  config: Config,
  runtime: ResolvedRuntime,
): ResolvedConfig {
  const tunnelPort = config.tunnel?.port ?? 8081;
  const stateDir = config.stateDir ?? join(homedir(), ".dsh-yawn");
  const resolved: ResolvedConfig = {
    ...runtime,
    stateDir,
    ...definedEntry("repository", config.repository),
    revision: config.revision ?? "",
    workspace: config.workspace ?? DEFAULT_WORKSPACE,
    tunnel: {
      port: tunnelPort,
      bind: config.tunnel?.bind ?? "0.0.0.0",
    },
    noSandboxPresets: config.noSandboxPresets ?? [
      ...DEFAULT_NO_SANDBOX_PRESETS,
    ],
    preview: {
      domain: checkPreviewDomain(config.preview?.domain),
      port: config.preview?.port ?? 8082,
      bind: config.preview?.bind ?? "0.0.0.0",
    },
  };
  if (!resolved.workspace.startsWith("/")) {
    throw new Error("workspace must be an absolute path");
  }
  return resolved;
}

/**
 * The preview domain is baked into host names both sides match exactly, so a
 * scheme, a path, or an uppercase spelling must fail the boot rather than
 * silently never match. An empty or absent domain disables previews.
 */
function checkPreviewDomain(domain: string | undefined): string | undefined {
  if (domain === undefined || domain.trim() === "") {
    return undefined;
  }
  const lowered = domain.trim().toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(lowered) || lowered.includes("..")) {
    throw new Error(
      `preview domain ${domain} must be a bare host, such as sandbox.example.com`,
    );
  }
  return lowered;
}

/** One timer with the degrading fallback: the schema rejects negatives at
 * the form, a hand-edited patch may still carry one, and resolution degrades
 * with a note instead of failing the whole slice. */
function bootTimer(
  value: number | undefined,
  key: "idleMs" | "expiresAfterMs",
  fallback: number,
  warnings: string[],
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isFinite(value) || value <= 0) {
    warnings.push(`${key} ${value} must be positive; using ${fallback}`);
    return fallback;
  }
  return value;
}

function resolveProfile(
  name: string,
  profile: ProfileConfig,
  tunnelPort: number,
  defaultReadyTimeoutMs: number | undefined,
): SandboxProfile {
  const idle = profileIdleMs(name, profile.idleMs);
  const platform = profilePlatform(name, profile.backend, profile.platform);
  const workspace = profileWorkspace(
    name,
    profile.backend,
    platform.platform ?? "linux",
    profile.workspace,
  );
  if (profile.backend === "docker") {
    return {
      name,
      backend: "docker",
      image: profile.image ?? DEFAULT_RUNNER_IMAGE,
      ...definedEntry("binary", profile.binary),
      ...workspace,
      ...platform,
      // host-gateway resolves the Docker host from inside a container on
      // every Docker platform, so runners reach the host tunnel by default.
      controlPlaneUrl: checkControlPlaneUrl(
        name,
        profile.controlPlaneUrl ??
          `ws://host.docker.internal:${tunnelPort}/tunnel`,
      ),
      ...idle,
    };
  }
  if (profile.backend === "buildkite") {
    return {
      name,
      backend: "buildkite",
      organization: profile.organization,
      pipeline: profile.pipeline,
      image: profile.image ?? DEFAULT_RUNNER_IMAGE,
      ...workspace,
      ...platform,
      controlPlaneUrl: checkControlPlaneUrl(name, profile.controlPlaneUrl),
      readyTimeoutMs:
        profile.readyTimeoutMs ??
        defaultReadyTimeoutMs ??
        DEFAULT_BUILDKITE_READY_TIMEOUT_MS,
      ...idle,
      ...definedEntry("tokenCredential", profile.tokenCredential),
    };
  }
  return {
    name,
    backend: "kas",
    namespace: profile.namespace ?? "dsh-yawn",
    warmPool: profile.warmPool ?? "dsh-yawn-universal",
    ...workspace,
    ...platform,
    readyTimeoutMs:
      profile.readyTimeoutMs ??
      defaultReadyTimeoutMs ??
      DEFAULT_KAS_READY_TIMEOUT_MS,
    ...definedEntry("kubeconfig", profile.kubeconfig),
    ...idle,
  };
}

function definedEntry<K extends string, V>(
  key: K,
  value: V | undefined,
): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Partial<Record<K, V>>);
}

function isFullyQualifiedWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || /^\\\\[^\\/]+\\[^\\/]+/.test(path);
}

function profileWorkspace(
  profileName: string,
  backend: ProfileConfig["backend"],
  platform: SandboxPlatform,
  workspace: string | undefined,
): { workspace?: string } {
  if (workspace === undefined) {
    const fallback = defaultWorkspaceForProfile(backend, platform);
    return fallback === undefined ? {} : { workspace: fallback };
  }
  const paths = sandboxPathOps(platform);
  if (!paths.isAbsolute(workspace)) {
    profileError(profileName, "workspace must be an absolute path");
  }
  const trimmed = trimSandboxTrailingSeparators(
    paths.normalize(workspace),
    platform,
  );
  if (platform === "windows" && !isFullyQualifiedWindowsPath(trimmed)) {
    profileError(
      profileName,
      "workspace must be fully qualified on Windows (drive or UNC)",
    );
  }
  if (isSandboxRoot(trimmed, platform)) {
    profileError(profileName, "workspace must not be the filesystem root");
  }
  if (backend === "kas" && !trimmed.startsWith("/workspace/")) {
    profileError(profileName, "kas workspace must be under /workspace");
  }
  const artifacts = paths.join(paths.dirname(trimmed), "artifacts");
  const sameArtifacts =
    platform === "windows"
      ? artifacts.toLowerCase() === trimmed.toLowerCase()
      : artifacts === trimmed;
  if (sameArtifacts) {
    profileError(profileName, "workspace must not be the artifacts directory");
  }
  if (
    backend === "docker" &&
    (trimmed === "/dev/shm" || trimmed.startsWith("/dev/shm/"))
  ) {
    profileError(
      profileName,
      "docker workspace must not be on ephemeral storage",
    );
  }
  if (
    trimmed === "/workspace" ||
    trimmed === "/workspace/home" ||
    trimmed === "/workspace/.dsh-yawn" ||
    trimmed.startsWith("/workspace/.dsh-yawn/")
  ) {
    profileError(profileName, "workspace is reserved by the runner");
  }
  if (
    trimmed === "/var/lib/dsh-yawn" ||
    trimmed.startsWith("/var/lib/dsh-yawn/")
  ) {
    profileError(
      profileName,
      "workspace must not be inside the runner state directory",
    );
  }
  if (isSandboxRoot(paths.dirname(trimmed), platform)) {
    profileError(
      profileName,
      "workspace must not be directly under the filesystem root",
    );
  }
  return { workspace: trimmed };
}

/** A platform a backend can run on; only Buildkite can choose macOS. */
function profilePlatform(
  profileName: string,
  backend: ProfileConfig["backend"],
  platform: SandboxPlatform | undefined,
): { platform?: SandboxPlatform } {
  if (platform === undefined) {
    return {};
  }
  if (!backendSupportsPlatform(backend, platform)) {
    profileError(
      profileName,
      `platform ${platform} is only supported by the buildkite backend`,
    );
  }
  return { platform };
}

/** A profile's own idle delay; unset uses the top-level idleMs. */
function profileIdleMs(
  profileName: string,
  idleMs: number | undefined,
): { idleMs?: number } {
  if (idleMs === undefined) {
    return {};
  }
  if (!Number.isFinite(idleMs) || idleMs <= 0) {
    profileError(profileName, "idleMs must be positive");
  }
  return { idleMs };
}

function profileError(profileName: string, reason: string): never {
  throw new Error(`profile ${profileName}: ${reason}`);
}

/**
 * Runners open a WebSocket to the tunnel, so the URL they are handed must be
 * one. Catching a stale tcp:// or tls:// value here fails the host at boot
 * instead of leaving every runner unable to register.
 */
function checkControlPlaneUrl(
  profileName: string,
  controlPlaneUrl: string,
): string {
  let parsed: URL;
  try {
    parsed = new URL(controlPlaneUrl);
  } catch {
    profileError(
      profileName,
      `controlPlaneUrl ${controlPlaneUrl} is not a URL`,
    );
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    profileError(
      profileName,
      "controlPlaneUrl must be a ws:// or wss:// URL, such as wss://dsh.example.com/tunnel",
    );
  }
  return controlPlaneUrl;
}
