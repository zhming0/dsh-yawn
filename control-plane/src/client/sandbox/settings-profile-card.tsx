import type { ReactNode } from "react";

import { Tag } from "@deepseek-ai/dsh-client-ui-primitives";

import type { SandboxProfileOptionView } from "../../sandbox/sandbox-settings-remote.js";
import { secondaryTextStyle } from "../shared/settings-page-style.js";
import { ConfirmActions, SmallButton } from "../shared/settings-ui.js";
import { BackendIcon } from "./backend-icons.js";
import {
  BACKEND_FIELDS,
  BACKEND_LABELS,
  INTERNAL_PROFILE_FIELDS,
  cardStyle,
  formatDuration,
} from "./settings-shared.js";

export interface ProfileCardProps {
  profile: SandboxProfileOptionView;
  isDefault: boolean;
  confirming: boolean;
  disabled: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}

/**
 * One profile: a header naming it and its backend, then one row per setting.
 * The timers always show, with the inherited value marked as the default, so
 * the card says what the host applies. Delete asks once before it removes.
 */
export function ProfileCard({
  profile,
  isDefault,
  confirming,
  disabled,
  onEdit,
  onDelete,
  onCancelDelete,
  onConfirmDelete,
}: ProfileCardProps) {
  const rows: Array<{ label: string; value: ReactNode }> = [];
  const known = BACKEND_FIELDS[profile.backend] ?? [];
  for (const field of known) {
    const raw = profile.fields[field.key];
    if (field.key === "idleMs" || field.key === "readyTimeoutMs") {
      const ms =
        field.key === "idleMs" ? profile.idleMs : profile.readyTimeoutMs;
      if (ms !== undefined) {
        rows.push({
          label: field.label,
          value: (
            <>
              {formatDuration(ms)}
              {raw === undefined ? (
                <span style={{ color: "var(--dsw-alias-label-secondary)" }}>
                  {" "}
                  · default
                </span>
              ) : null}
            </>
          ),
        });
      }
    } else if (raw !== undefined) {
      rows.push({ label: field.label, value: <code>{raw}</code> });
    }
  }
  // A hand-edited field the page does not know still shows, under its key;
  // internal references stay out of the operator's view.
  for (const [key, raw] of Object.entries(profile.fields)) {
    if (
      !INTERNAL_PROFILE_FIELDS.has(key) &&
      !known.some((field) => field.key === key)
    ) {
      rows.push({ label: key, value: <code>{raw}</code> });
    }
  }

  return (
    <div style={{ ...cardStyle, padding: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          padding: "12px 14px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            minWidth: 0,
          }}
        >
          <BackendIcon backend={profile.backend} size={24} />
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{ fontWeight: 600 }}>{profile.name}</span>
              {isDefault ? <Tag tone="outline">default</Tag> : null}
            </div>
            <div style={secondaryTextStyle}>
              {BACKEND_LABELS[profile.backend] ?? profile.backend} ·{" "}
              {profile.locked ? "set by the deployment" : "added on this page"}
            </div>
          </div>
        </div>
        {profile.locked || confirming ? null : (
          <div style={{ display: "flex", gap: 6, flex: "none" }}>
            <SmallButton
              label="Edit"
              variant="outline"
              disabled={disabled}
              onClick={onEdit}
              ariaLabel={`Edit ${profile.name}`}
            />
            <SmallButton
              label="Delete"
              disabled={disabled}
              onClick={onDelete}
              ariaLabel={`Delete ${profile.name}`}
            />
          </div>
        )}
      </div>
      {confirming ? (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 14px",
            borderTop: "1px solid var(--dsw-alias-border-l2)",
          }}
        >
          <ConfirmActions
            prompt="Delete profile? Existing sessions using it may not resume."
            promptStyle={{ ...secondaryTextStyle, flex: 1 }}
            confirmAriaLabel={`Confirm delete ${profile.name}`}
            disabled={disabled}
            onCancel={onCancelDelete}
            onConfirm={onConfirmDelete}
          />
        </div>
      ) : null}
      {rows.length > 0 ? (
        <dl
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(140px, max-content) 1fr",
            columnGap: 16,
            rowGap: 6,
            margin: 0,
            padding: "10px 14px 12px",
            borderTop: "1px solid var(--dsw-alias-border-l2)",
            fontSize: 13,
          }}
        >
          {rows.map((row) => (
            <div key={row.label} style={{ display: "contents" }}>
              <dt style={{ color: "var(--dsw-alias-label-secondary)" }}>
                {row.label}
              </dt>
              <dd style={{ margin: 0, minWidth: 0, overflowWrap: "anywhere" }}>
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}
