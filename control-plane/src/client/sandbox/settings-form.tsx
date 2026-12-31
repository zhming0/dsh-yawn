import { useEffect, useState, type FormEvent } from "react";

import { Input } from "@deepseek-ai/dsh-client-ui-primitives";
import type { CredentialInfo } from "@deepseek-ai/dsh-credentials/types";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";

import {
  defaultControlPlaneUrl,
  workspacePlaceholder,
} from "../../core/sandbox-platform.js";
import { controlStyle, messageStyle } from "../shared/settings-page-style.js";
import { FormModal, SmallButton } from "../shared/settings-ui.js";
import {
  BACKEND_FIELDS,
  BACKEND_LABELS,
  MINUTE,
  formTokenCredential,
  isPositiveWholeNumber,
  labelStyle,
  profileFromDraft,
  type ProfileDraft,
  type SandboxesSettingsActions,
} from "./settings-shared.js";

/** The stored fields as the form shows them: minute fields in minutes. */
function toFormFields(draft: ProfileDraft): ProfileDraft {
  const fields = { ...draft.fields };
  for (const field of BACKEND_FIELDS[draft.backend] ?? []) {
    const raw = fields[field.key];
    if (field.kind === "minutes" && raw !== undefined && raw !== "") {
      fields[field.key] = String(Number(raw) / MINUTE);
    }
  }
  return { ...draft, fields };
}

/** The browser's origin, which the Buildkite tunnel URL should share. */
function currentWebOrigin(): string | undefined {
  return typeof window === "undefined" ? undefined : window.location.origin;
}

const BACKENDS = ["docker", "kas", "buildkite"] as const;
const fieldStyle = { display: "flex", flexDirection: "column" } as const;

export interface ProfileFormProps {
  /** The profile to edit, or a blank draft for a new one. */
  initial: ProfileDraft;
  /** The name the profile was opened under; undefined for a new profile. */
  originalName?: string | undefined;
  /** The backend it was opened under, so a rename keeps its token reference. */
  originalBackend?: string | undefined;
  /** The host's tunnel listener port, for the Docker default URL. */
  tunnelPort: number;
  writable: boolean;
  pending: boolean;
  describeCredentials: SandboxesSettingsActions["describeCredentials"];
  /**
   * Saves the profile and its token. The page closes the form when it
   * resolves true, so a failed write keeps the draft the operator typed.
   */
  onSubmit: (
    name: string,
    profile: Record<string, JsonValue>,
    token: string,
  ) => Promise<boolean>;
  /** Clears the token stored at one credential reference. */
  onClearToken: (ref: string) => Promise<boolean>;
  onCancel: () => void;
}

/**
 * The create-or-edit form for one sandbox profile, with the Buildkite token as
 * a write-only field. A profile may name its credential explicitly; otherwise
 * a Buildkite profile uses the name derived from the profile, and a rename
 * keeps the reference it was opened with.
 */
export function ProfileForm({
  initial,
  originalName,
  originalBackend,
  tunnelPort,
  writable,
  pending,
  describeCredentials,
  onSubmit,
  onClearToken,
  onCancel,
}: ProfileFormProps) {
  const webOrigin = currentWebOrigin();
  const [draft, setDraft] = useState<ProfileDraft>(() => {
    const next = toFormFields(initial);
    if (next.fields.controlPlaneUrl === undefined) {
      const fallback = defaultControlPlaneUrl(
        next.backend,
        tunnelPort,
        webOrigin,
      );
      if (fallback !== undefined) {
        next.fields.controlPlaneUrl = fallback;
      }
    }
    return next;
  });
  /** Whether the operator has set the URL, so a backend switch keeps it. */
  const [urlOverridden, setUrlOverridden] = useState(
    initial.fields.controlPlaneUrl !== undefined &&
      initial.fields.controlPlaneUrl.trim() !== "",
  );
  /** The Buildkite token typed in this form; never read back from the host. */
  const [token, setToken] = useState("");
  const [tokenInfo, setTokenInfo] = useState<CredentialInfo>();
  const name = draft.name.trim();
  const fields = BACKEND_FIELDS[draft.backend] ?? [];
  // A minute field saves only a positive whole number; blank is fine only
  // where the field is optional.
  const minutesValid = fields.every((field) => {
    if (field.kind !== "minutes") {
      return true;
    }
    const text = (draft.fields[field.key] ?? "").trim();
    return text === "" ? field.optional === true : isPositiveWholeNumber(text);
  });
  const tokenOwner =
    originalBackend === "buildkite" && originalName !== undefined
      ? originalName
      : name;
  const tokenRef = formTokenCredential(
    originalName,
    tokenOwner,
    draft.backend,
    draft.fields.tokenCredential,
  );
  const tokenStored =
    tokenInfo?.configured === true && tokenInfo.source !== "env";

  useEffect(() => {
    if (tokenRef === "") {
      setTokenInfo(undefined);
      return;
    }
    let cancelled = false;
    describeCredentials([tokenRef])
      .then((described) => {
        if (!cancelled) {
          setTokenInfo(described[tokenRef]);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setTokenInfo(undefined);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [describeCredentials, tokenRef]);

  const updateField = (key: string, value: string) => {
    if (key === "controlPlaneUrl") {
      setUrlOverridden(true);
    }
    setDraft((current) => ({
      ...current,
      fields: { ...current.fields, [key]: value },
    }));
  };

  const changeBackend = (backend: string) => {
    setDraft((current) => {
      const fields = { ...current.fields };
      if (!urlOverridden) {
        const fallback = defaultControlPlaneUrl(backend, tunnelPort, webOrigin);
        if (fallback === undefined) {
          delete fields.controlPlaneUrl;
        } else {
          fields.controlPlaneUrl = fallback;
        }
      }
      return { ...current, backend, fields };
    });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void onSubmit(name, profileFromDraft(draft, urlOverridden), token);
  };

  const clearToken = async () => {
    if (tokenRef === "" || !(await onClearToken(tokenRef))) {
      return;
    }
    setTokenInfo((current) =>
      current === undefined ? current : { ...current, configured: false },
    );
  };

  const title =
    originalName === undefined
      ? "New profile"
      : name === originalName
        ? `Edit ${originalName}`
        : `Rename ${originalName}`;
  const canSave =
    !pending && writable && draft.name.trim() !== "" && minutesValid;

  return (
    <FormModal
      title={title}
      formId="dsh-yawn-profile-form"
      busy={pending}
      submitDisabled={!canSave}
      submitLabel={pending ? "Saving…" : "Save profile"}
      onSubmit={submit}
      onCancel={onCancel}
      footerNote={
        originalName === undefined
          ? undefined
          : "Updating this profile can break existing sessions, including replacing a saved sandbox and losing its workspace."
      }
    >
      <label
        htmlFor="dsh-yawn-profile-name"
        style={{ ...labelStyle, marginTop: 0 }}
      >
        Name
      </label>
      <Input
        id="dsh-yawn-profile-name"
        data-modal-autofocus
        placeholder="standard"
        value={draft.name}
        disabled={pending}
        onChange={(event) => {
          // Read the value now: the state updater runs after dispatch, when
          // currentTarget is already null.
          const name = event.currentTarget.value;
          setDraft((current) => ({ ...current, name }));
        }}
      />
      <label htmlFor="dsh-yawn-profile-backend" style={labelStyle}>
        Backend
      </label>
      <select
        id="dsh-yawn-profile-backend"
        value={draft.backend}
        disabled={pending}
        onChange={(event) => {
          changeBackend(event.currentTarget.value);
        }}
        style={controlStyle}
      >
        {BACKENDS.map((backend) => (
          <option key={backend} value={backend}>
            {BACKEND_LABELS[backend] ?? backend}
          </option>
        ))}
      </select>
      {fields.map((field) => (
        <div key={field.key} style={fieldStyle}>
          <label
            htmlFor={`dsh-yawn-profile-field-${field.key}`}
            style={labelStyle}
          >
            {field.label}
            {field.kind === "minutes" ? " (minutes)" : ""}
            {field.optional === true ? (
              <span style={{ color: "var(--dsw-alias-label-secondary)" }}>
                {" "}
                optional
              </span>
            ) : null}
          </label>
          {field.kind === "select" ? (
            <select
              id={`dsh-yawn-profile-field-${field.key}`}
              value={draft.fields[field.key] ?? ""}
              disabled={pending}
              onChange={(event) =>
                updateField(field.key, event.currentTarget.value)
              }
              style={controlStyle}
            >
              {(field.options ?? []).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : (
            <Input
              id={`dsh-yawn-profile-field-${field.key}`}
              inputMode={field.kind === "minutes" ? "decimal" : undefined}
              placeholder={
                field.kind === "minutes"
                  ? "default"
                  : field.key === "workspace"
                    ? workspacePlaceholder(draft.fields.platform, draft.backend)
                    : undefined
              }
              value={draft.fields[field.key] ?? ""}
              disabled={pending}
              onChange={(event) =>
                updateField(field.key, event.currentTarget.value)
              }
            />
          )}
        </div>
      ))}
      {draft.backend === "buildkite" ? (
        <div style={fieldStyle}>
          <label htmlFor="dsh-yawn-buildkite-token" style={labelStyle}>
            API token
          </label>
          <Input
            id="dsh-yawn-buildkite-token"
            type="password"
            autoComplete="off"
            placeholder={
              tokenStored
                ? "stored (write-only)"
                : tokenInfo?.configured
                  ? "supplied by the environment"
                  : "paste an API token"
            }
            value={token}
            disabled={pending}
            onChange={(event) => setToken(event.currentTarget.value)}
          />
          <div
            style={{
              ...messageStyle,
              display: "flex",
              alignItems: "center",
              gap: 8,
              marginTop: 6,
              fontSize: 13,
            }}
          >
            <span>
              {tokenStored
                ? "Stored write-only on the control plane for this profile. It never reaches a sandbox."
                : tokenInfo?.configured
                  ? "Currently supplied by an environment variable on the control plane."
                  : "Used for this profile's Buildkite API calls. Stored write-only on the control plane; it never reaches a sandbox."}
            </span>
            {tokenStored ? (
              <SmallButton
                label="Clear"
                disabled={pending}
                onClick={() => void clearToken()}
              />
            ) : null}
          </div>
        </div>
      ) : null}
    </FormModal>
  );
}
