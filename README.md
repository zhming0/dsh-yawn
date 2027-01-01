# DeepSeek Harness Yawn

<p align="center">
  <img src="docs/logo.png" alt="Project logo" style="max-width: 100%; width: 200px;" />
</p>

<p align="center">
  <strong>Always-on, self-hosted DeepSeek Harness</strong><br>
  Run agents in parallel, with a separate sandbox for every coding session.
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/hero-dark.svg">
    <img alt="You hand one DeepSeek Harness agent a task from your laptop: uploads fail for some users, find out why and fix it. You close the lid. On your always-on infrastructure, the agent splits the work between three more agents, each in its own sandbox, and passes what one finds to the others. They find the cause and push a fix, and your phone shows it is ready for review. Close the lid and yawn." src="docs/hero-light.svg" width="960">
  </picture>
</p>

https://github.com/user-attachments/assets/a3153712-b86d-4bc5-aacd-d93ce32a0627

## Why

Run [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) on
your laptop and you have to keep it awake. Add more agents and they compete
for the same CPU and memory. You end up watching terminals and passing
results from one agent to another.

**One developer. A fleet of agents.**

Host DSH Yawn on a server and your agents keep working while you're away.
Run as many sessions as your infrastructure allows, and pick up where you
left off from any browser.

*Close the lid and yawn.*

## Features

- 🧭 **Cross-session delegation** — Agents can start independent sessions, assign tasks, and collect results.
- 📦 **Per-session sandboxes** — Give each coding session its own Docker container, Kubernetes pod, or Buildkite build.
- 🌐 **Cross-platform runners** — Run on Linux, macOS, or Windows via Buildkite.
- 🛠️ **Repository-first workspaces** — Choose a repo, not a local folder. Each sandbox gets its own checkout.
- 💤 **Hibernation** — Idle sessions on Docker and Kubernetes hibernate to free up compute.
- 📝 **Agent instructions** — Add global or workspace rules in the Web UI on top of your repo's `AGENTS.md`.
- 🔌 **MCP** — Configure servers once and choose which ones to use per session.
- 🔑 **Secrets** — Set credentials globally or override them by workspace.
- 🖥️ **Browser tools** — Browse sandbox files, play videos, and open a terminal.
- 🔐 **Sign-in** — Use a passcode or configure OIDC with Helm.

Everyone signed in to the same control plane shares access to sessions and credentials.

## Requirements

For the local quick start, you need Docker, OpenSSL, and a model API key.
For remote access, host the control plane on a Docker VM or Kubernetes and
expose the Web UI on your network. Add Git credentials for private repos or
pushes. See the [installation guide](docs/installations.md).

## Quick start

Try parallel sessions on one machine. The control plane runs in Docker and
starts a separate container for each coding session.

```sh
export DSH_YAWN_PASSCODE="$(openssl rand -base64 18)"
printf 'passcode: %s\n' "$DSH_YAWN_PASSCODE"

docker run -d --name dsh-yawn \
  -p 127.0.0.1:3000:3000 -p 8081:8081 \
  -e DSH_YAWN_BIND_ALL=1 \
  -e DSH_YAWN_PASSCODE \
  -v dsh-yawn-data:/data \
  -v /var/run/docker.sock:/var/run/docker.sock \
  ghcr.io/zhming0/dsh-yawn-control-plane
```

1. Open <http://localhost:3000/> and enter the passcode printed above.
2. **Settings → Sandboxes → New profile**: `name: standard`, `backend: docker`.
3. Add a model credential in the Web UI settings.
4. Choose **New session → Add workspace…** and paste an HTTPS repository URL
   from GitHub, GitLab, or another Git host.
5. Start one coding session in that workspace and send this prompt:

   > Start two independent sessions in this workspace, not subagents. Run them in parallel.
   > Ask one to map the main entry points and the other to identify the
   > test commands. When both report back, combine their findings into a
   > short getting-started guide with links to the relevant files.

   Subagents share their parent's sandbox. These two sessions each get their
   own sandbox. Open either session in the Web UI to follow up directly.
   [When should I use a separate session instead of a subagent?](docs/faq.md#when-should-i-use-a-separate-session-instead-of-a-subagent)

See the [FAQ](docs/faq.md#what-does-the-quick-start-command-do) for the Docker flags.

**Clean up a disposable install.** Save any work you want to keep first.
This deletes **all** `dsh.session` containers on the Docker daemon, including
stopped ones, plus the control plane and its data (sessions, settings, and
credentials). On a shared daemon, archive just your test sessions in the Web
UI first and skip the `for` loop.

```sh
docker rm -f dsh-yawn
for id in $(docker ps -aq --filter label=dsh.session); do
  docker rm -fv "$id"
done
docker volume rm dsh-yawn-data
```

## Documentation

| Page                                                       | Covers                                                                      |
| ---------------------------------------------------------- | --------------------------------------------------------------------------- |
| [`docs/installations.md`](docs/installations.md)           | installation index: control plane, runner, credentials                      |
| [`docs/control-plane.md`](docs/control-plane.md)           | the control plane on Kubernetes (Helm chart) or on a VM with Docker         |
| [`docs/credentials.md`](docs/credentials.md)               | the secret store: `GITHUB_TOKEN` and other Git hosts, the Web UI, control-plane credentials |
| [`docs/runners/kubernetes.md`](docs/runners/kubernetes.md) | sandboxes as Kubernetes pods: install, security model, what survives a wake |
| [`docs/runners/buildkite.md`](docs/runners/buildkite.md)   | sandboxes as Buildkite builds: pipeline, idle checkpoints, limits           |
| [`docs/faq.md`](docs/faq.md)                               | sign-in, sandbox lifecycle, the runner tunnel, plugins                     |
| [`UPGRADING.md`](UPGRADING.md)                             | breaking changes and migration steps                                        |
| [`control-plane/README.md`](control-plane/README.md)       | what the bundle patch changes, every setting, secret handling               |
| [`docs/development.md`](docs/development.md)               | repository layout, build and test, checkout installs, releasing             |
