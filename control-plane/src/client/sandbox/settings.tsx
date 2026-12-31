import { useEffect, useState } from "react";

import type { SettingsSectionOwnerProps } from "@deepseek-ai/dsh-client-ui-settings/client";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";

import type { SandboxSettingsView } from "../../sandbox/sandbox-settings-remote.js";
import { describeError } from "../shared/errors.js";
import {
  messageStyle,
  noteStyle,
  pageErrorStyle,
  pageSuccessStyle,
} from "../shared/settings-page-style.js";
import {
  ConfirmActions,
  ErrorLine,
  LoadingLine,
  SettingsSection,
  SmallButton,
} from "../shared/settings-ui.js";
import { DefaultsCard } from "./settings-defaults.js";
import { ProfileForm } from "./settings-form.js";
import { ProfileCard } from "./settings-profile-card.js";
import {
  cardStyle,
  effectiveTokenCredential,
  type TimerKey,
  sectionHeadingStyle,
  type ProfileDraft,
  type SandboxesSettingsActions,
  profileRemoveOps,
  profileSaveOps,
  profileWithTokenCredential,
  tokenCredentialOwner,
  unlistedProfileFields,
} from "./settings-shared.js";

/** The `sandbox-manager` namespace this page edits. */
const NS = "sandbox-manager";

type SandboxesSettingsProps = SettingsSectionOwnerProps &
  SandboxesSettingsActions;

/**
 * Settings page for sandbox profiles and lifecycle timers. The host sends one
 * combined view — the deployment's settings with the page's edits applied —
 * and this page only displays it and writes the page's own layer, so profiles
 * the deployment configures stay locked and every editable field stays one
 * reset away.
 */
export function SandboxesSettings({
  updateSettings,
  mutateSettings,
  replaceSettings,
  describeCredentials,
  setCredential,
  unsetCredential,
  getSandboxSettings,
}: SandboxesSettingsProps) {
  const [view, setView] = useState<SandboxSettingsView>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [pending, setPending] = useState(false);
  /** The profile being created or edited; undefined closes the form. */
  const [editing, setEditing] = useState<{
    draft: ProfileDraft;
    /** The name it was opened under, undefined for a new profile. */
    originalName: string | undefined;
    /** The backend it was opened under, so a rename keeps its token. */
    originalBackend: string | undefined;
    seq: number;
  }>();
  /** The profile whose delete confirmation is open. */
  const [confirming, setConfirming] = useState<string>();
  /** Whether the bulk reset confirmation is open. */
  const [confirmingReset, setConfirmingReset] = useState(false);
  /** Open the form on one profile; the sequence remounts it if it is already open. */
  const openEditor = (
    draft: ProfileDraft,
    originalName?: string,
    originalBackend?: string,
  ) => {
    setConfirming(undefined);
    setEditing((current) => ({
      draft,
      originalName,
      originalBackend,
      seq: (current?.seq ?? 0) + 1,
    }));
  };

  useEffect(() => {
    let cancelled = false;
    getSandboxSettings()
      .then((settings) => {
        if (!cancelled) {
          setView(settings);
        }
      })
      .catch((reason) => {
        if (!cancelled) {
          setError(describeError(reason));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [getSandboxSettings]);

  /**
   * Run one settings write and re-read the combined view. A write failure is
   * reported and the view is re-read anyway, because the revision may have
   * moved under us: a concurrent editor, or a direct edit of the settings
   * document.
   */
  const write = async (
    action: (revision: number) => Promise<unknown>,
  ): Promise<boolean> => {
    if (view === undefined || pending) {
      return false;
    }
    const revision = view.revision;
    setPending(true);
    setError(undefined);
    setNotice(undefined);
    let succeeded = false;
    try {
      await action(revision);
      succeeded = true;
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      // A failed re-read only leaves the last view in place. Pending holds
      // through the re-read, so a second action cannot send the revision this
      // write already moved past.
      await getSandboxSettings().then(setView, () => {});
      setPending(false);
    }
    return succeeded;
  };

  /** Run a write and show a notice if it landed. */
  const writeWithNotice = (
    action: (revision: number) => Promise<unknown>,
    noticeText: string,
  ) =>
    void write(action).then((saved) => {
      if (saved) {
        setNotice(noticeText);
      }
    });

  const profiles = view?.profiles ?? [];
  const profileNames = profiles.map((profile) => profile.name);
  const lockedNames = profiles
    .filter((profile) => profile.locked)
    .map((profile) => profile.name);

  /**
   * Write the profile, then any token typed into the form. The credential
   * document is host-side, never pushed into a sandbox. A rename is one write
   * that removes the old name, so the page never shows both; it also pins the
   * profile's existing credential reference, which keeps the stored token
   * where it is.
   */
  const saveProfile = async (
    name: string,
    profile: Record<string, JsonValue>,
    token: string,
    originalName?: string,
    originalBackend?: string,
  ): Promise<boolean> => {
    const renamedFrom =
      originalName !== undefined && originalName !== name
        ? originalName
        : undefined;
    // Deployment profile names are reserved: the host keeps the deployment's
    // definition for them, so a page entry under one would never apply.
    if (lockedNames.includes(name)) {
      setError(
        `profile ${name} is configured by the deployment; pick another name`,
      );
      return false;
    }
    if (name !== originalName && profileNames.includes(name)) {
      setError(`profile ${name} already exists; pick another name`);
      return false;
    }
    const savedProfile = profileWithTokenCredential(
      {
        ...unlistedProfileFields(
          {
            name: originalName ?? name,
            backend: originalBackend ?? "",
            fields: editing?.draft.fields ?? {},
          },
          typeof profile.backend === "string" ? profile.backend : "",
          originalBackend,
        ),
        ...profile,
      },
      name,
      originalName,
      originalBackend,
    );
    const savedBackend =
      typeof savedProfile.backend === "string" ? savedProfile.backend : "";
    const savedRef = effectiveTokenCredential(
      name,
      savedBackend,
      typeof savedProfile.tokenCredential === "string"
        ? savedProfile.tokenCredential
        : undefined,
    );
    const originalRef =
      originalName === undefined
        ? undefined
        : effectiveTokenCredential(
            originalName,
            originalBackend ?? "",
            editing?.draft.fields.tokenCredential,
          );
    if (savedRef !== undefined && savedRef !== originalRef) {
      const taken = tokenCredentialOwner(profiles, name, savedRef);
      if (taken !== undefined) {
        setError(
          `profile ${taken} already uses the API token credential ${savedRef}; pick another credential`,
        );
        return false;
      }
    }
    const saved = await write((revision) =>
      mutateSettings(
        NS,
        profileSaveOps(
          name,
          savedProfile,
          originalName,
          renamedFrom !== undefined && view?.defaultProfile === renamedFrom,
        ),
        revision,
      ),
    );
    if (!saved) {
      return false;
    }
    // A rename is already written. Close the form before touching the
    // credential, so a credential failure cannot leave it editing a name that
    // now exists; the operator fixes the token on the renamed profile.
    if (renamedFrom !== undefined) {
      setEditing(undefined);
    }
    if (token !== "" && savedRef !== undefined) {
      setPending(true);
      try {
        await setCredential(savedRef, token);
      } catch (reason) {
        const verb = renamedFrom === undefined ? "saved" : "renamed";
        const message = `the profile was ${verb}, but its token could not be stored: ${describeError(reason)}`;
        setError(message);
        if (renamedFrom === undefined) {
          // The profile itself is saved; keep the form open with the typed
          // token so Save retries only the credential write.
          return false;
        }
        return true;
      } finally {
        setPending(false);
      }
    }
    if (renamedFrom !== undefined) {
      setNotice(`renamed profile ${renamedFrom} to ${name}`);
      return true;
    }
    setNotice(`saved profile ${name}`);
    setEditing(undefined);
    return true;
  };

  const clearStoredToken = async (ref: string): Promise<boolean> => {
    setPending(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await unsetCredential(ref);
      setNotice("cleared the stored token");
      return true;
    } catch (reason) {
      setError(describeError(reason));
      return false;
    } finally {
      setPending(false);
    }
  };

  const removeProfile = (name: string) => {
    const target = profiles.find((profile) => profile.name === name);
    const tokenRef =
      target === undefined
        ? undefined
        : effectiveTokenCredential(
            target.name,
            target.backend,
            target.fields.tokenCredential,
          );
    // Another profile may point at the same credential reference, either
    // because an old profile named one explicitly or because two names derive
    // the same string. Removing the shared token would break that profile.
    const shared =
      tokenRef !== undefined &&
      tokenCredentialOwner(profiles, name, tokenRef) !== undefined;
    const clearDefault =
      view?.overridden.defaultProfile === true && view.defaultProfile === name;
    void write((revision) =>
      mutateSettings(NS, profileRemoveOps(name, clearDefault), revision),
    ).then(async (removed) => {
      if (!removed) {
        return;
      }
      setConfirming(undefined);
      if (tokenRef === undefined || shared) {
        setNotice(
          shared
            ? `removed profile ${name}; kept the shared API token`
            : `removed profile ${name}`,
        );
        return;
      }
      setPending(true);
      try {
        // A profile owns the credential named after it; removing the profile
        // must not leave that secret behind for a future profile to inherit.
        await unsetCredential(tokenRef);
        setNotice(`removed profile ${name}`);
      } catch (reason) {
        setError(
          `the profile was removed, but its stored token could not be removed: ${describeError(reason)}`,
        );
      } finally {
        setPending(false);
      }
    });
  };

  const setTimer = (key: TimerKey, valueMs: number) =>
    writeWithNotice(
      (revision) => updateSettings(NS, { [key]: valueMs }, revision),
      "saved",
    );

  const unsetField = (path: string[], note: string) =>
    writeWithNotice(
      (revision) => mutateSettings(NS, [{ op: "unset", path }], revision),
      note,
    );

  const setDefaultProfile = (name: string) =>
    writeWithNotice(
      (revision) => updateSettings(NS, { defaultProfile: name }, revision),
      "saved the default profile",
    );

  const writable = view?.writable ?? false;
  const disabled = pending || !writable;
  const anyOverride =
    view !== undefined &&
    (Object.values(view.overridden).some(Boolean) ||
      profiles.some((profile) => !profile.locked));

  return (
    <SettingsSection
      title="Sandboxes"
      intro="Sandbox profiles and lifecycle timers. Changes apply on the host without a restart; existing sessions keep their sandbox, but changing or deleting a profile can stop them resuming."
    >
      {view === undefined && error === undefined ? <LoadingLine /> : null}

      {view !== undefined ? (
        <>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              margin: 0,
            }}
          >
            <h3 style={{ ...sectionHeadingStyle, margin: 0 }}>Profiles</h3>
            {editing === undefined ? (
              <SmallButton
                label="New profile"
                variant="primary"
                disabled={disabled}
                onClick={() =>
                  openEditor({ name: "", backend: "docker", fields: {} })
                }
              />
            ) : null}
          </div>

          {view.profiles.length === 0 ? (
            <p
              style={{
                ...cardStyle,
                margin: 0,
                color: "var(--dsw-alias-label-secondary)",
              }}
            >
              No sandbox profiles yet. Add one above so a session&apos;s first
              message can start a sandbox.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {view.profiles.map((profile) => (
                <ProfileCard
                  key={profile.name}
                  profile={profile}
                  isDefault={view.defaultProfile === profile.name}
                  confirming={confirming === profile.name}
                  disabled={disabled}
                  onEdit={() =>
                    openEditor(
                      {
                        name: profile.name,
                        backend: profile.backend,
                        fields: { ...profile.fields },
                      },
                      profile.name,
                      profile.backend,
                    )
                  }
                  onDelete={() => setConfirming(profile.name)}
                  onCancelDelete={() => setConfirming(undefined)}
                  onConfirmDelete={() => removeProfile(profile.name)}
                />
              ))}
            </div>
          )}

          {editing !== undefined ? (
            <ProfileForm
              key={editing.seq}
              initial={editing.draft}
              originalName={editing.originalName}
              originalBackend={editing.originalBackend}
              tunnelPort={view.tunnelPort}
              writable={writable}
              pending={pending}
              describeCredentials={describeCredentials}
              onSubmit={(name, profile, token) =>
                saveProfile(
                  name,
                  profile,
                  token,
                  editing.originalName,
                  editing.originalBackend,
                )
              }
              onClearToken={clearStoredToken}
              onCancel={() => setEditing(undefined)}
            />
          ) : null}

          <DefaultsCard
            defaultProfile={view.defaultProfile}
            idleMs={view.idleMs}
            expiresAfterMs={view.expiresAfterMs}
            readyTimeoutMs={view.readyTimeoutMs}
            overridden={view.overridden}
            profileNames={profileNames}
            writable={writable}
            pending={pending}
            onSetDefault={setDefaultProfile}
            onUnset={unsetField}
            onSetTimer={setTimer}
          />

          {anyOverride ? (
            <p
              style={{
                margin: 0,
                display: "flex",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              {confirmingReset ? (
                <ConfirmActions
                  prompt="Reset page overrides? Sessions on removed profiles may not resume."
                  promptStyle={messageStyle}
                  confirmLabel="Reset"
                  confirmAriaLabel="Confirm reset settings"
                  disabled={disabled}
                  onCancel={() => setConfirmingReset(false)}
                  onConfirm={() => {
                    setConfirmingReset(false);
                    writeWithNotice(
                      (revision) => replaceSettings(NS, {}, revision),
                      "returned every field to the deployment settings",
                    );
                  }}
                />
              ) : (
                <SmallButton
                  label="Reset everything to deployment settings"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setConfirmingReset(true)}
                />
              )}
            </p>
          ) : null}
        </>
      ) : null}

      {notice !== undefined ? (
        <p role="status" style={pageSuccessStyle}>
          {notice}
        </p>
      ) : null}
      {error !== undefined ? (
        <ErrorLine message={error} style={pageErrorStyle} />
      ) : null}

      <p style={noteStyle}>
        Deployment profiles come from{" "}
        <code>/etc/dsh-yawn/sandbox-settings.yaml</code>. Edits persist into the
        profile patch, <code>$DSH_HOME/profiles/web/cordis.patch.yml</code>,
        which is also editable by hand.
      </p>
    </SettingsSection>
  );
}
