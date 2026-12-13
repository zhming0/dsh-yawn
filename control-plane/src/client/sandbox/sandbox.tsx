import { useEffect, useState, type ReactNode } from "react";

import {
  fileSizeText,
  StateDot,
  type StateDotState,
} from "@deepseek-ai/dsh-client-ui-primitives";
// Type-only import for the declaration merge that defines the
// `conversation.view` slot key and the session standard props.
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots";

import type {
  SandboxHostFacts,
  SandboxLiveFacts,
  SandboxStatusView,
} from "../../sandbox/sandbox-status-remote.js";

import { sandboxPhaseText } from "./sandbox-phase.js";

export interface SandboxStatusActions {
  getSandboxStatus: (sessionId: string) => Promise<SandboxStatusView>;
}

type SandboxStatusTabProps = PropsRuntime<"conversation.view"> &
  SandboxStatusActions;

/**
 * The Sandbox view: what the session's sandbox is, and what the machine says
 * about itself while it is up. Reads are subject to the same rule as the "@"
 * file index: they describe a hibernated sandbox without waking it, so the
 * host half is always there and the live half appears only when a runner is
 * already attached.
 */
export function SandboxStatusTab({
  sessionId: id,
  useSession,
  getSandboxStatus,
}: SandboxStatusTabProps) {
  const sessionId = String(id);
  const running = useSession((s) => s.running);
  const [view, setView] = useState<SandboxStatusView>();
  const [error, setError] = useState<string>();
  const [fetchedAt, setFetchedAt] = useState<number>();

  useEffect(() => {
    let cancelled = false;
    const fetch = () => {
      getSandboxStatus(sessionId).then(
        (next) => {
          if (!cancelled) {
            setView(next);
            setError(undefined);
            setFetchedAt(Date.now());
          }
        },
        (reason: unknown) => {
          if (!cancelled) {
            setError(describe(reason));
          }
        },
      );
    };
    fetch();
    // A turn is when a sandbox is provisioned, woken, or replaced, so the
    // view follows the turn while one runs. A hibernation has no such edge to
    // follow, hence the slower poll.
    const timer = setInterval(fetch, running ? 5_000 : 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sessionId, running, getSandboxStatus]);

  return (
    <div
      style={{
        height: "100%",
        overflowY: "auto",
        padding: "16px 20px 32px",
        color: "var(--dsw-alias-label-primary)",
      }}
    >
      <div style={{ maxWidth: 720 }}>
        <header
          style={{
            display: "flex",
            alignItems: "baseline",
            gap: 8,
            marginBottom: 12,
          }}
        >
          <h2 style={{ margin: 0, fontSize: 18 }}>Sandbox</h2>
          {fetchedAt !== undefined && (
            <span style={{ fontSize: 12, color: captionColor }}>
              updated {new Date(fetchedAt).toLocaleTimeString()}
            </span>
          )}
        </header>

        {error !== undefined && (
          <p
            style={{
              margin: "0 0 12px",
              color: "var(--dsw-alias-label-error)",
            }}
          >
            {error}
          </p>
        )}

        {view?.phase !== undefined && (
          <p role="status" style={{ margin: "0 0 12px", color: captionColor }}>
            {sandboxPhaseText(view.phase)}
          </p>
        )}

        {view?.sandbox === undefined ? (
          view?.phase === undefined ? (
            <p style={{ margin: 0, color: captionColor }}>
              {view?.withoutSandbox
                ? "This session runs without a sandbox: its preset has no file or shell tool."
                : "This session has no sandbox yet. It is provisioned when you send the first prompt."}
            </p>
          ) : null
        ) : (
          <SandboxFacts
            sandbox={view.sandbox}
            live={view.live}
            {...(view.previewDomain === undefined
              ? {}
              : { previewDomain: view.previewDomain })}
          />
        )}
      </div>
    </div>
  );
}

function SandboxFacts({
  sandbox,
  live,
  previewDomain,
}: {
  sandbox: SandboxHostFacts;
  live: SandboxLiveFacts | undefined;
  previewDomain?: string;
}) {
  const { state } = sandbox;
  return (
    <>
      <Section title="Lifecycle">
        <Row label="State">
          <span
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <StateDot state={stateDot(state)} />
            {stateText(state)}
          </span>
        </Row>
        <Row label="Backend">{sandbox.backend}</Row>
        <Row label="Profile">{sandbox.profile}</Row>
        {sandbox.image !== undefined && (
          <Row label="Image">{sandbox.image}</Row>
        )}
        {sandbox.sandboxId !== undefined && (
          <Row label="Sandbox ID">{sandbox.sandboxId}</Row>
        )}
        <Row label="Started">
          {new Date(sandbox.startedAt).toLocaleString()}
        </Row>
        {sandbox.expiresAt !== undefined && (
          <Row label="Expires">
            {new Date(sandbox.expiresAt).toLocaleString()}
          </Row>
        )}
        <Row label="Web preview">
          {sandbox.previewHost !== undefined ? (
            <span>
              <a
                href={`${location.protocol}//${sandbox.previewHost}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {`${location.protocol}//${sandbox.previewHost}`}
              </a>
              <br />
              <span style={{ fontSize: 12, color: captionColor }}>
                Opens this sandbox's servers in a browser tab. The address keeps
                working across a hibernate and wake; the port is part of the
                name, as the links under Listening ports show.
              </span>
            </span>
          ) : (
            <span style={{ fontSize: 13, color: captionColor }}>
              {previewDomain === undefined
                ? "Not configured: set a preview domain (preview.domain in the sandbox-manager settings) and expose its listener, and each sandbox serves its HTTP servers at its own address."
                : "This sandbox has no ID yet, so there is nothing to open."}
            </span>
          )}
        </Row>
      </Section>

      <Section title="Machine">
        {live === undefined ? (
          <p style={{ margin: 0, color: captionColor }}>
            {state === "running"
              ? "Waiting for the sandbox to report in."
              : "The sandbox is not running, so it cannot report. Everything above comes from the control plane."}
          </p>
        ) : (
          <>
            <Row label="Hostname">{live.hostname}</Row>
            <Row label="Listening ports">
              {live.listeningPorts.length === 0
                ? "none"
                : live.listeningPorts.map((port, index) => {
                    const host = withPreviewPort(
                      sandbox.previewHost ?? "",
                      String(port),
                    );
                    return (
                      <span key={port}>
                        {index > 0 && ", "}
                        {host === undefined ? (
                          String(port)
                        ) : (
                          <a
                            href={`${location.protocol}//${host}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {port}
                          </a>
                        )}
                      </span>
                    );
                  })}
              <br />
              <span style={{ fontSize: 12, color: captionColor }}>
                Servers the session started; each opens in a browser tab at its
                own address.
              </span>
            </Row>
            <Row label="System">
              {[live.osName, live.kernelVersion, live.architecture]
                .filter((part) => part !== "")
                .join(" · ")}
            </Row>
            <Row label="CPU">{live.cpuCount} cores</Row>
            <Row label="Memory">{fileSizeText(live.memoryTotalBytes)}</Row>
            <Row label="Uptime">{uptimeText(live.uptimeSeconds)}</Row>
            <Row label="Workspace disk">
              {diskText(
                live.workspaceDiskUsedBytes,
                live.workspaceDiskTotalBytes,
              )}
            </Row>
            <Row label="Filesystem">
              {diskText(
                live.filesystemDiskUsedBytes,
                live.filesystemDiskTotalBytes,
              )}
            </Row>
          </>
        )}
      </Section>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ marginBottom: 20 }}>
      <h3
        style={{
          margin: "0 0 6px",
          fontSize: 12,
          fontWeight: 600,
          letterSpacing: ".04em",
          textTransform: "uppercase",
          color: captionColor,
        }}
      >
        {title}
      </h3>
      <div>{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "140px 1fr",
        gap: 12,
        padding: "4px 0",
        fontSize: 13,
      }}
    >
      <span style={{ color: "var(--dsw-alias-label-secondary)" }}>{label}</span>
      <span style={{ overflowWrap: "anywhere" }}>{children}</span>
    </div>
  );
}

const captionColor = "var(--dsw-alias-label-caption)";

/**
 * Swap the port segment of a preview host. The shape is the control plane's
 * (`<sandboxId>-p<port>.<domain>`, see src/previews/preview.ts); only the first
 * label's trailing marker is touched, and anything that does not parse
 * leaves the host alone.
 */
function withPreviewPort(host: string, port: string): string | undefined {
  const trimmed = port.trim();
  if (!/^\d{1,5}$/.test(trimmed)) {
    return undefined;
  }
  const number = Number(trimmed);
  if (number < 1 || number > 65_535) {
    return undefined;
  }
  if (!/^[a-z0-9-]+-p\d{1,5}\./.test(host)) {
    return undefined;
  }
  return host.replace(/-p\d{1,5}\./, `-p${trimmed}.`);
}

function stateDot(state: SandboxHostFacts["state"]): StateDotState {
  return state === "running" ? "ongoing" : "idle";
}

function stateText(state: SandboxHostFacts["state"]): string {
  switch (state) {
    case "running":
      return "Running";
    case "hibernated":
      return "Hibernated";
    case "checkpointed":
      return "Checkpointed";
  }
}

function diskText(used: number, total: number): string {
  if (total <= 0) {
    return "unavailable";
  }
  const percent = Math.round((used / total) * 100);
  return `${fileSizeText(used)} of ${fileSizeText(total)} used (${percent}%)`;
}

function uptimeText(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) {
    return `${days}d ${hours}h`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  return `${minutes}m`;
}

function describe(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
