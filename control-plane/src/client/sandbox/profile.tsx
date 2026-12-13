import { useEffect, useState } from "react";

import {
  Menu,
  IconChevronDownOutlineMedium,
} from "@deepseek-ai/dsh-client-ui-primitives";
// Type-only import for the declaration merge that puts `agentPreset` in the
// session projection map the `useProjection` hook reads.
import type {} from "@deepseek-ai/dsh-api-remotes/client";
// Type-only imports for the declaration merges that define the
// `conversation.input.left` slot key and the session standard props.
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";

import type { SessionProfileView } from "../../sandbox/session-profile-remote.js";

import { SandboxIcon } from "../shared/icons.js";

export interface SessionProfileActions {
  getSessionProfile: (sessionId: string) => Promise<SessionProfileView>;
  setSessionProfile: (
    sessionId: string,
    profile: string,
  ) => Promise<SessionProfileView>;
}

type SandboxProfileChipProps = PropsRuntime<"conversation.input.left"> &
  SessionProfileActions;

/**
 * Composer tool-row chip that picks the sandbox profile for a session before
 * its first prompt provisions a sandbox. Hidden when the host offers a single
 * profile, so a plain install looks unchanged, and while the session runs a
 * preset that never gets a sandbox: there is no profile to pick for it.
 */
export function SandboxProfileChip({
  sessionId: id,
  useSession,
  useProjection,
  getSessionProfile,
  setSessionProfile,
}: SandboxProfileChipProps) {
  const sessionId = String(id);
  const blank = useSession((s) => s.blank);
  const running = useSession((s) => s.running);
  // The preset the session's log records. It answers for a session whose
  // agent is not live yet (a cold one on open), when the host cannot.
  const preset = useProjection("agentPreset");
  const [view, setView] = useState<SessionProfileView>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hovered, setHovered] = useState(false);

  // `blank` flips when the first prompt is sent and `running` flips back when
  // its turn ends; the sandbox is provisioned in between, so the second fetch
  // is the one that sees the choice locked.
  useEffect(() => {
    let cancelled = false;
    getSessionProfile(sessionId)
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
  }, [sessionId, blank, running, getSessionProfile]);

  if (
    view === undefined ||
    view.profiles.length < 2 ||
    view.withoutSandbox === true ||
    (typeof preset === "string" && view.noSandboxPresets?.includes(preset))
  ) {
    return null;
  }

  const choose = (profile: string) => {
    setOpen(false);
    if (profile === view.selected) {
      return;
    }
    setBusy(true);
    setSessionProfile(sessionId, profile)
      .then(setView)
      .catch(() => getSessionProfile(sessionId).then(setView, () => {}))
      .finally(() => setBusy(false));
  };

  // A running turn may be provisioning right now; do not race it.
  const disabled = view.locked || running || busy;
  return (
    <Menu
      open={open}
      side="top"
      items={view.profiles.map(({ name, backend }) => ({
        id: name,
        label: (
          <>
            {name}
            <span
              style={{
                marginLeft: 8,
                fontSize: 11,
                color: "var(--dsw-alias-label-caption)",
              }}
            >
              {backend}
            </span>
          </>
        ),
      }))}
      selectedId={view.selected}
      onSelect={choose}
      onClose={() => setOpen(false)}
      anchor={
        <button
          type="button"
          data-testid="dsh-yawn-profile"
          aria-label={`Sandbox profile: ${view.selected}`}
          aria-haspopup="menu"
          aria-expanded={open}
          title={
            view.locked
              ? "This session already has a sandbox"
              : "Sandbox profile for this session"
          }
          disabled={disabled}
          onClick={() => setOpen(!open)}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            height: 28,
            minWidth: 0,
            maxWidth: 220,
            padding: "0 4px 0 8px",
            background: hovered && !disabled ? hoverBackground : "none",
            border: "none",
            borderRadius: 24,
            color: disabled ? "var(--dsw-alias-label-dimmed)" : labelColor,
            cursor: disabled ? "default" : "pointer",
            font: "inherit",
            fontSize: 13,
            fontWeight: 500,
            lineHeight: "20px",
          }}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
          <SandboxIcon />
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {view.selected}
          </span>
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

const labelColor = "var(--dsw-alias-label-secondary)";
const hoverBackground = "var(--dsw-alias-interactive-bg-hover)";
