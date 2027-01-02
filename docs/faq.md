# FAQ

### What does the quick-start command do?

The [README's quick start](../README.md#quick-start) runs the control plane in
one Docker container and starts sandboxes as sibling containers through your
Docker daemon.

- The Docker socket mount lets the control plane start sibling sandbox
  containers. The image's entrypoint joins the socket's group and drops root
  before dsh starts, so the command needs no `--group-add` and no host-side
  group lookup.
- `DSH_YAWN_BIND_ALL=1` makes dsh listen on the container address so the
  published port reaches the Web UI. `DSH_YAWN_PASSCODE` is the passcode login;
  the image refuses to start without a sign-in mode.
- The sandbox profile needs only `backend: docker`: the runner image defaults
  to the tag matching the control plane, and runners dial back through
  `host.docker.internal` on the published tunnel port 8081.
- The Web UI's edits persist into `/data/.dsh/profiles/web/cordis.patch.yml`
  inside the container if you would rather edit them directly.

### When should I use a separate session instead of a subagent?

Use a **subagent** when it needs to see your current checkout, including
uncommitted edits. It works in the parent session's sandbox during the
current turn. For example, ask it to review a change you just made.

Use a **separate coding session** when the task needs its own checkout or
a different runner. For example, ask one agent to reproduce a bug on Linux
and another on Windows. Each session has its own sandbox and appears in the
Web UI, so you can follow up directly even after the parent turn ends.

### How do users sign in?

Set `DSH_YAWN_PASSCODE` (Docker) or `auth.passcode` (Helm), open the control
plane's address, and enter the passcode. The control plane serves `/login` and,
after a correct passcode, mints its own signed session cookie. The stock
launch-token provider is disabled in both sign-in modes, so no launch token
reaches the browser or the log; the session cookie lasts 30 days, so a browser
signs in once.

The Helm chart can use OIDC instead: set `auth.mode=oidc` and configure
`auth.oidc.issuer`, `clientId`, and an email or domain allowlist. The control
plane runs the authorization code flow itself; there is no oauth2-proxy sidecar.

`email_verified: false` or a missing claim is accepted by default; set
`auth.oidc.allowUnverifiedEmail=false` if the issuer must assert `true`.

The stock launch-token provider is disabled in both modes: there is no
`/launch-token` route and `?token=` on the index is refused. The signing key
for our session cookie lives at `$HOME/.dsh/.yawn-auth-key` on the data volume,
so sessions survive a host restart; deleting that file signs everyone out.
Details: [`control-plane.md`](control-plane.md#expose-the-web-ui).

### What is a sandbox's lifecycle like?

```text
new session -> start sandbox -> clone and set up repository -> run tools
                                                            |
                                                            v
follow-up <- wake with the same /workspace <- hibernate after idle
                                               |
                                               v
                                      delete after expiry
```

The first prompt claims a sandbox, clones the repository into
`/workspace/repository`, and runs the repository's `.agents/setup` hook. (A
session on the `chat` preset never claims one: it has no file or shell tool,
so it runs on the control plane alone.) After
ten idle minutes the sandbox hibernates: compute stops and `/workspace`
survives. Docker restarts the container it stopped, so its whole filesystem is
still there and setup does not run again. Kubernetes rebuilds the pod around
the surviving volume, so the next prompt gets a new machine with the same
`/workspace`, and setup runs again there to put back what the repository
declares. After seven days idle it is deleted.
Archiving a session skips the clock: its sandbox and storage are deleted at
once. Unarchiving keeps the session log but does not restore the sandbox, so
the next turn starts in a fresh sandbox.
Details: [`control-plane/README.md`](../control-plane/README.md#idle-and-hibernation).

### What happens if a sandbox cannot hibernate?

A Buildkite build cannot be paused, so that backend checkpoints instead: the
working tree is committed, the commits `origin` does not have are written to a
Git bundle in the control plane's state directory, the session's artifacts
folder beside the workspace is tarred beside it, and the sandbox is
destroyed. The next prompt provisions a fresh sandbox, clones, runs
`.agents/setup`, and unpacks both. Kept: the branch, its commits, every tracked
or untracked file, and the artifacts folder. Lost: ignored files, installed
tools, and which changes were staged. Docker and Kubernetes hibernate properly.
Details:
[`control-plane/README.md`](../control-plane/README.md#idle-and-hibernation).

### How does the runner talk to the control plane?

It dials out. Every runner opens one WebSocket to the control plane's tunnel
listener and authenticates with a runner token the control plane generated; all
RPCs then flow control-plane → runner over that runner-initiated connection.
Nothing ever connects into a sandbox, and sandboxes accept no ingress at all.
Runners outside the cluster reach the same listener through a `/tunnel` path on
the Ingress that fronts the Web UI.
Details: [`runners/kubernetes.md`](runners/kubernetes.md#security-model),
[`control-plane/README.md`](../control-plane/README.md#tunnel).

### Why a distribution instead of just a dsh plugin?

The plugin coordinates sessions on the control plane, but commands and file
edits happen inside each sandbox. That requires a runner in every sandbox,
so DSH Yawn ships the control plane and runner together.

### Can I still install plugins?

Yes, from the Web sidebar's **Plugins** page, or with
`dsh plugin --profile web add <package>` (on Kubernetes, `kubectl exec` into
the control-plane pod). The page installs, enables, disables, and removes
bundles, and lists the official bundles the installation ships switched off.
Installed bundles live in the profile on the data volume; an image upgrade
keeps them, refreshing only the packages the image ships (the control plane
and its Web bundles, including the PR panel and mobile UI). Caveats:

- a package without `dsh.bundle.patch` installs as a plain dependency and
  wires up nothing;
- if the upgrade cannot refresh the profile, the seed keeps the manifest it
  was working from as `package.json.before-reseed`, reseeds the profile from
  the image so the pod still starts, and says so in the pod log. The next boot
  merges that manifest back in and retries, so a transient failure repairs
  itself; if the refresh keeps failing, copy the kept file over `package.json`
  and run `pnpm install` in the profile;
- installed bundles run in the control-plane process, outside every sandbox,
  with the control plane's access to sessions and credentials. The Plugins
  page is operator access: admit to the Web UI only people you would give
  that to. The page can also switch this package's own bundle off; switch it
  back on there if that happens;
- Web sessions mount their tools through agent presets. Since dsh 0.1.7 a
  bundle patch _could_ restate a preset, but this package does not: the stock
  tool rows already run inside the sandbox, and staying off the preset rows
  keeps that true across dsh upgrades.

### Can I edit a plugin I made in another session?

Yes, if it was installed from a Creator session's workspace. The control
plane snapshots it under `$DSH_HOME/creator-plugins` on install, in a
per-package directory whose name is a safe form of the package name plus a
short hash. In a later Creator session, `plugin_source list` finds it and `plugin_source checkout`
copies its installed version into that session's workspace; edit the copy and
run `plugin_manager install_bundle` on the directory to store and install the
next version. A new tarball path normally replaces the installed version
directly; if it answers `already-installed`, remove the bundle first and
retry. The original sandbox can be gone, and the source survives a
control-plane restart and an image upgrade. The `plugin_source` tool is
Creator-only; standard keeps its stock tool list. A plugin installed from npm
or Git is not stored this way — get its source from that package or
repository. Uninstalling the plugin from the Plugins page also deletes the
stored source; a copy already checked out in a session's workspace remains. To
share a stored plugin, push the checked-out directory to a Git host or publish
it to npm.
