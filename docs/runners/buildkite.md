# Runner on a Buildkite agent

This backend runs each sandbox as one build on a Buildkite pipeline you own.
The control plane triggers the build; the agent runs the runner container; the
runner connects back over the tunnel and authenticates with a short-lived
Buildkite job OIDC token. Choose it when sessions should run outside the
cluster.

This is a supported backend, alongside Kubernetes agent-sandbox and Docker. The
pipeline shapes below have not been tested against every agent fleet; watch the
first build in your organization.

Install the [control plane](../control-plane.md) first.

## Prerequisites

- A Buildkite organization and permission to create a pipeline.
- An [API access token](https://buildkite.com/docs/apis/managing-api-tokens)
  with `read_builds`, `write_builds`, `read_pipelines`, and
  `read_organizations`. The last two resolve and verify a profile's
  organization and pipeline UUIDs before creating a build.
- A pipeline whose job runs the runner. It does not need a cluster secret or a
  `secrets:` mapping.
- Hosted Linux agents, or self-hosted agents that can run Docker.
- `buildkite-agent` available to the runner process. Hosted agents provide it;
  the self-hosted Docker example mounts the host's binary into the container.
- For macOS sandboxes: a hosted macOS queue (arm64), with `git`, `bash`, and
  `rg` (ripgrep) on `PATH`.
- A tunnel address the agents can reach. Agents are not on the control-plane
  host, so an in-cluster address will not work.
- The control plane must be able to reach `https://agent.buildkite.com` to
  verify runner OIDC tokens.

## Create the pipeline

For hosted Linux agents, use this one command step. The control plane never
uploads steps: the pipeline's own definition is the only place they are defined.

```yaml
steps:
  - label: dsh sandbox
    image: "$DSH_YAWN_RUNNER_IMAGE"
    command: |
      # The agent's Docker socket is root-owned; the sandbox account needs it
      # for the repository's Docker workflows.
      chmod 666 /var/run/docker.sock 2>/dev/null || true
      exec runuser -u sandbox -- sh -c 'cd /workspace && exec dsh-yawn-runner'
    checkout:
      skip: true
    timeout_in_minutes: 240
    agents:
      queue: hosted-amd64-small
```

Set `queue` to your hosted Linux queue. The agent and its startup hooks run as
root; the command launches the runner as `sandbox` (UID 1000) with
`HOME=/workspace/home`. Do not add `--login` or `--preserve-environment` to
`runuser`: the command needs to keep the `DSH_YAWN_*` job variables and the
standard `BUILDKITE_*` job credentials while resetting `HOME`.

### Hosted macOS agents

For hosted macOS agents, use the release binary instead of an image. The
control plane passes `DSH_YAWN_RUNNER_VERSION` with the build; never pin a
version in the pipeline.

```yaml
steps:
  - label: dsh sandbox
    command: |
      set -euo pipefail
      dir="$(mktemp -d)"
      curl -fsSL -o "$$dir/dsh-yawn-runner-darwin-arm64" \
        "https://github.com/zhming0/dsh-yawn/releases/download/$${DSH_YAWN_RUNNER_VERSION}/dsh-yawn-runner-darwin-arm64"
      curl -fsSL -o "$$dir/dsh-yawn-runner-darwin-arm64.sha256" \
        "https://github.com/zhming0/dsh-yawn/releases/download/$${DSH_YAWN_RUNNER_VERSION}/dsh-yawn-runner-darwin-arm64.sha256"
      (cd "$$dir" && shasum -a 256 -c dsh-yawn-runner-darwin-arm64.sha256)
      mv "$$dir/dsh-yawn-runner-darwin-arm64" "$$dir/dsh-yawn-runner"
      chmod +x "$$dir/dsh-yawn-runner"
      export PATH="$$dir:$$PATH"
      export DSH_YAWN_STATE_DIR="$$HOME/.dsh-yawn"
      export CREDENTIAL_SOCKET="$$DSH_YAWN_STATE_DIR/credentials.sock"
      exec "$$dir/dsh-yawn-runner"
    checkout:
      skip: true
    timeout_in_minutes: 240
    agents:
      queue: your-macos-queue
```

Variables meant for the shell use `$$` so Buildkite pipeline interpolation leaves them for the job. Set `queue` to the hosted macOS queue in your Buildkite cluster.

Only Buildkite profiles can choose a platform; Docker and Kubernetes run
Linux. An explicit `platform: linux` on those profiles is accepted and dropped
when the form saves the profile. A Buildkite profile with `platform: macos` defaults to
`/tmp/dsh-yawn/repository` because macOS `/` is read-only. Mark the platform so
the model receives macOS instructions:

```yaml
profiles:
  macos:
    backend: buildkite
    organization: acme
    pipeline: dsh-yawn-macos
    controlPlaneUrl: wss://dsh.example.com/tunnel
    platform: macos
```

Hosted agents are single-use, so the workspace does not need to be shared
between sessions. Interactive terminals and PTC are Linux-only; macOS refuses
both.

For self-hosted agents, use Docker instead:

```yaml
steps:
  - label: dsh sandbox
    command: |
      docker run --rm --user 1000:1000 \
        -v "$$(command -v buildkite-agent):/usr/local/bin/buildkite-agent:ro" \
        -e DSH_YAWN_SANDBOX_ID -e DSH_YAWN_CONTROL_PLANE_URL \
        -e BUILDKITE_AGENT_ACCESS_TOKEN -e BUILDKITE_JOB_ID \
        -e BUILDKITE_AGENT_ENDPOINT \
        "$$DSH_YAWN_RUNNER_IMAGE"
    checkout:
      skip: true
    timeout_in_minutes: 240
    agents:
      queue: self-hosted
```

Things the pipeline must get right:

- `DSH_YAWN_RUNNER_IMAGE`, `DSH_YAWN_RUNNER_VERSION`, `DSH_YAWN_SANDBOX_ID`,
  and `DSH_YAWN_CONTROL_PLANE_URL` come from the build environment the control
  plane sets. Never pin a runner image or version in the pipeline.
- The runner authenticates with a Buildkite job OIDC token. On every
  connection attempt it runs `buildkite-agent oidc request-token` with
  `DSH_YAWN_CONTROL_PLANE_URL` as the audience, using the job's standard
  `BUILDKITE_AGENT_ACCESS_TOKEN` and `BUILDKITE_JOB_ID` environment. Hosted
  agents supply those variables and the `buildkite-agent` binary; the
  self-hosted Docker example forwards the variables and mounts the host's
  binary into the container. Reconnecting requests a fresh token, so no
  control-plane secret is involved.
- The control plane verifies the token's signature against Buildkite's JWKS
  and requires its audience, organization ID and slug, and pipeline ID and slug
  to match the Buildkite profile. No Buildkite secret is stored or mapped.
- Turn off **Skip intermediate builds** and **Cancel intermediate builds** in
  the pipeline's **Settings → Builds**. Every sandbox build uses branch
  `main`, so either setting would skip or cancel another live sandbox.
- Keep `agents.queue` explicit. It selects the fleet, and a second fleet means
  a second pipeline and profile.
- `timeout_in_minutes` bounds a sandbox's life if the control plane never
  cancels it. Buildkite may apply a lower ceiling of its own.
- Turn off the repository webhook, or leave the pipeline without a repository
  integration. Builds started by Buildkite alone have no sandbox variables and
  fail immediately.

## Point the control plane at the pipeline

On **Settings → Sandboxes → New profile**, pick backend `buildkite` and fill in
the organization and pipeline slugs, the control plane URL runners dial (such
as `wss://dsh.example.com/tunnel`), and the API token. The control plane uses
that token to resolve the organization and pipeline UUIDs from the Buildkite
API and caches them under `stateDir/buildkite-identities.json`. You can still
set `Organization ID` and `Pipeline ID` explicitly to pin them and skip the
lookup. The page stores the token write-only on the control plane. No restart
is needed.

Resolved UUIDs are cached in `stateDir/buildkite-identities.json` by
organization and pipeline slug, so a later slug rename or reuse does not
silently point an existing profile at another pipeline. Delete the entry or
set explicit UUIDs when intentionally replacing a pipeline with the same slug.
The control plane loads this file at startup; stop it before editing the file
and restart afterward, otherwise a later write can restore a deleted entry.
If the slug now resolves to a different organization or pipeline, provisioning
fails before creating a build.

To define the profile in Helm values instead, pass the token through the
environment from a Secret you own. The page cannot edit a profile defined in
values, so it cannot take that profile's token:

```sh
kubectl -n dsh-yawn create secret generic dsh-buildkite \
  --from-literal=token="$BUILDKITE_API_TOKEN"
```

```yaml
# dsh-yawn.values.yaml
controlPlane:
  sandboxManager:
    profiles:
      hosted:
        backend: buildkite
        organization: acme
        pipeline: dsh-yawn
        controlPlaneUrl: wss://dsh.example.com/tunnel
  extraEnv:
    - name: BUILDKITE_API_TOKEN
      valueFrom:
        secretKeyRef:
          name: dsh-buildkite
          key: token
```

Add these values to the file you installed with; keep its `auth.*`
sign-in values, or the chart refuses to render.

Then run `helm upgrade` with the values file. The pod reads its environment at
startup, so restart it after changing the Secret.

The control plane resolves the API token for each Buildkite request and never
sends it to a build or a runner. Every build uses branch `main`; if the pipeline
limits its build branches, include `main`. Then run a session: the control
plane creates a build, an agent picks it up, and the runner registers.

## Upgrading from registration-token runners

Older releases wrote the control plane's shared registration token into a
Buildkite cluster secret and mapped it into the job. The shared token is still
accepted for Docker and Kubernetes runners, so stopping the Buildkite secret
write does not by itself revoke the copy an old pipeline job can read. Finish
the migration on every control plane and Buildkite pipeline:

1. Update each Buildkite pipeline step to the OIDC shape above: replace its
   `secrets:` mapping with the standard Buildkite job environment and agent
   binary. The runner requests OIDC tokens itself; a self-hosted Docker step
   must forward `BUILDKITE_AGENT_ACCESS_TOKEN`, `BUILDKITE_JOB_ID`, and
   `BUILDKITE_AGENT_ENDPOINT` and make `buildkite-agent` available in the
   container.
2. Delete the legacy Buildkite cluster secrets: `DSH_YAWN_REGISTRATION_TOKEN`
   and any custom key an old profile named with `secretKey`. Remove `secretKey`
   from profile configuration. The control plane resolves `organizationId` and
   `pipelineId` from the Buildkite API with the profile token and caches them;
   explicit UUIDs remain optional overrides. If the existing API token predates
   the resolver scopes, grant `read_organizations` and `read_pipelines`;
   otherwise the pre-provision identity check fails without creating a build.
   If a profile pins `image` to an older runner image, clear the override or
   update it to an OIDC-capable runner image matching the control-plane
   release.
3. Before rotating, stop runners that hold the old token:
   - Checkpoint every active Buildkite session: let it go idle so the control
     plane saves its checkpoint, then cancel any legacy build still running in
     Buildkite. An old runner whose shared token stops working retries forever
     while its build still reports `running`, so each prompt would keep trying
     to reattach to it instead of starting a new OIDC build.
   - Hibernate every active Kubernetes session. The restart drops its tunnel
     while the pod keeps the old token and still reports healthy, so the
     control plane would otherwise try to reattach to a runner that cannot
     register. Hibernation keeps the workspace volume, and waking later starts
     a new pod that reads the new Secret.
   - Back up any uncommitted work in active or hibernated Docker sessions.
     Docker keeps the workspace in the container's writable layer, so removing
     the container loses anything not copied out.
4. Rotate the control plane's shared registration token by deleting
   `stateDir/registration-token` and restarting it, as described under
   [Registration token](../../control-plane/README.md#registration-token). This
   invalidates every copied shared token.
5. Recover runners that held the old shared token. Recycle Kubernetes warm-pool
   sandboxes as the rotation section describes; hibernated Kubernetes sessions
   recreate their pod with the new Secret when they wake. Before removing any
   Docker sandbox created before rotation, copy its workspace, home, and
   artifacts directories out with `docker cp`; after the session starts its
   replacement sandbox, copy them back. Cancel any remaining legacy Buildkite
   builds; checkpointed Buildkite sessions start a new OIDC build on their next
   prompt. Plain `docker cp` back creates root-owned files, so restore
   ownership for the sandbox user before use, for example with
   `docker exec --user root <container> chown -R 1000:1000 <restored paths>`,
   and check that the sandbox user can write there.

## Reaching the tunnel

An HTTP Ingress that passes WebSocket upgrades can carry the tunnel as one
`/tunnel` path rule on the Ingress that fronts the Web UI, under the same
certificate; the
[Ingress example](../control-plane.md#expose-the-web-ui) includes
that rule. Other shapes are in
[Tunnel](../../control-plane/README.md#tunnel).

## Several fleets

`agents.queue` is per pipeline, so a second fleet means a second pipeline and a
second profile. The composer shows a profile picker when more than one profile
exists:

```yaml
- id: sandbox-manager
  config:
    defaultProfile: hosted
    profiles:
      hosted:
        backend: buildkite
        organization: acme
        pipeline: dsh-yawn
        controlPlaneUrl: wss://dsh.example.com/tunnel
      self-hosted:
        backend: buildkite
        organization: acme
        pipeline: dsh-yawn-self-hosted
        controlPlaneUrl: wss://dsh.example.com/tunnel
```

## When a session goes idle

A Buildkite job cannot pause, so this backend checkpoints instead of
hibernating. The control plane commits the working tree, saves the commits
`origin` does not have and the artifacts folder beside the workspace in its
own state directory, and cancels the build. The next prompt starts a new build, which
clones the repository, runs `.agents/setup`, and gets both back, with the
checkpoint commit undone so changes are uncommitted again.

Kept: the branch, its commits, every tracked or untracked file, and the
artifacts folder up to 64 MiB. Lost: ignored files, installed tools and
packages, other local branches, stashes, and which changes were staged. Put
what the session needs into `.agents/setup` so the next build recreates it.
A session in the Scratch Workspace has no repository, so only its artifacts
folder is kept; the rest of its working directory is lost.
The full rules are in
[Idle and hibernation](../../control-plane/README.md#idle-and-hibernation).

## Trust boundary

A Buildkite profile widens who can reach the control plane's secrets and build
agents:

- The API token can create and cancel builds on the pipeline. Anyone who can
  read the control plane's environment or credential store can trigger jobs on
  your agents.
- Every agent that can take the job, and everyone who can edit the pipeline's
  steps, can read the job's Buildkite agent credential, request Buildkite job
  OIDC tokens for it, and read the secrets pushed to the runner after it
  registers. The sandbox runs with that agent environment, so sandbox code can
  also request tokens. Give the pipeline its own cluster and queue rather than
  sharing them with unrelated CI.
- The job runs with whatever the agent grants it: a Buildkite-managed VM on
  hosted agents, your infrastructure on self-hosted agents.

## Limits

- No hibernation; see [When a session goes idle](#when-a-session-goes-idle).
  The first prompt after a restore says what did not come back.
- A build that does not start within `readyTimeoutMs` (default 10 minutes) is
  cancelled. Builds are polled every two seconds while waiting for an agent;
  raise the timeout on a busy self-hosted queue.
- Each resume calls the Builds API, so Buildkite's REST rate limit applies to
  the API token.
- Build states come from the Builds API, not the job. A build whose single job
  failed shows `failed`; a build blocked by an unrelated step is treated as
  never started and cancelled when the timeout passes.
- A build that Buildkite finishes or cancels outside dsh is reported as
  missing, and the next prompt gets a replacement.

## Next

[`credentials.md`](../credentials.md) gives sessions their credentials, starting
with `GITHUB_TOKEN`.
