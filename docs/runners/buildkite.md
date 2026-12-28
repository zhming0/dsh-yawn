# Runner on a Buildkite agent

This backend runs each sandbox as one build on a Buildkite pipeline you own.
The control plane triggers the build; the agent runs the runner; the runner
connects back over the tunnel and authenticates with a short-lived Buildkite
job OIDC token. Choose it when sessions should run outside the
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
- For a Linux runner binary: an amd64 or arm64 agent with `git`, `bash`, and
  `rg` (ripgrep) on `PATH`, and a `/workspace` directory the agent user can
  write.
- `buildkite-agent` available to the runner process. Hosted agents provide it;
  the self-hosted Docker example mounts the host's binary into the container.
- For macOS sandboxes: a hosted macOS queue (arm64), with `git`, `bash`, and
  `rg` (ripgrep) on `PATH`.
- For Windows sandboxes: a Windows queue (amd64) with PowerShell 5.1+, Git,
  and `rg` (ripgrep) on `PATH`. Hosted Windows images include PowerShell and
  Git; install `rg` in the pipeline step when the agent does not provide it.
- A tunnel address the agents can reach. Agents are not on the control-plane
  host, so an in-cluster address will not work.
- The control plane must be able to reach `https://agent.buildkite.com` to
  verify runner OIDC tokens.

## Create the pipeline

### Hosted Linux agents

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

### Linux runner binary

A Linux agent that cannot run the image can download the release binary
instead. The control plane passes `DSH_YAWN_RUNNER_VERSION` with the build;
never pin a version in the pipeline.

```yaml
steps:
  - label: dsh sandbox
    command: |
      set -euo pipefail
      case "$$(uname -m)" in
        x86_64) arch=amd64 ;;
        aarch64|arm64) arch=arm64 ;;
        *) echo "unsupported architecture: $$(uname -m)" >&2; exit 1 ;;
      esac
      dir="$(mktemp -d)"
      curl -fsSL -o "$$dir/dsh-yawn-runner-linux-$$arch" \
        "https://github.com/zhming0/dsh-yawn/releases/download/$${DSH_YAWN_RUNNER_VERSION}/dsh-yawn-runner-linux-$$arch"
      curl -fsSL -o "$$dir/dsh-yawn-runner-linux-$$arch.sha256" \
        "https://github.com/zhming0/dsh-yawn/releases/download/$${DSH_YAWN_RUNNER_VERSION}/dsh-yawn-runner-linux-$$arch.sha256"
      (cd "$$dir" && sha256sum -c "dsh-yawn-runner-linux-$$arch.sha256")
      mv "$$dir/dsh-yawn-runner-linux-$$arch" "$$dir/dsh-yawn-runner"
      chmod +x "$$dir/dsh-yawn-runner"
      export PATH="$$dir:$$PATH"
      export DSH_YAWN_STATE_DIR="$$HOME/.dsh-yawn"
      export CREDENTIAL_SOCKET="$$DSH_YAWN_STATE_DIR/credentials.sock"
      exec "$$dir/dsh-yawn-runner"
    checkout:
      skip: true
    timeout_in_minutes: 240
    agents:
      queue: your-linux-queue
```

Variables meant for the shell use `$$` so Buildkite pipeline interpolation
leaves them for the job. Set `queue` to your Linux queue. The runner always
uses `/workspace` as its volume root and creates
`/workspace/.dsh-yawn/apt-cache/partial` during setup, so the agent user must
be able to write `/workspace`; on a self-hosted agent, provision it for that
user before the first build, and keep any profile `workspace` override inside a
directory the user can write.

The binary runs as the agent's user on the agent's own filesystem. Use it only
on disposable agents that start each job with a fresh `HOME`, `/workspace`, and
profile workspace: the runner records setup completion under
`DSH_YAWN_STATE_DIR` and serves Git credentials on a socket there, so a reused
agent would skip setup or share the socket between jobs. On a shared
self-hosted agent, use the Docker image instead.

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
`/tmp/dsh-yawn/repository` because macOS `/` is read-only, and one with
`platform: windows` defaults to `C:\dsh-yawn\repository`. Mark the platform so
the model receives the right shell and environment instructions:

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

### Hosted Windows agents

Windows agents run the native PowerShell runner binary. The agent's default
shell is batch, so the pipeline step invokes `powershell` explicitly. The step
also installs `rg` when the agent does not already have it (the hosted Windows
image has Chocolatey):

```yaml
steps:
  - label: dsh sandbox
    command: |
      powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -Command "$$ErrorActionPreference = 'Stop'; $$version = $$env:DSH_YAWN_RUNNER_VERSION; $$dir = Join-Path $$env:TEMP ('dsh-yawn-runner-' + [guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $$dir | Out-Null; $$base = 'https://github.com/zhming0/dsh-yawn/releases/download/' + $$version + '/'; Invoke-WebRequest -UseBasicParsing -Uri ($$base + 'dsh-yawn-runner-windows-amd64.exe') -OutFile (Join-Path $$dir 'dsh-yawn-runner.exe'); Invoke-WebRequest -UseBasicParsing -Uri ($$base + 'dsh-yawn-runner-windows-amd64.exe.sha256') -OutFile (Join-Path $$dir 'runner.sha256'); $$expected = (Get-Content (Join-Path $$dir 'runner.sha256')).Split()[0].ToLower(); $$actual = (Get-FileHash (Join-Path $$dir 'dsh-yawn-runner.exe') -Algorithm SHA256).Hash.ToLower(); if ($$actual -ne $$expected) { throw 'runner checksum mismatch' }; if (-not (Get-Command rg -ErrorAction SilentlyContinue)) { choco install ripgrep -y | Out-Null; if ($$LASTEXITCODE -ne 0) { throw 'ripgrep install failed' }; $$env:PATH = (Join-Path $$env:ProgramData 'chocolatey\bin') + ';' + $$env:PATH }; if (-not (Get-Command rg -ErrorAction SilentlyContinue)) { throw 'rg not found on PATH' }; $$env:PATH = $$dir + ';' + $$env:PATH; $$env:DSH_YAWN_STATE_DIR = Join-Path $$HOME '.dsh-yawn'; $$env:CREDENTIAL_SOCKET = Join-Path $$env:DSH_YAWN_STATE_DIR 'credentials.sock'; & (Join-Path $$dir 'dsh-yawn-runner.exe')"
    checkout:
      skip: true
    timeout_in_minutes: 240
    agents:
      queue: your-windows-queue
```

Set `queue` to your Windows queue. The step downloads the runner and its
checksum from the release named by `DSH_YAWN_RUNNER_VERSION`; never pin a
version in the pipeline. Shell commands inside the sandbox run in Windows
PowerShell, and the setup hook is `.agents/setup.ps1` (`.cmd`, `.bat`, and
`.exe` are also accepted).

A Windows profile defaults to `C:\dsh-yawn\repository`; override `workspace`
if that directory is not writable on a self-hosted agent:

```yaml
profiles:
  windows:
    backend: buildkite
    organization: acme
    pipeline: dsh-yawn-windows
    controlPlaneUrl: wss://dsh.example.com/tunnel
    platform: windows
```

Interactive terminals and PTC are Linux-only; Windows refuses both.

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
the organization and pipeline slugs and the API token. The control plane URL
runners dial is prefilled from the page's address (such as
`wss://dsh.example.com/tunnel`) and stays editable if runners reach the tunnel
by another route. The control plane uses
that token to resolve the organization and pipeline UUIDs from the Buildkite
API on first use and caches them under `stateDir/buildkite-identities.json` by
organization and pipeline slug, so a later slug rename or reuse does not
silently point an existing profile at another pipeline. If the slug now
resolves to a different organization or pipeline, provisioning fails before
creating a build. The page stores the token write-only on the control plane.
No restart is needed.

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
clones the repository, runs `.agents/setup` (`.agents/setup.ps1` on Windows),
and gets both back, with the checkpoint commit undone so changes are
uncommitted again.

Kept: the branch, its commits, every tracked or untracked file, and the
artifacts folder up to 64 MiB. Lost: ignored files, installed tools and
packages, other local branches, stashes, and which changes were staged. Put
what the session needs into `.agents/setup` (or `.agents/setup.ps1`) so the
next build recreates it.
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
with `GITHUB_TOKEN`. Breaking changes and migration steps are in
[UPGRADING.md](../../UPGRADING.md).
