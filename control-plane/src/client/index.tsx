import type { Context } from "@deepseek-ai/cordis";
// These type-only imports load the declaration merges that put `remote`,
// `sessions`, and `slots` on the browser Context, the settings wire types, and
// the `remote.settings` namespace itself.
import type { SettingsPathOpView } from "@deepseek-ai/dsh-api-remotes/client";
import type {} from "@deepseek-ai/dsh-api-session-controller/client";
import type {} from "@deepseek-ai/dsh-api-settings-controller/remote";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type { RemoteResult } from "@deepseek-ai/dsh-typert-protocol";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";

import type { McpServerInput } from "../mcp/mcp-store.js";
import type { McpToolChange } from "../mcp/mcp-changes.js";
import { yawnRemote } from "../remote-contributions.js";
import { InstructionsSettings } from "./instructions/instructions.js";
import { McpSettings } from "./mcp/mcp.js";
import { MCP_TOOLS_STYLE } from "./mcp/mcp-tools.js";
import { NotificationsSettings } from "./notifications/notification-settings.js";
import {
  installTurnNotifications,
  type ClientSessions,
} from "./notifications/notifications.js";
import { SandboxProfileChip } from "./sandbox/profile.js";
import { RepositoryDirectoryFlow } from "./workspaces/repository-directory-flow.js";
import { SandboxStatusTab } from "./sandbox/sandbox.js";
import { SandboxWait } from "./sandbox/sandbox-wait.js";
import { SessionMcpChip } from "./mcp/session-mcp.js";
import { McpServersView } from "./mcp/session-mcp-view.js";
import { GitCredentialsSettings } from "./credentials/git-credentials.js";
import { logoutPath } from "./auth/logout-route.js";
import { MoreMenu, MORE_MENU_STYLE } from "./auth/more-menu.js";
import { SandboxesSettings } from "./sandbox/settings.js";
import { registerSettingsIcons } from "./shared/settings-icons.js";
import { SecretsSettings } from "./credentials/secrets.js";
import { installMediaSession } from "./media/media-session.js";
import { installVideoPreview } from "./media/video-preview.js";
import { installHiddenReviewPage } from "./review-page.js";

/**
 * The client bundle entry: mounts the Remote endpoints and registers the
 * bundle's UI contributions into the dsh Web slots. The contributed views
 * themselves live next to this file, one module per feature.
 */
export const inject = ["remote", "slots"];

/** Call one Remote method and return its value, or throw its error. */
async function rpc<T>(request: () => Promise<RemoteResult<T>>): Promise<T> {
  const result = await request();
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

/** Mount the Remote endpoints, replace folder picking with repository entry,
 * add the Instructions, Secrets, Git credentials, Sandboxes, MCP, and
 * Notifications sections to the Settings page, offer per-session MCP opt-out
 * on the New Session row, and show a browser notification when a turn
 * finishes. */
export async function apply(ctx: Context) {
  const disposeRemote = await ctx.remote.$mount(yawnRemote);

  registerSettingsIcons(ctx);

  ctx.inject(["remote:sandboxManager"], (remoteCtx) => {
    const sandboxManager = remoteCtx.remote.sandboxManager;
    const injectedSecrets = () => ({
      getSecrets: () => rpc(() => sandboxManager.getSecrets()),
      setGlobalSecret: (name: string, value: string) =>
        rpc(() => sandboxManager.setGlobalSecret(name, value)),
      setWorkspaceSecret: (
        repositoryUrl: string,
        name: string,
        value: string,
      ) =>
        rpc(() =>
          sandboxManager.setWorkspaceSecret(repositoryUrl, name, value),
        ),
      deleteGlobalSecret: (name: string) =>
        rpc(() => sandboxManager.deleteGlobalSecret(name)),
      deleteWorkspaceSecret: (repositoryUrl: string, name: string) =>
        rpc(() => sandboxManager.deleteWorkspaceSecret(repositoryUrl, name)),
      setGitHost: (host: string, username: string, secret: string) =>
        rpc(() => sandboxManager.setGitHost(host, username, secret)),
      deleteGitHost: (host: string) =>
        rpc(() => sandboxManager.deleteGitHost(host)),
    });
    const injectedInstructions = () => ({
      getInstructions: () => rpc(() => sandboxManager.getInstructions()),
      setGlobalInstructions: (content: string) =>
        rpc(() => sandboxManager.setGlobalInstructions(content)),
      setWorkspaceInstructions: (repositoryUrl: string, content: string) =>
        rpc(() =>
          sandboxManager.setWorkspaceInstructions(repositoryUrl, content),
        ),
    });
    const injectedMcp = () => ({
      listMcpServers: () => rpc(() => sandboxManager.listMcpServers()),
      setMcpServer: (entry: McpServerInput) =>
        rpc(() => sandboxManager.setMcpServer(entry)),
      setMcpServerTools: (serverName: string, changes: McpToolChange[]) =>
        rpc(() => sandboxManager.setMcpServerTools(serverName, changes)),
      deleteMcpServer: (serverName: string) =>
        rpc(() => sandboxManager.deleteMcpServer(serverName)),
      retryMcpServer: (serverName: string) =>
        rpc(() => sandboxManager.retryMcpServer(serverName)),
      testMcpServer: (entry: McpServerInput) =>
        rpc(() => sandboxManager.testMcpServer(entry)),
      startMcpAuthorization: (serverName: string, origin: string) =>
        rpc(() => sandboxManager.startMcpAuthorization(serverName, origin)),
    });
    remoteCtx.slots.inject(
      "settings.section",
      function* registerSettingsSections() {
        yield remoteCtx.slots.register(
          {
            name: "settings.section",
            id: "dsh-yawn.instructions",
            order: 30,
            label: "Instructions",
            inject: injectedInstructions,
          },
          InstructionsSettings,
        );
        yield remoteCtx.slots.register(
          {
            name: "settings.section",
            id: "dsh-yawn.secrets",
            order: 31,
            label: "Secrets",
            inject: injectedSecrets,
          },
          SecretsSettings,
        );
        yield remoteCtx.slots.register(
          {
            name: "settings.section",
            id: "dsh-yawn.git-credentials",
            order: 32,
            label: "Git credentials",
            inject: injectedSecrets,
          },
          GitCredentialsSettings,
        );
        yield remoteCtx.slots.register(
          {
            name: "settings.section",
            id: "dsh-yawn.mcp",
            order: 34,
            label: "MCP",
            inject: injectedMcp,
          },
          McpSettings,
        );
      },
    );
    const injectedProfile = () => ({
      getSessionProfile: (sessionId: string) =>
        rpc(() => sandboxManager.getSessionProfile(sessionId)),
      setSessionProfile: (sessionId: string, profile: string) =>
        rpc(() => sandboxManager.setSessionProfile(sessionId, profile)),
    });
    remoteCtx.slots.inject("conversation.input.left", () =>
      remoteCtx.slots.register(
        {
          name: "conversation.input.left",
          id: "dsh-yawn.profile",
          inject: injectedProfile,
        },
        SandboxProfileChip,
      ),
    );
    const injectedSessionMcp = () => ({
      getSessionMcp: (sessionId: string) =>
        rpc(() => sandboxManager.getSessionMcp(sessionId)),
      setSessionMcp: (sessionId: string, disabled: string[]) =>
        rpc(() => sandboxManager.setSessionMcp(sessionId, disabled)),
    });
    // The New Session row: it is on screen exactly while the session is blank,
    // which is the cheapest moment to turn a server off. The MCP view edits the
    // same choice later.
    remoteCtx.slots.inject("conversation.hero.options", () =>
      remoteCtx.slots.register(
        {
          name: "conversation.hero.options",
          id: "dsh-yawn.session-mcp",
          inject: injectedSessionMcp,
        },
        SessionMcpChip,
      ),
    );
    const injectedStatus = () => ({
      getSandboxStatus: (sessionId: string) =>
        rpc(() => sandboxManager.getSandboxStatus(sessionId)),
    });
    // The first prompt waits for the sandbox; show what it is waiting for
    // while the host says a turn is provisioning.
    remoteCtx.slots.inject("conversation.input.dock", () =>
      remoteCtx.slots.register(
        {
          name: "conversation.input.dock",
          id: "dsh-yawn.sandbox-wait",
          // After the Todo dock (0), before the queue dock (20).
          order: 10,
          inject: injectedStatus,
        },
        SandboxWait,
      ),
    );
    remoteCtx.slots.inject("conversation.view", () =>
      remoteCtx.slots.register(
        {
          name: "conversation.view",
          id: "dsh-yawn.sandbox",
          // After Chat (0) and Trajectory (10).
          order: 20,
          label: () => "Sandbox",
          inject: (sessionId) => ({
            sessionId,
            ...injectedStatus(),
          }),
        },
        SandboxStatusTab,
      ),
    );
    remoteCtx.slots.inject("conversation.view", () =>
      remoteCtx.slots.register(
        {
          name: "conversation.view",
          id: "dsh-yawn.mcp",
          // After Chat (0), Trajectory (10), and Sandbox (20).
          order: 30,
          label: () => "MCP",
          inject: (sessionId) => ({
            sessionId,
            ...injectedSessionMcp(),
          }),
        },
        McpServersView,
      ),
    );
  });

  ctx.inject(["remote:sandboxManager"], (remoteCtx) => {
    const sandboxManager = remoteCtx.remote.sandboxManager;
    const createWorkspaceAnchor = (repositoryUrl: string) =>
      rpc(() => sandboxManager.createRepositoryWorkspace(repositoryUrl));
    const injected = () => ({ createWorkspaceAnchor });

    remoteCtx.slots.inject("conversation.hero.workspace.directoryFlow", () =>
      remoteCtx.slots.inject(
        "sidebar.workspaces.directoryFlow",
        function* registerRepositoryFlows() {
          yield remoteCtx.slots.register(
            {
              name: "conversation.hero.workspace.directoryFlow",
              inject: injected,
            },
            RepositoryDirectoryFlow,
          );
          yield remoteCtx.slots.register(
            {
              name: "sidebar.workspaces.directoryFlow",
              inject: injected,
            },
            RepositoryDirectoryFlow,
          );
        },
      ),
    );
  });

  // The stock settings controller's namespaces are traced services: a consumer
  // must name `remote:settings` and `remote:credentials` in its own inject.
  // The Sandboxes page talks to them directly rather than through the stock
  // browser mirror, which keeps settings writes process-local on every
  // non-loopback page — every page of a deployed control plane. Credential
  // writes are write-only and land in the host document, never in a sandbox.
  ctx.inject(
    ["remote:settings", "remote:credentials", "remote:sandboxManager"],
    (settingsCtx) => {
      const settings = settingsCtx.remote.settings;
      const credentials = settingsCtx.remote.credentials;
      const sandboxManager = settingsCtx.remote.sandboxManager;
      settingsCtx.slots.inject("settings.section", () =>
        settingsCtx.slots.register(
          {
            name: "settings.section",
            id: "dsh-yawn.sandboxes",
            order: 33,
            label: "Sandboxes",
            inject: () => ({
              updateSettings: (
                ns: string,
                patch: Record<string, JsonValue>,
                expectedRevision: number | undefined,
              ) => rpc(() => settings.update(ns, patch, expectedRevision)),
              mutateSettings: (
                ns: string,
                ops: SettingsPathOpView[],
                expectedRevision: number | undefined,
              ) => rpc(() => settings.mutate(ns, ops, expectedRevision)),
              replaceSettings: (
                ns: string,
                section: Record<string, JsonValue>,
                expectedRevision: number | undefined,
              ) => rpc(() => settings.replace(ns, section, expectedRevision)),
              describeCredentials: (refs: string[]) =>
                rpc(() => credentials.describe(refs)),
              setCredential: (ref: string, value: string) =>
                rpc(() => credentials.set(ref, value)),
              unsetCredential: (ref: string) =>
                rpc(() => credentials.unset(ref)),
              getSandboxSettings: () =>
                rpc(() => sandboxManager.getSandboxSettings()),
            }),
          },
          SandboxesSettings,
        ),
      );
    },
  );

  // Turn notifications read the browser's own session list feed, so they run
  // from any page and need no host round-trip. The `sessions` service comes
  // from the stock session controller, not from a row of this bundle.
  //
  // The host package (`dsh-session`) declares the same `Context.sessions` key
  // for its own in-process store, and this package type-checks the host and
  // the browser in one program, so the merged property resolves to the host
  // type. The browser bundle mounts only the client controller, so the cast
  // names what is actually there at runtime.
  ctx.inject(["sessions"], (sessionCtx) => {
    const sessions = sessionCtx.sessions as unknown as ClientSessions;
    sessionCtx.effect(() => installTurnNotifications(sessions));
  });

  // Chat images load from `/api/file` with no session in the URL; add the
  // enclosing conversation's session so `sandbox-media-route` can read the
  // right sandbox on the host.
  ctx.effect(() => installMediaSession());

  // The right sidebar's document preview has no video renderer; this registers
  // one that streams through `sandbox-video-route`.
  installVideoPreview(ctx);

  // The tools dialog needs a wider card than dsh's stock modal width.
  ctx.effect(() => {
    const style = document.createElement("style");
    style.textContent = MCP_TOOLS_STYLE;
    document.head.append(style);
    return () => style.remove();
  }, "mcp: tools dialog style");

  // The optional Forge bundle's Code review page assumes a host checkout, and
  // the bundle can be installed after this one, so hide its panel here.
  installHiddenReviewPage(ctx);

  ctx.slots.inject("settings.section", () =>
    ctx.slots.register(
      {
        name: "settings.section",
        id: "dsh-yawn.notifications",
        order: 35,
        label: "Notifications",
      },
      NotificationsSettings,
    ),
  );

  // A checkout profile mounts no sign-in row, so the host injects no
  // `__DSH_YAWN_AUTH__` and the shell keeps its plain Settings trigger. With
  // sign-in mounted, this takes the same launcher seat dsh's account menu
  // used: an ellipsis row whose menu holds Settings and Sign out.
  if (logoutPath(window) !== undefined) {
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = MORE_MENU_STYLE;
      document.head.append(style);
      return () => style.remove();
    }, "auth: more menu style");
    ctx.slots.inject("settings.launcher", () =>
      ctx.slots.register(
        {
          name: "settings.launcher",
        },
        MoreMenu,
      ),
    );
  }

  return () => {
    void disposeRemote();
  };
}
