# Upgrading DSH Yawn

This file records breaking changes and their migration steps, newest first. Each
version heading names the release that introduced the change below it; read
every section newer than the version you run. Add a pending change under
`## Unreleased` at the top; the release process renames that heading to the
release version after the release. Release notes link to the matching change
heading. The normal upgrade procedure is in
[the control plane page](docs/control-plane.md) and the runner pages
([Kubernetes](docs/runners/kubernetes.md) and
[Buildkite](docs/runners/buildkite.md)).

## Unreleased

### Code review page hidden

The Web UI hides the top-level Code review page and its sidebar entry added
by dsh's optional Change requests & worktrees plugin. The plugin's
change-request panel and worktree features remain available; no profile change
is needed.

## 2026.12.31-1044846

### Native Remote connection disabled

The bundle disables dsh's native Remote connection row. Users sign in through
the deployment's passcode or OIDC row and are unaffected; browsers that signed
in through Remote connection must sign in again with passcode or OIDC, and
existing Remote login links no longer work.

## 2026.12.27-1052331

### dsh 0.4.0-rc.1: workspace storage v3 and Session environment records

This release ships dsh 0.4.0-rc.1. On its first start, dsh rewrites
`$DSH_HOME/storages/workspace.json` and `schedule.json` to version 3: a
Workspace now owns a default environment that lists its folders instead of
naming one directory. It also records an `environment/change` event on a
Workspace Session's first turn. Earlier releases refuse the rewritten stores
and a Session log containing that event.

For a forward upgrade nothing needs to be edited; the rewrite is automatic.
If a rollback to an earlier image must stay possible, stop the control plane
and copy the data volume (`/data` in the container image) before the first 0.4
start. To roll back, restore that copy, including `$DSH_HOME/storages` and
`$DSH_HOME/sessions`, then start the older image.

The Edit workspace dialog still renames a Workspace; its **Add folder** action
is not offered in this deployment, because a sandbox mirrors only the
Workspace's main folder.

The sidebar now searches Session titles and content (user prompts, responses,
thinking, tool calls and results). Its disposable index lives under
`$DSH_HOME/cache/session-search`.

Session titles, translation, and Timeline reports now prefer DeepSeek Flash
through a configured DeepSeek API key before the primary model. With dsh's
stock `session-log-deepseek` row enabled (the default), those auxiliary
requests can upload pending Session events to the DeepSeek API even when the
primary model uses another provider. Set `enabled: false` on the
`session-log-deepseek` row in the profile patch to stop that upload.

Custom bundles should rename associated Cordis service keys from `.` to `:`
(for example `remote.settings` to `remote:settings` and
`connection.authentication` to `connection:authentication`); dsh still accepts
the old keys for now. dsh 0.4 also removes the workflow and Ralph tools and the
`agent-tool-presentation` selector; update custom plugins or profile patches
that name them.

The PTC Node runtime now always runs `scoped-repl`; remove custom
`executionMode`, `scriptPersistence`, and `replScoped` settings from profile
patches. Custom plugins that augment `MessageSourceMap` must declare the
interface on `@deepseek-ai/dsh-llm/types` instead of `@deepseek-ai/dsh-llm`.
The Workspace Files RPCs now take a Session id and an absolute
`WorkspaceLocation`; custom clients and `workspaceFileScope` consumers need
the corresponding update.

The bundle disables dsh 0.4's new Web product analytics and its exporter, so
this release keeps the previous Web behavior of not reporting interaction or
host-environment records to the product collector.

## 2026.12.24-1125157

### Sandbox web previews removed

The sandbox preview feature is removed, including the `preview.domain`,
`preview.port`, and `preview.bind` settings, the preview listener and relay,
the runner's HTTP proxy RPC, and the Sandbox tab's preview and listening-port
links. Remove any `preview` section from the sandbox-manager row configuration.
To show a result from a sandbox, record a video or take a screenshot and share
it in the conversation.

## 2026.12.23-1120048

### Buildkite runners use job OIDC tokens

Older releases wrote the control plane's shared registration token into a
Buildkite cluster secret and mapped it into the job. The shared token is still
accepted for Docker and Kubernetes runners, so stopping the Buildkite secret
write does not by itself revoke the copy an old pipeline job can read. Finish
the migration on every control plane and Buildkite pipeline:

1. Update each Buildkite pipeline step to the OIDC shape in the
   [Buildkite runner guide](docs/runners/buildkite.md#create-the-pipeline):
   replace its `secrets:` mapping with the standard Buildkite job environment
   and agent binary. The runner requests OIDC tokens itself; a self-hosted
   Docker step must forward `BUILDKITE_AGENT_ACCESS_TOKEN`,
   `BUILDKITE_JOB_ID`, and `BUILDKITE_AGENT_ENDPOINT` and make
   `buildkite-agent` available in the container.
2. Delete the legacy Buildkite cluster secrets: `DSH_YAWN_REGISTRATION_TOKEN`
   and any custom key an old profile named with `secretKey`. Remove `secretKey`
   from profile configuration. The control plane resolves the profile's
   organization and pipeline UUIDs from the Buildkite API with the profile
   token and caches them. If the existing API token predates the resolver
   scopes, grant `read_organizations` and `read_pipelines`; otherwise the
   pre-provision identity check fails without creating a build. If a profile
   pins `image` to an older runner image, clear the override or update it to an
   OIDC-capable runner image matching the control-plane release.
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
   [Registration token](control-plane/README.md#registration-token). This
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

## 2026.12.18-1133133

### dsh 0.3.0-rc.3: Computer use and the chat preset

This release ships dsh 0.3.0-rc.4. dsh 0.3.0-rc.3 turns the built-in Computer
use setting on by default on macOS and Windows, and limits the stock `chat`
preset to `web_search` and `web_fetch` without a working-directory line. The
disabled rows still keep Computer use off, and a profile patch that replaces
`preset-chat.config.plugins` retains its own list.

## 2026.12.14-1112534

### dsh 0.3.0-rc.2: Computer use replaces the CUA bundle

dsh 0.3.0-rc.2 replaces the optional `@deepseek-ai/dsh-cua-bundle` with a
built-in Computer use setting that operates the dsh host's desktop. This
deployment disables that setting and its runtime rows; a profile that had the
old bundle selected is migrated to the disabled setting on its first boot.

## 2026.11.12-1090505

### dsh 0.2.2: standalone worktree plugin removed

dsh 0.2.2 folds the Git worktree entry into change requests and worktrees. If
the profile enabled the standalone
`@deepseek-ai/dsh-experimental-tool-worktree` plugin, remove it from
`dsh.profile.bundles` before upgrading.

## 2026.10.19-1120149

### Built-in sign-in replaces the launch token

This release removes the launch-token sign-in path and the oauth2-proxy
sidecar. The change is intentionally fail-closed: the Helm chart refuses the
old values, the image refuses to start without a sign-in mode, and the old
browser token URL is refused instead of falling back to a token login.

### Removed and replaced

| Removed | Replacement |
| --- | --- |
| `/launch-token` and `?token=` browser login | `/login` with a passcode or OIDC |
| `controlPlane.launchToken` | `auth.mode: passcode` or `auth.mode: oidc` |
| `oidc.enabled` / `oidc.*` | `auth.mode: oidc` plus `auth.oidc.*` |
| oauth2-proxy sidecar and port 4180 | control-plane Service on port 3000 |
| `/oauth2/callback` | `/oidc/callback` |
| `OAUTH2_PROXY_*` Secret keys | `auth.oidc.clientSecret` or `auth.oidc.existingSecret` |

The dsh process still uses its internal launch token to mint the browser
cookie. That token is no longer exposed to users or reachable through a
browser route. `/connect?token=` remains an internal dsh API path, not a login
method.

### Docker or VM

Pick one sign-in mode and set it on the container.

Passcode (minimum 8 characters):

```sh
export DSH_YAWN_PASSCODE="$(openssl rand -base64 18)"
```

OIDC:

```sh
export DSH_YAWN_OIDC_ISSUER="https://idp.example/realms/acme"
export DSH_YAWN_OIDC_CLIENT_ID="dsh-yawn"
export DSH_YAWN_OIDC_CLIENT_SECRET="…"          # omit for a public PKCE client
export DSH_YAWN_OIDC_REDIRECT_URL="https://dsh.example.com/oidc/callback"
export DSH_YAWN_OIDC_ALLOWED_DOMAINS="example.com"
```

Remove `DSH_YAWN_CONTROL_PLANE_LAUNCH_TOKEN_ROUTE` if it is set. Keep
`DSH_YAWN_BIND_ALL=1` when a published port must reach dsh. Users now open `/`
and sign in at `/login`; there is no token to copy from the log.

OIDC redirect URLs changed from the proxy's `/oauth2/callback` to
`https://<auth.hostname>/oidc/callback`. Register that exact URL at your
identity provider.

### Helm

The chart fails on the old `oidc.*` block and on
`controlPlane.launchToken: true`. Remove both before upgrading. Helm keeps
unknown values, so a stale OIDC block would otherwise be ignored and could
silently change the sign-in mode. Put OIDC settings under `auth.oidc` and set
`auth.mode: oidc`; `auth.mode` defaults to `passcode`.

#### Passcode install

```yaml
auth:
  mode: passcode
  passcode: choose-a-long-passphrase
  hostname: dsh.example.com
```

`auth.passcode` must be at least 8 characters. Use `auth.existingSecret` and
`auth.secretKey` if you rotate the passcode outside Helm.

#### OIDC install

Old values such as:

```yaml
oidc:
  enabled: true
  hostname: dsh.example.com
  emailDomains: your-company.com
```

become:

```yaml
auth:
  mode: oidc
  hostname: dsh.example.com
  oidc:
    issuer: https://idp.example/realms/acme
    clientId: dsh-yawn-control-plane
    clientSecret: …
    allowedDomains: [your-company.com]
    # default true; set false to require email_verified: true
    allowUnverifiedEmail: true
```

Migration notes:

- `oidc.hostname` becomes `auth.hostname`. OIDC requires it because it is both
  `--trusted-host` and the default redirect URL host.
- `oidc.emailDomains` becomes `auth.oidc.allowedDomains`. Domains are exact
  after `@`; wildcard `*` is not accepted. `auth.oidc.allowedEmails` is also
  accepted, and at least one of the two is required.
- The old oauth2-proxy Secret (`OAUTH2_PROXY_*` keys) is not read. Put the
  client secret in `auth.oidc.clientSecret`, or create a Secret with one
  `clientSecret` key and set `auth.oidc.existingSecret`.
- The proxy's separate `/oauth2/callback` and `4180` port are gone. Register
  `https://<auth.hostname>/oidc/callback`.
- If an Ingress or Gateway fronts a default ClusterIP Service, set
  `auth.hostname`; otherwise dsh rejects the public Host with 403.
- `auth.oidc.allowUnverifiedEmail` defaults to `true`, so
  `email_verified: false` or a missing claim is accepted. Set it to `false` to
  require `email_verified: true`.

## 2026.9.13-1074401

### Kubernetes runner: agent-sandbox v0.5 migration

The Kubernetes runner is pinned to agent-sandbox v1.0.2. If you are upgrading
from v0.5.x, follow the
[agent-sandbox migration guide](https://github.com/kubernetes-sigs/agent-sandbox/blob/v1.0.2/docs/api-migration-guide.md)
before installing the v1.0.2 controllers; see the
[Kubernetes runner guide](docs/runners/kubernetes.md#install-the-controllers).
