import type { ReactNode } from "react";

/** Scrollable, width-limited body for a conversation view tab. */
export function ViewPage({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        height: "100%",
        overflowY: "auto",
        padding: "16px 20px 32px",
        color: "var(--dsw-alias-label-primary)",
      }}
    >
      <div style={{ maxWidth: 720 }}>{children}</div>
    </div>
  );
}
