import { createHash, randomBytes } from "node:crypto";

import { SandboxNotFoundError } from "../../core/types.js";
import { RUNNER_VERSION } from "../runner-image.js";
import type {
  BackendReference,
  SandboxBackend,
  SandboxHandle,
  SandboxSpec,
} from "../../core/types.js";

const API_URL = "https://api.buildkite.com/v2";
const SESSION_METADATA_KEY = "dsh-session";
/**
 * Branch every sandbox build is created on. Buildkite requires a branch, but
 * the step skips checkout and the pipeline's repository is unrelated, so it is
 * only a label; all builds share it to keep the pipeline's build list readable.
 */
const BUILD_BRANCH = "main";

/**
 * The cluster secret the pipeline maps into the job's
 * DSH_YAWN_REGISTRATION_TOKEN. Buildkite secret keys are unique per cluster,
 * and the secret is created readable by one pipeline, so profiles on
 * different pipelines in one cluster, or control planes sharing a cluster,
 * each set their own `secretKey`.
 */
export const DEFAULT_REGISTRATION_TOKEN_SECRET = "DSH_YAWN_REGISTRATION_TOKEN";

/** Build states after which no job of the build will run again. */
const FINISHED_STATES = new Set([
  "passed",
  "failed",
  "canceled",
  "canceling",
  "skipped",
  "not_run",
  "waiting_failed",
]);

interface BuildkiteReference extends BackendReference {
  buildNumber: number;
  sandboxId: string;
}

interface Build {
  number: number;
  state: string;
  web_url: string;
  env?: Record<string, string>;
}

interface Pipeline {
  id: string;
  cluster_id?: string | null;
}

interface Secret {
  id: string;
  key: string;
}

export interface BuildkiteBackendOptions {
  organization: string;
  pipeline: string;
  /** Runner image, handed to the job so it matches the host's release. */
  image: string;
  /** The tunnel endpoint runners dial, such as wss://dsh.example.com/tunnel. */
  controlPlaneUrl: string;
  /** How long a build may sit in the queue before its job starts. */
  readyTimeoutMs: number;
  /**
   * API token with read_builds, write_builds, read_pipelines,
   * read_secrets_details, and write_secrets.
   */
  token: () => Promise<string>;
  /** The tunnel token runners present; stored in the cluster secret. */
  registrationToken: string;
  /** Secret key holding it; defaults to {@link DEFAULT_REGISTRATION_TOKEN_SECRET}. */
  secretKey?: string;
}

/**
 * One sandbox is one Buildkite build. The control plane tells the job which
 * sandbox it is, where to dial, and which runner image to run, and keeps the
 * pipeline cluster's secret holding the token the runner presents, so the
 * token never rides the build environment.
 */
export class BuildkiteBackend implements SandboxBackend {
  readonly name = "buildkite";
  // A build cannot pause, so there is no wake to describe.
  readonly capabilities = { supportsHibernate: false };
  /** The write in progress, shared by provisions that start meanwhile. */
  private storing: Promise<void> | undefined;

  constructor(
    private readonly options: BuildkiteBackendOptions,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async provision(spec: SandboxSpec): Promise<SandboxHandle> {
    // The control plane may have stopped after creating the build but before
    // saving its record. The session tag on the build makes that recoverable.
    let build = await this.findLiveBuild(spec.sessionId);
    let sandboxId = build?.env?.DSH_YAWN_SANDBOX_ID;
    if (build === undefined || sandboxId === undefined) {
      // The job reads the token from the cluster secret when it starts, so
      // storing it here, before the build exists, is always early enough.
      await this.storeRegistrationToken();
      sandboxId = sandboxName(spec.sessionId);
      // Every sandbox shares BUILD_BRANCH, so the pipeline must not enable its
      // intermediate-build settings: those would skip or cancel another live
      // sandbox's build.
      build = await this.request<Build>("POST", "/builds", {
        commit: "HEAD",
        branch: BUILD_BRANCH,
        message: `dsh sandbox ${sandboxId}`,
        env: {
          DSH_YAWN_SANDBOX_ID: sandboxId,
          DSH_YAWN_CONTROL_PLANE_URL: this.options.controlPlaneUrl,
          DSH_YAWN_RUNNER_IMAGE: this.options.image,
          DSH_YAWN_RUNNER_VERSION: RUNNER_VERSION,
        },
        meta_data: { [SESSION_METADATA_KEY]: spec.sessionId },
      });
    }
    await this.waitForRunning(build);
    return { sandboxId, reference: { buildNumber: build.number, sandboxId } };
  }

  /**
   * Store the current token in the pipeline cluster's Buildkite secret. The
   * pipeline maps that key into the job environment once, and Buildkite
   * injects its value at job start, so the value never rides the build
   * environment the Builds API returns. The secret is created scoped to this
   * pipeline; an existing one only gets a new value, because an operator may
   * have widened its access policy on purpose.
   *
   * Every new build writes again, so a secret deleted by hand comes back.
   * Provisions that overlap share one write: two separate first writes would
   * both create the secret, and Buildkite rejects the second key.
   */
  storeRegistrationToken(): Promise<void> {
    this.storing ??= this.writeRegistrationToken().finally(() => {
      this.storing = undefined;
    });
    return this.storing;
  }

  async hibernate(): Promise<void> {
    throw new Error("a Buildkite build cannot be suspended");
  }

  /**
   * A build never sleeps, so wake only answers the manager's recovery probe:
   * a build that is still queued or running is handed back, a finished one
   * is reported missing so the manager provisions a replacement.
   */
  async wake(reference: BackendReference): Promise<SandboxHandle> {
    const ref = buildkiteReference(reference);
    const build = await this.getBuild(ref.buildNumber);
    if (build === undefined) {
      throw new SandboxNotFoundError(
        `Buildkite build ${ref.buildNumber} no longer exists`,
      );
    }
    if (FINISHED_STATES.has(build.state)) {
      throw new SandboxNotFoundError(
        `Buildkite build ${build.web_url} has ${build.state}`,
      );
    }
    await this.waitForRunning(build);
    return { sandboxId: ref.sandboxId, reference: ref };
  }

  async destroy(reference: BackendReference): Promise<void> {
    await this.cancel(buildkiteReference(reference).buildNumber);
  }

  async expireAt(): Promise<void> {
    throw new Error("a Buildkite build cannot be suspended");
  }

  async health(reference: BackendReference): Promise<boolean> {
    const ref = buildkiteReference(reference);
    const build = await this.getBuild(ref.buildNumber);
    return build?.state === "running";
  }

  private async cancel(number: number): Promise<void> {
    try {
      await this.request("PUT", `/builds/${number}/cancel`);
    } catch (error) {
      // 422 is Buildkite's answer for a build that already finished.
      if (!isStatus(error, 404) && !isStatus(error, 422)) {
        throw error;
      }
    }
  }

  private async findLiveBuild(sessionId: string): Promise<Build | undefined> {
    const query = new URLSearchParams({
      [`meta_data[${SESSION_METADATA_KEY}]`]: sessionId,
      exclude_pipeline: "true",
      exclude_jobs: "true",
    });
    query.append("state[]", "scheduled");
    query.append("state[]", "running");
    const builds = await this.request<Build[]>("GET", `/builds?${query}`);
    return builds[0];
  }

  private async getBuild(number: number): Promise<Build | undefined> {
    try {
      return await this.request<Build>(
        "GET",
        `/builds/${number}?exclude_jobs=true&exclude_pipeline=true`,
      );
    } catch (error) {
      if (isStatus(error, 404)) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * A build is `scheduled` until an agent starts its first job. Waiting here
   * covers queue time and image pull, so the manager's shorter wait for the
   * runner's tunnel only has to cover the runner process starting.
   */
  private async waitForRunning(initial: Build): Promise<void> {
    const deadline = Date.now() + this.options.readyTimeoutMs;
    let build = initial;
    while (build.state !== "running") {
      if (FINISHED_STATES.has(build.state)) {
        throw new Error(
          `Buildkite build ${build.web_url} ${build.state} before its runner started`,
        );
      }
      if (Date.now() >= deadline) {
        // Cancel so a job that starts later does not dial in as a sandbox
        // nobody is waiting for.
        await this.cancel(build.number).catch(() => {});
        throw new Error(
          `Buildkite build ${build.web_url} did not start within ${this.options.readyTimeoutMs}ms`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const current = await this.getBuild(build.number);
      if (current === undefined) {
        throw new Error(`Buildkite build ${build.web_url} disappeared`);
      }
      build = current;
    }
  }

  /**
   * Buildkite resolves secrets by the cluster the pipeline runs in, and a
   * cluster's secret list is the only way to find one by key.
   */
  private async writeRegistrationToken(): Promise<void> {
    const key = this.options.secretKey ?? DEFAULT_REGISTRATION_TOKEN_SECRET;
    const token = this.options.registrationToken;
    const pipeline = await this.request<Pipeline>("GET", "");
    const clusterId = pipeline.cluster_id;
    if (clusterId === undefined || clusterId === null || clusterId === "") {
      throw new Error(
        `Buildkite pipeline ${this.options.pipeline} is not in a cluster, so it cannot read a Buildkite secret; move it to a cluster first`,
      );
    }
    const path = `/clusters/${encodeURIComponent(clusterId)}/secrets`;
    const secret = await this.findSecret(clusterId, key);
    if (secret === undefined) {
      await this.organizationRequest("POST", path, {
        key,
        value: token,
        description: `dsh-yawn runner token for ${this.options.pipeline}`,
        policy: `- pipeline_id: ${pipeline.id}`,
      });
      return;
    }
    await this.organizationRequest(
      "PUT",
      `${path}/${encodeURIComponent(secret.id)}/value`,
      { value: token },
    );
  }

  private async findSecret(
    clusterId: string,
    key: string,
  ): Promise<Secret | undefined> {
    const path = `/clusters/${encodeURIComponent(clusterId)}/secrets`;
    for (let page = 1; ; page += 1) {
      const secrets = await this.organizationRequest<Secret[]>(
        "GET",
        `${path}?per_page=100&page=${page}`,
      );
      const found = secrets.find((entry) => entry.key === key);
      if (found !== undefined) {
        return found;
      }
      if (secrets.length < 100) {
        return undefined;
      }
    }
  }

  private request<T = unknown>(
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: unknown,
  ): Promise<T> {
    return this.organizationRequest<T>(
      method,
      `/pipelines/${encodeURIComponent(this.options.pipeline)}${path}`,
      body,
    );
  }

  private async organizationRequest<T = unknown>(
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${API_URL}/organizations/${encodeURIComponent(this.options.organization)}${path}`;
    // Resolved per request, so a token entered in the Web UI reaches the next
    // call without rebuilding the backend.
    const token = await this.options.token();
    const response = await this.fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new BuildkiteApiError(
        method,
        url,
        response.status,
        await response.text().catch(() => ""),
      );
    }
    return (await response.json()) as T;
  }
}

class BuildkiteApiError extends Error {
  constructor(
    method: string,
    url: string,
    readonly status: number,
    detail: string,
  ) {
    super(`Buildkite ${method} ${url} failed with ${status}: ${detail}`);
    this.name = "BuildkiteApiError";
  }
}

function isStatus(error: unknown, status: number): boolean {
  return error instanceof BuildkiteApiError && error.status === status;
}

function buildkiteReference(value: BackendReference): BuildkiteReference {
  if (
    typeof value.buildNumber !== "number" ||
    typeof value.sandboxId !== "string"
  ) {
    throw new Error("invalid Buildkite sandbox reference");
  }
  return value as BuildkiteReference;
}

/**
 * Every provision is a new build, and a cancelled job's runner may still be
 * redialing for a few seconds, so each build gets an id of its own instead
 * of the session's stable hash alone.
 */
function sandboxName(sessionId: string): string {
  const hash = createHash("sha256")
    .update(sessionId)
    .digest("hex")
    .slice(0, 16);
  return `dsh-${hash}-${randomBytes(3).toString("hex")}`;
}

export const testing = { buildkiteReference, sandboxName };
