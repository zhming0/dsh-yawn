/** Shared 16px outline glyphs for the bundle's chips and settings pages. */

import type { ReactNode } from "react";

interface OutlineIconProps {
  size?: number;
}

function OutlineIcon({
  size = 16,
  round = false,
  children,
}: OutlineIconProps & { round?: boolean; children: ReactNode }) {
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap={round ? "round" : undefined}
      strokeLinejoin="round"
      style={{ flex: "none" }}
    >
      {children}
    </svg>
  );
}

/** A box glyph; the primitives package ships nothing that reads as a sandbox. */
export function SandboxIcon({ size = 16 }: OutlineIconProps) {
  return (
    <OutlineIcon size={size}>
      <path d="M8 1.75 14 4.75v6.5L8 14.25 2 11.25v-6.5L8 1.75Z" />
      <path d="M2 4.75 8 7.75l6-3M8 7.75v6.5" />
    </OutlineIcon>
  );
}

/** A plug glyph for MCP servers. */
export function PlugIcon({ size = 16 }: OutlineIconProps) {
  return (
    <OutlineIcon size={size} round>
      <path d="M5.75 1.75v3M10.25 1.75v3" />
      <path d="M3.75 4.75h8.5v2.5a4.25 4.25 0 0 1-8.5 0v-2.5Z" />
      <path d="M8 11.5v2.75" />
    </OutlineIcon>
  );
}

/** A key glyph for stored secrets. */
export function KeyIcon({ size = 16 }: OutlineIconProps) {
  return (
    <OutlineIcon size={size} round>
      <circle cx="4.75" cy="8" r="2.5" />
      <path d="M7.25 8H14M11.25 8v2.25M13.25 8v1.5" />
    </OutlineIcon>
  );
}

/** A door with an arrow leaving it, for the Sign out menu row. */
export function SignOutIcon() {
  return (
    <OutlineIcon round>
      <path d="M6.5 2.5h-3A1.5 1.5 0 0 0 2 4v8a1.5 1.5 0 0 0 1.5 1.5h3" />
      <path d="M5.5 8H14" />
      <path d="m11.5 5.5 2.5 2.5-2.5 2.5" />
    </OutlineIcon>
  );
}
