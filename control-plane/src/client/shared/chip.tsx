import type { CSSProperties, ReactNode } from "react";

import { IconChevronDownOutlineMedium } from "@deepseek-ai/dsh-client-ui-primitives";

const labelColor = "var(--dsw-alias-label-secondary)";
const hoverBackground = "var(--dsw-alias-interactive-bg-hover)";

/** The shared look for the composer-row chips. */
export function chipButtonStyle({
  disabled,
  hovered,
}: {
  disabled: boolean;
  hovered: boolean;
}): CSSProperties {
  return {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    height: 28,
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
  };
}

/** A menu row's muted detail after its name. */
export function ChipCaption({ children }: { children: ReactNode }) {
  return (
    <span
      style={{
        marginLeft: 8,
        fontSize: 11,
        color: "var(--dsw-alias-label-caption)",
      }}
    >
      {children}
    </span>
  );
}

export function ChipChevron({ open }: { open: boolean }) {
  return (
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
  );
}
