---
name: dsh-upgrade
description: Prepare and implement a dsh version bump in dsh-yawn without breaking the sandbox architecture
---

# Upgrade dsh

Use this when moving `control-plane/package.json` to a newer `@deepseek-ai/dsh-*`
release. The upgrade is a compatibility change, not a routine dependency bump:
dsh is pre-1.0 and its plugin surfaces move. Read the target package, not only
the release note.

## 1. Read the target, not the release note

```bash
cd "$(mktemp -d)"
npm pack "@deepseek-ai/dsh@<target>"
tar xzf ./*.tgz
```

Read `package/docs/upgrade-guide/README.md` and every guide from the version
you are leaving through the target. The guides are generated per release and
are the only complete list of breaking changes. Then read the README and
`lib/types` of every package this repo implements or wraps:

- `dsh-fs`, `dsh-shell`, `dsh-subprocess` — the three capability seams. Do not
  assume they changed; diff the type declarations.
- `dsh-working-directory`, `dsh-sandbox-policy`, `dsh-file-reference`,
  `dsh-api-workspace-files`, `dsh-api-terminal-controller` — the rows this
  repo wraps.
- `dsh-client-connection`, `dsh-host-webserver`, `dsh-host-authentication-token`
  — auth and route admission.
- `dsh-tools`, `dsh-agent`, `dsh-session`, `dsh-mcp-client`,
  `dsh-ptc-runtime-node`, `dsh-client-ui-*` — APIs this repo uses directly.

Diff the target against the pinned release:

```bash
for pkg in ...; do diff -rq old/$pkg/lib/types new/$pkg/lib/types; done
```

A README diff is usually the fastest way to find a changed contract.

## 2. Gate on Node before changing code

dsh may raise `engines.node`. Check what our control plane and runner pin, and
whether the new floor is actually usable:

```bash
node -v
grep -n "node" mise.toml control-plane/Dockerfile runner/Dockerfile
```

The control plane runs a Connect HTTP/2 client over a custom socket
(`control-plane/src/core/runner-client.ts`). Node 24.20.0 through at least
24.22.3 carry the `ERR_STREAM_PREMATURE_CLOSE` regression
(nodejs/node#65677); the fix, nodejs/node#67553, may not be in a published
release. Do not raise the Node pin just because dsh's `engines` says so. If the
new floor is inside the regression window, either wait for a release with the
fix, patch `@connectrpc/connect-node` deliberately, or keep the old Node and
record the deviation in `mise.toml` and the Dockerfiles. Verify with the
issue's repro on the exact binaries before choosing.

## 3. Trial-install before touching the repo

Copy `control-plane/` to a scratch directory, bump the pins there, and run
`tsc` and `vitest` first. This separates "the seam broke" from "the package
graph broke".

- Bump every `@deepseek-ai/dsh-*` pin in `dependencies`, `devDependencies`, and
  `peerDependencies` together; `tests/dsh-version.test.ts` enforces one
  version.
- Cordis and schemastery move with dsh. Bump `@deepseek-ai/cordis`,
  `@deepseek-ai/schemastery`, and the Cordis plugins (`loader`, `include`,
  `group`, `timer`) to the versions dsh itself depends on. Check
  `pnpm peers check` after install.
- Keep one `@deepseek-ai/cosmokit` in `pnpm-workspace.yaml`; a second copy
  leaks into declaration output as TS2742.
- Expect the expanded peer graph: dsh packages moved many packages to
  `peerDependencies`; add the ones needed for local type-check to
  `devDependencies`/`peerDependencies`.

If a trial type-check leaves only one subsystem failing, that subsystem is the
real migration; everything else is mechanical.

## 4. Auth and route admission

This is the most common architectural break. Since 0.2.2-rc.3 dsh routes
default to `auth: 'required'`, `connection.authorizeIndex` /
`authenticatedUrl` / `requestRejection` are gone, and the stock
`authentication-token` provider owns the launch-token URL and cookie.

For this repo's passcode/OIDC rows:

- Register a `ConnectionAuthentication` provider that verifies this
  deployment's own signed cookie and returns one owner Peer. Do not reuse
  dsh's private cookie format.
- Persist the signing key under `$DSH_HOME` so a restart does not sign users
  out.
- Mark `/login`, `/logout`, and `/healthz` `auth: 'anonymous'`.
- Handle `/` in a `webserver/request` listener before admission: redirect a
  missing cookie to `/login`, 403 an untrusted Host, and keep the cross-site
  "reopen from this origin" page.
- Handle OIDC and MCP OAuth callbacks in `webserver/request`; they are
  cross-site navigations and never reach a normal route. Check the Host by
  calling `connection.admit()` with only `sec-fetch-site` removed.
- Disable the stock `authentication-token` row in the sign-in `--patch`
  overlays; otherwise its launch-token URL is a second, unauthenticated front
  door. Never disable it in the base bundle patch, or the dev harness loses
  its login.

## 5. The other recurring seams

- **Working directory**: dsh 0.2.3 removed the `working_directory` model tool.
  The service still exists; the wrapper still maps `get`/`ensure`/`set`.
  Session creation now canonicalizes the header cwd through `fs.resolve`
  before the new Agent exists. A remote filesystem that calls
  `requireInitiator()` must answer that call in the host world: both the Web
  UI's New Session request (no initiator) and the `create_session` tool, whose
  call still inherits the calling agent's initiator, go through it. The
  `sandbox-session-controller` row clears the initiator around
  `sessionController.create`; check both paths after an upgrade, or New
  Session fails with `no initiating agent is active` and `create_session`
  resolves in the caller's sandbox. In 0.3 the
  `Current working directory` line and its pre-request check moved to the
  separate `dsh-working-directory-context` plugin, which `dsh-base` mounts;
  wrapping the live `workingDirectory` service still maps the value.
  Host-side worktree/forge features assume a host workspace and are not
  compatible with sandboxed sessions.
- **Tool registries**: `ctx.tools.schemas()`/`definitions()` are gone. Use
  `getAll(scope)` and `get(name, scope)`. Per-agent registration still works,
  but PTC roots expose only `run_code`; verify restrictions under PTC.
- **Session store and model catalog**: since 0.2.3-alpha.4,
  `@deepseek-ai/dsh-session` is a library and `@deepseek-ai/dsh-session-store`
  is the plugin providing `ctx.sessions`; a composition naming the old package
  as a plugin fails to start. Type-only `Session` imports and `SessionId` stay
  in `dsh-session`. The Session controller no longer has `modelCatalog`; host
  code reads `ctx.modelController.catalog()` and client code calls
  `remote.models.catalog()`.
- **MCP**: `StreamableHttpConfig` gained `toolLoading` and
  `catalogDescriptionMaxLength`. The stock `mcp-manager` now also owns
  connectors; this deployment keeps its own fleet and the stock manager off.
- **PTC**: default execution mode changes (0.2.3: `persistent-in-memory`, a
  scoped REPL per live agent). Follow upstream's default unless there is a
  concrete reason not to. Know that hibernation kills the child and clears its
  variables; PTC state is best-effort and never saved. A custom
  `bootstrapPath` must speak the new protocol version (protocol 6 in 0.3, with
  the optional `disableNodeApi` boot field); bump `DSH_PTC_RUNTIME_VERSION`
  with the dsh pin.
- **Client**: Web/Desktop move React majors; `ui-slots`, `ui-primitives`, and
  `ui-dockkit` became dynamic packages. Source usually still compiles; rebuild
  the bundle and test the Web UI. Update `pnpm-workspace.yaml`'s `react-dom`
  override too.
- **Execution hosts**: 0.3 renamed the execution-environment stack to
  `exec-host`: `ctx.execHosts`, `tool-exec-host`, `client-ui-exec-host`,
  `fs-exec-host`, `ToolDefinition.host`, `exec.host`, `ctx.tools.setHosts`,
  and `HOST_UNSUPPORTED` / `HOST_UNAVAILABLE`. Stock file, search, shell, and
  PTC tools declare `host: 'bound'`; if a profile composes `tool-exec-host`,
  they run through an SSH/local host instead of the session's
  `fs`/`subprocess`. Default bundles do not mount it, and this deployment must
  keep it that way: it would move bound tools off the sandbox while the Web
  file tree and terminals stay local. Machine-independent custom tools should
  declare `host: 'independent'`. The upstream
  `fs-ssh`/`subprocess-ssh`/`sandbox-ssh` providers are reference
  implementations of the same three seams without provisioning or hibernation.
- **Host-side features**: office/document tools, CUA, IM/connectors,
  `dsh-exec-host`/SSH, worktrees, and forge assume a host workspace or run
  outside the sandbox. Decide explicitly; do not enable them by default. The
  Office kit parses untrusted workspace files on the control-plane host.

## 6. Verify

Run the repo's full gate:

```bash
pnpm check
pnpm lint
pnpm format:check
pnpm test
pnpm build
(cd runner && go test -race ./... && golangci-lint run && go build ./...)
```

Then build the control-plane image and run `.buildkite/steps/check-control-plane-image`
(or the equivalent commands): it checks the loopback/bind behavior and the
passcode/OIDC rows against the image's own package. For auth, sandbox, MCP, or
tool changes, follow `docs/e2e-testing.md` and drive a real session with
`node scripts/dev.mjs start`; a unit test cannot prove the tunnel or the
browser gate.

Update `control-plane/ARCHITECTURE.md` and `README.md` for every behavior you
changed, and `mise.toml`/Dockerfiles for any tool pin you moved. If the upgrade
changes a profile or setting users must migrate, add a section under
`## Unreleased` in `UPGRADING.md`. Keep the upgrade in one commit and open one
PR.
