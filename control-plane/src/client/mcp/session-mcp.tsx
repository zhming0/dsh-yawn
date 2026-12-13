import { useEffect, useState } from "react";

import {
  Menu,
  IconChevronDownOutlineMedium,
} from "@deepseek-ai/dsh-client-ui-primitives";
// Type-only imports for the declaration merges that define the
// `conversation.hero.options` slot key and the session standard props.
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";

import type {
  SessionMcpServer,
  SessionMcpView,
} from "../../mcp/session-mcp-remote.js";

import { describeError } from "../shared/errors.js";
import { PlugIcon } from "../shared/icons.js";

export interface SessionMcpActions {
  getSessionMcp: (sessionId: string) => Promise<SessionMcpView>;
  setSessionMcp: (
    sessionId: string,
    disabled: string[],
  ) => Promise<SessionMcpView>;
}

type SessionMcpChipProps = PropsRuntime<"conversation.hero.options"> &
  SessionMcpActions;

/**
 * New Session row control that turns MCP servers off for one session before
 * its first prompt, so their tool schemas and instructions stay out of every
 * request. The row only renders for a blank session; the MCP view reads and
 * edits the same choice later. Hidden when no server is enabled.
 */
export function SessionMcpChip({
  sessionId: id,
  getSessionMcp,
  setSessionMcp,
}: SessionMcpChipProps) {
  const sessionId = String(id);
  const [view, setView] = useState<SessionMcpView>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [error, setError] = useState<string>();

  // Read again each time the menu opens: servers connect and sign in while
  // the New Session row is on screen, and their status and tool counts move.
  useEffect(() => {
    let cancelled = false;
    getSessionMcp(sessionId)
      .then((next) => {
        if (!cancelled) {
          setView(next);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setView(undefined);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, open, getSessionMcp]);

  if (view === undefined || view.servers.length === 0) {
    return null;
  }

  const disabledSet = new Set(view.disabled);
  const enabled = view.servers.filter(
    (server) => !disabledSet.has(server.serverName),
  );
  // A preset that hides every MCP tool overrides the choice, so there is
  // nothing to turn off here; the MCP view shows the same fact with the list.
  const presetHides = view.presetHidesMcp;

  // The menu stays open so several servers can be toggled in one visit.
  const toggle = (serverName: string) => {
    if (busy || presetHides) {
      return;
    }
    const next = disabledSet.has(serverName)
      ? view.disabled.filter((name) => name !== serverName)
      : [...view.disabled, serverName];
    setBusy(true);
    setError(undefined);
    setSessionMcp(sessionId, next)
      .then(setView)
      .catch((reason: unknown) => {
        setError(describeError(reason));
        return getSessionMcp(sessionId).then(setView, () => {});
      })
      .finally(() => setBusy(false));
  };

  const label =
    enabled.length === view.servers.length
      ? "MCP"
      : `MCP ${enabled.length}/${view.servers.length}`;
  return (
    <Menu
      open={open}
      align="end"
      items={[
        { type: "label", id: "heading", text: "MCP servers" },
        ...view.servers.map((server) => ({
          id: server.serverName,
          disabled: busy,
          label: (
            <>
              {server.serverName}
              <span
                style={{
                  marginLeft: 8,
                  fontSize: 11,
                  color: "var(--dsw-alias-label-caption)",
                }}
              >
                {caption(server)}
              </span>
            </>
          ),
        })),
      ]}
      footer={
        error === undefined ? [] : [{ type: "label", id: "error", text: error }]
      }
      selectedIds={enabled.map((server) => server.serverName)}
      onSelect={toggle}
      onClose={() => {
        setOpen(false);
        setError(undefined);
      }}
      anchor={
        <button
          type="button"
          data-testid="dsh-yawn-session-mcp"
          aria-label={`MCP servers: ${enabled.length} of ${view.servers.length} on`}
          aria-haspopup="menu"
          aria-expanded={open}
          title={
            presetHides
              ? "This session's preset hides every MCP tool"
              : "Turn MCP servers off for this session"
          }
          disabled={presetHides}
          onClick={() => setOpen(!open)}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            height: 28,
            padding: "0 4px 0 8px",
            background: hovered && !presetHides ? hoverBackground : "none",
            border: "none",
            borderRadius: 24,
            color: presetHides ? "var(--dsw-alias-label-dimmed)" : labelColor,
            cursor: presetHides ? "default" : "pointer",
            font: "inherit",
            fontSize: 13,
            fontWeight: 500,
            lineHeight: "20px",
            whiteSpace: "nowrap",
          }}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <PlugIcon />
          {label}
          <span
            aria-hidden
            style={{
              display: "inline-flex",
              color: "var(--dsw-alias-label-caption)",
              transition: "transform .12s",
              transform: open ? "rotate(180deg)" : undefined,
            }}
          >
            <IconChevronDownOutlineMedium />
          </span>
        </button>
      }
    />
  );
}

/** Tool count for a connected server, otherwise why it has no tools yet. */
function caption(server: SessionMcpServer): string {
  switch (server.status) {
    case "connected":
      return server.toolCount === 1 ? "1 tool" : `${server.toolCount} tools`;
    case "needs-auth":
      return "needs sign-in";
    default:
      return server.status;
  }
}

const labelColor = "var(--dsw-alias-label-secondary)";
const hoverBackground = "var(--dsw-alias-interactive-bg-hover)";
