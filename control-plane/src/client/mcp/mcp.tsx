import { useEffect, useState, type CSSProperties, type FormEvent } from "react";

import {
  Button,
  Checkbox,
  Input,
  Modal,
  SegmentedControl,
  Switch,
  Tag,
  type TagTone,
} from "@deepseek-ai/dsh-client-ui-primitives";
import type { SettingsSectionOwnerProps } from "@deepseek-ai/dsh-client-ui-settings/client";

import type {
  McpAuth,
  McpServerView,
  McpTestResult,
} from "../../mcp/mcp-remote.js";
import type { McpServerInput } from "../../mcp/mcp-store.js";
import type { McpToolChange } from "../../mcp/mcp-changes.js";
import { describeError } from "../shared/errors.js";
import {
  addButtonStyle,
  cardStyle,
  dialogErrorStyle,
  fieldLabelStyle,
  firstFieldLabelStyle,
  hintStyle,
  introStyle,
  listStyle,
  monoStyle,
  mutedStyle,
} from "../shared/settings-page-style.js";
import {
  ConfirmActions,
  ErrorLine,
  FormModal,
  LoadingLine,
  SettingsSection,
  SmallButton,
} from "../shared/settings-ui.js";
import { useSettingsResource } from "../shared/use-settings-resource.js";
import { MCP_TOOLS_MODAL_CLASS, McpToolPicker } from "./mcp-tools.js";

interface McpActions {
  listMcpServers: () => Promise<McpServerView[]>;
  setMcpServer: (entry: McpServerInput) => Promise<McpServerView[]>;
  setMcpServerTools: (
    serverName: string,
    changes: McpToolChange[],
  ) => Promise<McpServerView[]>;
  deleteMcpServer: (serverName: string) => Promise<McpServerView[]>;
  retryMcpServer: (serverName: string) => Promise<McpServerView[]>;
  testMcpServer: (entry: McpServerInput) => Promise<McpTestResult>;
  startMcpAuthorization: (
    serverName: string,
    origin: string,
  ) => Promise<string>;
}

/** The open dialog: a new server, or an existing one to edit. */
type Dialog = { kind: "add" } | { kind: "edit"; server: McpServerView };

/** A sign-in tab the page opened and is waiting on. */
interface SignIn {
  serverName: string;
  /** The server's sign-in state when the tab opened; any change ends the wait. */
  before: string;
  startedAt: number;
  /** Closing it ends the wait too: a failed sign-in leaves its reason there. */
  tab: Window;
}

/** The control plane forgets an unfinished sign-in after ten minutes. */
const signInWaitMs = 10 * 60_000;

const authOptions: ReadonlyArray<{ value: McpAuth; label: string }> = [
  { value: "none", label: "None" },
  { value: "bearer", label: "Bearer token" },
  { value: "oauth", label: "OAuth" },
];

/**
 * Settings page for remote Streamable HTTP MCP servers: one card per server
 * with its live status, in the stock Agent presets layout, and a dialog to add
 * or edit one. Tokens are write-only.
 */
export function McpSettings({
  listMcpServers,
  setMcpServer,
  setMcpServerTools,
  deleteMcpServer,
  retryMcpServer,
  testMcpServer,
  startMcpAuthorization,
}: SettingsSectionOwnerProps & McpActions) {
  const {
    settings: servers,
    pending,
    error,
    setError,
    run,
    act,
    reload,
  } = useSettingsResource(listMcpServers);
  const [signIn, setSignIn] = useState<SignIn>();
  const [dialog, setDialog] = useState<Dialog>();
  const [confirming, setConfirming] = useState<string>();
  const [toolsServerName, setToolsServerName] = useState<string>();
  const toolsServer = servers?.find(
    (server) => server.serverName === toolsServerName,
  );

  // A mount settles asynchronously, so a server that is still starting is
  // re-read until it reaches a terminal state; otherwise a freshly saved
  // server would sit on "Connecting" until the page was reopened. The tools
  // dialog polls too, because a connected MCP server can publish a changed
  // tool list at any time.
  const starting = servers?.some((server) => server.status === "starting");
  const watchingTools = toolsServerName !== undefined;
  useEffect(() => {
    if (starting !== true && !watchingTools) {
      return;
    }
    const timer = setInterval(() => {
      void reload();
    }, 1_500);
    return () => clearInterval(timer);
  }, [starting, watchingTools, reload]);

  // A server deleted or reloaded away while its tools dialog is open must not
  // leave a stale dialog behind if another server later reuses the name.
  useEffect(() => {
    if (
      toolsServerName !== undefined &&
      servers !== undefined &&
      toolsServer === undefined
    ) {
      setToolsServerName(undefined);
    }
  }, [servers, toolsServer, toolsServerName]);

  // The sign-in finishes in another tab, so the page re-reads until the
  // server's sign-in state moves, the tab is closed, or the control plane
  // would have forgotten the sign-in.
  useEffect(() => {
    if (signIn === undefined) {
      return;
    }
    const timer = setInterval(() => {
      if (Date.now() - signIn.startedAt > signInWaitMs) {
        setSignIn(undefined);
        return;
      }
      const closed = signIn.tab.closed;
      void reload().then((next) => {
        if (next === undefined) {
          return;
        }
        const server = next.find(
          (candidate) => candidate.serverName === signIn.serverName,
        );
        if (server === undefined || signInState(server) !== signIn.before) {
          setSignIn(undefined);
        } else if (closed) {
          setSignIn(undefined);
          setError(
            `The sign-in for ${signIn.serverName} was closed before it finished.`,
          );
        }
      });
    }, 1_500);
    return () => clearInterval(timer);
  }, [signIn, reload, setError]);

  const remove = async (serverName: string) => {
    if (await act(() => deleteMcpServer(serverName))) {
      setConfirming(undefined);
    }
  };

  // Omitting the token keeps the saved one, so a toggle never touches it.
  const toggle = (server: McpServerView, enabled: boolean) =>
    void act(() => setMcpServer(serverEntry(server, { enabled })));

  // Disabled tools stay registered with the server so the tools dialog can
  // always list them and switch them back on.
  const setTools = (serverName: string, changes: McpToolChange[]) =>
    void act(() => setMcpServerTools(serverName, changes));

  /**
   * Open the authorization server's sign-in in a new tab. The tab must open
   * inside the click, before any await, or the browser blocks it; it is
   * pointed at the sign-in once the control plane answers the URL.
   */
  const connect = async (server: McpServerView, tab = openSignInTab()) => {
    setError(undefined);
    if (tab === null) {
      setError(
        "The browser blocked the sign-in tab. Allow pop-ups for this page and try again.",
      );
      return;
    }
    try {
      const url = await startMcpAuthorization(
        server.serverName,
        window.location.origin,
      );
      tab.location.href = url;
      setSignIn({
        serverName: server.serverName,
        before: signInState(server),
        startedAt: Date.now(),
        tab,
      });
    } catch (reason) {
      tab.close();
      setError(describeError(reason));
    }
  };

  /** Save from the dialog; a server that still needs a sign-in starts one. */
  const save = async (entry: McpServerInput) => {
    const previous = servers?.find(
      (server) => server.serverName === entry.serverName,
    );
    // A changed URL signs out, so it needs a sign-in as well.
    const needsSignIn =
      entry.auth === "oauth" &&
      entry.enabled &&
      (previous?.authorization?.kind !== "valid" || previous.url !== entry.url);
    const tab = needsSignIn ? openSignInTab() : undefined;
    let saved: McpServerView[];
    try {
      saved = await run(() => setMcpServer(entry));
    } catch (reason) {
      tab?.close();
      throw reason;
    }
    if (tab === undefined) {
      return;
    }
    const server = saved.find(
      (candidate) => candidate.serverName === entry.serverName,
    );
    if (server?.status === "needs-auth") {
      void connect(server, tab);
    } else {
      tab?.close();
    }
  };

  const openDialog = (next: Dialog) => {
    setConfirming(undefined);
    setDialog(next);
  };

  return (
    <SettingsSection
      title="MCP"
      intro="Remote MCP servers over Streamable HTTP. Their tools are available to every session."
    >
      {servers === undefined && error === undefined ? (
        <LoadingLine style={introStyle} />
      ) : null}

      {servers !== undefined ? (
        <>
          {servers.length === 0 ? (
            <p style={{ ...cardStyle, ...mutedStyle, margin: 0, padding: 16 }}>
              No MCP servers yet.
            </p>
          ) : (
            <ul style={gridStyle}>
              {servers.map((server) => {
                const status = statusTag(server);
                const enabledToolCount = server.tools.filter(
                  (tool) => !server.disabledTools.includes(tool),
                ).length;
                return (
                  <li
                    key={server.serverName}
                    style={{
                      ...cardStyle,
                      display: "flex",
                      flexDirection: "column",
                    }}
                  >
                    <div style={cardBodyStyle}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <h3 style={cardNameStyle}>{server.serverName}</h3>
                        <Tag tone={status.tone}>{status.text}</Tag>
                        <span style={{ marginLeft: "auto", display: "flex" }}>
                          <Switch
                            checked={server.enabled}
                            onChange={(enabled) => toggle(server, enabled)}
                            label={`Enable ${server.serverName}`}
                            title={server.enabled ? "Enabled" : "Disabled"}
                            disabled={pending}
                          />
                        </span>
                      </div>
                      <div
                        style={{ ...monoStyle, ...mutedStyle, fontSize: 12 }}
                      >
                        {server.url}
                      </div>
                      <div style={{ ...mutedStyle, fontSize: 12 }}>
                        {signIn?.serverName === server.serverName
                          ? "Waiting for sign-in in the other tab…"
                          : authText(server)}
                      </div>
                      {server.offByDefault ? (
                        <div style={{ marginTop: 2 }}>
                          <Tag tone="outline">Starts off in new sessions</Tag>
                        </div>
                      ) : null}
                      {server.error !== undefined ? (
                        <div style={cardErrorStyle}>{server.error}</div>
                      ) : null}
                      {server.status === "connected" &&
                      server.tools.length > 0 ? (
                        <button
                          type="button"
                          disabled={pending}
                          aria-label={`Manage tools for ${server.serverName}`}
                          aria-haspopup="dialog"
                          onClick={() => {
                            setConfirming(undefined);
                            setError(undefined);
                            setToolsServerName(server.serverName);
                          }}
                          style={{
                            ...manageToolsStyle,
                            opacity: pending ? 0.4 : 1,
                          }}
                        >
                          <span style={manageToolsTitleStyle}>Tools</span>
                          <span style={manageToolsCountStyle}>
                            {enabledToolCount} of {server.tools.length} enabled
                          </span>
                          <span aria-hidden style={manageToolsChevronStyle}>
                            ›
                          </span>
                        </button>
                      ) : null}
                    </div>
                    <div style={cardFootStyle}>
                      {confirming === server.serverName ? (
                        <ConfirmActions
                          prompt="Delete this server?"
                          promptStyle={{ ...mutedStyle, marginRight: "auto" }}
                          confirmAriaLabel={`Confirm delete ${server.serverName}`}
                          disabled={pending}
                          onCancel={() => setConfirming(undefined)}
                          onConfirm={() => void remove(server.serverName)}
                        />
                      ) : (
                        <>
                          {server.auth === "oauth" ? (
                            <SmallButton
                              label={connectText(server)}
                              variant={
                                server.status === "needs-auth"
                                  ? "primary"
                                  : "ghost"
                              }
                              disabled={pending}
                              onClick={() => void connect(server)}
                              ariaLabel={`${connectText(server)} ${server.serverName}`}
                            />
                          ) : null}
                          {server.status === "error" ? (
                            <SmallButton
                              label="Retry"
                              disabled={pending}
                              onClick={() =>
                                void act(() =>
                                  retryMcpServer(server.serverName),
                                )
                              }
                              ariaLabel={`Retry ${server.serverName}`}
                            />
                          ) : null}
                          <SmallButton
                            label="Edit"
                            disabled={pending}
                            onClick={() => openDialog({ kind: "edit", server })}
                            ariaLabel={`Edit ${server.serverName}`}
                          />
                          <SmallButton
                            label="Delete"
                            disabled={pending}
                            onClick={() => setConfirming(server.serverName)}
                            ariaLabel={`Delete ${server.serverName}`}
                          />
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <button
            type="button"
            disabled={pending}
            onClick={() => openDialog({ kind: "add" })}
            style={{ ...addButtonStyle, opacity: pending ? 0.4 : 1 }}
          >
            <span aria-hidden="true">+</span> Add server
          </button>

          <ServerDialog
            dialog={dialog}
            pending={pending}
            onSave={save}
            onTest={testMcpServer}
            onClose={() => setDialog(undefined)}
          />

          {toolsServer !== undefined ? (
            <Modal
              open
              onClose={() => {
                if (!pending) {
                  setToolsServerName(undefined);
                }
              }}
              title={`Tools for ${toolsServer.serverName}`}
              description="Switch tools off for every session. A disabled tool stays connected and can be switched back on here."
              closeLabel="Close"
              className={MCP_TOOLS_MODAL_CLASS}
              footer={
                <Button
                  type="button"
                  disabled={pending}
                  onClick={() => setToolsServerName(undefined)}
                >
                  Close
                </Button>
              }
            >
              {toolsServer.status === "connected" &&
              toolsServer.tools.length > 0 ? (
                <McpToolPicker
                  key={toolsServer.serverName}
                  tools={toolsServer.tools}
                  disabledTools={toolsServer.disabledTools}
                  pending={pending}
                  {...(error === undefined ? {} : { error })}
                  autoFocusSearch
                  onChange={(changes) =>
                    setTools(toolsServer.serverName, changes)
                  }
                />
              ) : (
                <p style={{ ...mutedStyle, margin: 0 }}>
                  Connect this server to manage its tools.
                </p>
              )}
            </Modal>
          ) : null}
        </>
      ) : null}

      {error !== undefined ? <ErrorLine message={error} /> : null}
    </SettingsSection>
  );
}

interface ServerDialogProps {
  dialog: Dialog | undefined;
  pending: boolean;
  onSave: (entry: McpServerInput) => Promise<void>;
  onTest: (entry: McpServerInput) => Promise<McpTestResult>;
  onClose: () => void;
}

/**
 * Add a server, or edit one. The name is the server's identity, so editing
 * keeps it; a blank token keeps the saved one, the same rule the host applies.
 * Saving an OAuth server that has no sign-in opens one.
 */
function ServerDialog({
  dialog,
  pending,
  onSave,
  onTest,
  onClose,
}: ServerDialogProps) {
  const edited = dialog?.kind === "edit" ? dialog.server : undefined;
  const [serverName, setServerName] = useState("");
  const [url, setUrl] = useState("");
  const [auth, setAuth] = useState<McpAuth>("none");
  const [token, setToken] = useState("");
  const [offByDefault, setOffByDefault] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpTestResult>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    setServerName(edited?.serverName ?? "");
    setUrl(edited?.url ?? "");
    setAuth(edited?.auth ?? "none");
    setToken("");
    setOffByDefault(edited?.offByDefault ?? false);
    setTestResult(undefined);
    setError(undefined);
  }, [dialog, edited]);

  const busy = pending || testing;
  const keepsToken = edited?.auth === "bearer" && edited.hasToken;

  const draft = (): McpServerInput | undefined => {
    const name = serverName.trim();
    const endpoint = url.trim();
    if (name === "" || endpoint === "") {
      return undefined;
    }
    // A new server starts enabled; an edit keeps the card's switch.
    const entry: McpServerInput = {
      serverName: name,
      url: endpoint,
      auth,
      enabled: edited?.enabled ?? true,
      offByDefault,
    };
    if (auth !== "bearer") {
      return entry;
    }
    if (token !== "") {
      return { ...entry, token };
    }
    // A bearer server needs a token: a typed one, or the one already saved.
    return keepsToken ? entry : undefined;
  };
  const entry = draft();

  /** Any edit makes an earlier test result stale. */
  const change = (apply: () => void) => {
    apply();
    setTestResult(undefined);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || entry === undefined) {
      return;
    }
    setError(undefined);
    try {
      await onSave(entry);
      onClose();
    } catch (reason) {
      setError(describeError(reason));
    }
  };

  const test = async () => {
    if (busy || entry === undefined) {
      return;
    }
    setTesting(true);
    setError(undefined);
    setTestResult(undefined);
    try {
      setTestResult(await onTest(entry));
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setTesting(false);
    }
  };

  return (
    <FormModal
      open={dialog !== undefined}
      title={
        edited === undefined ? "Add MCP server" : `Edit ${edited.serverName}`
      }
      formId="dsh-yawn-mcp-form"
      busy={busy}
      submitDisabled={busy || entry === undefined}
      submitLabel={pending ? "Saving…" : "Save"}
      footerStart={
        <SmallButton
          label={testing ? "Testing…" : "Test connection"}
          disabled={busy || entry === undefined}
          onClick={() => void test()}
          style={{ marginRight: "auto" }}
        />
      }
      onSubmit={submit}
      onCancel={onClose}
    >
      {edited === undefined ? (
        <>
          <label htmlFor="dsh-yawn-mcp-name" style={firstFieldLabelStyle}>
            Name
          </label>
          <Input
            id="dsh-yawn-mcp-name"
            data-modal-autofocus
            placeholder="github"
            autoComplete="off"
            spellCheck={false}
            value={serverName}
            disabled={busy}
            onChange={(event) =>
              change(() => setServerName(event.currentTarget.value))
            }
          />
          <p style={hintStyle}>
            Tools appear as{" "}
            <code>mcp__{serverName.trim() || "name"}__tool</code>.
          </p>
        </>
      ) : null}
      <label
        htmlFor="dsh-yawn-mcp-url"
        style={edited === undefined ? fieldLabelStyle : firstFieldLabelStyle}
      >
        URL
      </label>
      <Input
        id="dsh-yawn-mcp-url"
        {...(edited === undefined ? {} : { "data-modal-autofocus": true })}
        type="url"
        placeholder="https://example.com/mcp"
        autoComplete="off"
        spellCheck={false}
        value={url}
        disabled={busy}
        onChange={(event) => change(() => setUrl(event.currentTarget.value))}
      />
      <span style={fieldLabelStyle}>Authentication</span>
      <SegmentedControl
        id="dsh-yawn-mcp-auth"
        label="Authentication"
        value={auth}
        options={authOptions}
        disabled={busy}
        onChange={(next) => change(() => setAuth(next))}
      />
      <div
        id={`dsh-yawn-mcp-auth-${auth}-panel`}
        role="tabpanel"
        aria-labelledby={`dsh-yawn-mcp-auth-${auth}`}
      >
        {auth === "bearer" ? (
          <Input
            id="dsh-yawn-mcp-token"
            aria-label="Bearer token"
            type="password"
            autoComplete="off"
            placeholder={keepsToken ? "Saved; leave blank to keep" : "Token"}
            value={token}
            disabled={busy}
            onChange={(event) =>
              change(() => setToken(event.currentTarget.value))
            }
            style={{ marginTop: 8 }}
          />
        ) : null}
        <p style={hintStyle}>{authHint(auth, edited)}</p>
      </div>
      <div style={{ marginTop: 4 }}>
        <Checkbox
          checked={offByDefault}
          onChange={(next) => change(() => setOffByDefault(next))}
          label="Start new sessions with this server off"
          disabled={busy}
        />
        <p style={hintStyle}>
          The session shows it turned off in its New Session row and can turn it
          back on. Its tools and instructions stay out of the request until
          then.
        </p>
      </div>
      {testResult !== undefined ? (
        <p
          role="status"
          style={{
            ...hintStyle,
            color: testResult.ok
              ? "var(--dsw-alias-state-success-primary)"
              : "var(--dsw-alias-state-error-primary)",
            overflowWrap: "anywhere",
          }}
        >
          {testResult.ok
            ? `Connected: ${toolCountText(testResult.toolCount)}.`
            : `Failed: ${testResult.error ?? "unknown error"}`}
        </p>
      ) : null}
      {error !== undefined ? (
        <ErrorLine message={error} style={dialogErrorStyle} />
      ) : null}
    </FormModal>
  );
}

function statusTag(server: McpServerView): { tone: TagTone; text: string } {
  switch (server.status) {
    case "needs-auth":
      return { tone: "warning", text: "Sign-in needed" };
    case "connected": {
      const disabledCount = server.tools.filter((tool) =>
        server.disabledTools.includes(tool),
      ).length;
      return {
        tone: "success",
        text:
          disabledCount > 0
            ? `${server.toolCount} of ${server.tools.length} tools`
            : toolCountText(server.toolCount),
      };
    }
    case "starting":
      return { tone: "info", text: "Connecting…" };
    case "error":
      return { tone: "danger", text: "Error" };
    case "disabled":
      return { tone: "neutral", text: "Off" };
  }
}

/** The card's authentication line. */
function authText(server: McpServerView): string {
  switch (server.auth) {
    case "none":
      return "No authentication";
    case "bearer":
      return server.hasToken ? "Bearer token saved" : "Bearer token missing";
    case "oauth":
      switch (server.authorization?.kind) {
        case "valid":
          if (server.authorization.renews === true) {
            return "OAuth: signed in, renews automatically";
          }
          return server.authorization.until === undefined
            ? "OAuth: signed in"
            : `OAuth: signed in, expires ${expiryText(server.authorization.until)}`;
        case "expired":
          return "OAuth: sign-in expired";
        default:
          return "OAuth: not signed in";
      }
  }
}

function connectText(server: McpServerView): string {
  return server.authorization?.kind === "none" ? "Connect" : "Reauthenticate";
}

function authHint(auth: McpAuth, edited: McpServerView | undefined): string {
  switch (auth) {
    case "none":
      return "Requests carry no credentials.";
    case "bearer":
      return "Sent as an Authorization: Bearer header. Stays on the control plane.";
    case "oauth":
      return edited?.auth === "oauth" && edited.authorization?.kind !== "none"
        ? "Signed in through the server's own login. Changing the URL signs out."
        : "Saving opens the server's sign-in in a new tab. Tokens stay on the control plane and are renewed before they expire when the server allows it.";
  }
}

/** A coarse "in 7 hours" for an expiry time. */
function expiryText(until: number): string {
  const minutes = Math.round((until - Date.now()) / 60_000);
  if (minutes < 60) {
    return `in ${Math.max(minutes, 1)} min`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 48) {
    return `in ${hours} h`;
  }
  return `on ${new Date(until).toLocaleDateString()}`;
}

/** What the page compares to tell that a sign-in finished. */
function signInState(server: McpServerView): string {
  return JSON.stringify([server.status, server.authorization]);
}

/**
 * A blank tab for a sign-in, cut off from this page: the authorization
 * server's pages must not be able to reach it through `window.opener`.
 */
function openSignInTab(): Window | null {
  const tab = window.open("", "_blank");
  if (tab !== null) {
    tab.opener = null;
  }
  return tab;
}

function toolCountText(count: number): string {
  return `${count} tool${count === 1 ? "" : "s"}`;
}

function serverEntry(
  server: McpServerView,
  changes: Partial<Pick<McpServerInput, "enabled">>,
): McpServerInput {
  return {
    serverName: server.serverName,
    url: server.url,
    auth: server.auth,
    enabled: server.enabled,
    offByDefault: server.offByDefault,
    ...changes,
  };
}

// Cards follow the stock Agent presets grid: two columns when they fit.
const gridStyle: CSSProperties = {
  ...listStyle,
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(268px, 1fr))",
  gap: 12,
};

const cardBodyStyle: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 4,
  flex: 1,
  minWidth: 0,
  padding: "14px 16px 12px",
};

const cardNameStyle: CSSProperties = {
  margin: 0,
  minWidth: 0,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontSize: 15,
  fontWeight: 600,
  lineHeight: 1.4,
};

const manageToolsStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  marginTop: 6,
  padding: "7px 10px",
  boxSizing: "border-box",
  border: "0.5px solid var(--dsw-alias-border-l2)",
  borderRadius: 8,
  background: "var(--dsw-alias-bg-layer-1)",
  color: "var(--dsw-alias-label-primary)",
  font: "inherit",
  textAlign: "left",
  cursor: "pointer",
};

const manageToolsTitleStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
};

const manageToolsCountStyle: CSSProperties = {
  marginLeft: "auto",
  fontSize: 12,
  color: "var(--dsw-alias-label-tertiary)",
};

const manageToolsChevronStyle: CSSProperties = {
  fontSize: 16,
  lineHeight: 1,
  color: "var(--dsw-alias-label-tertiary)",
};

const cardErrorStyle: CSSProperties = {
  overflowWrap: "anywhere",
  marginTop: 4,
  fontSize: 12,
  lineHeight: 1.5,
  color: "var(--dsw-alias-state-error-primary)",
};

const cardFootStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 2,
  minHeight: 40,
  boxSizing: "border-box",
  padding: "6px 10px 6px 16px",
  borderTop: "0.5px solid var(--dsw-alias-border-l2)",
  justifyContent: "flex-end",
};
