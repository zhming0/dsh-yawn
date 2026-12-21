import { useEffect, useState, type FormEvent } from "react";

import { Input, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { SettingsSectionOwnerProps } from "@deepseek-ai/dsh-client-ui-settings/client";

import {
  DEFAULT_GIT_USERNAME,
  GITHUB_HOST,
  GITHUB_SECRET,
  GITHUB_USERNAME,
  hasGithubCredentialRow,
  type GitHostCredential,
} from "../../credentials/git-hosts.js";
import type { SecretSettingsView } from "../../credentials/secrets-remote.js";
import { describeError } from "../shared/errors.js";
import {
  actionsStyle,
  addButtonStyle,
  cardStyle,
  codeStyle,
  dialogErrorStyle,
  fieldLabelStyle,
  firstFieldLabelStyle,
  firstRowStyle,
  fullWidthInputStyle,
  groupHeadStyle,
  groupStyle,
  hintStyle,
  identityStyle,
  introStyle,
  listStyle,
  mutedStyle,
  rowStyle,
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

interface GitCredentialActions {
  getSecrets: () => Promise<SecretSettingsView>;
  setGitHost: (
    host: string,
    username: string,
    secret: string,
  ) => Promise<SecretSettingsView>;
  deleteGitHost: (host: string) => Promise<SecretSettingsView>;
}

type Dialog = { kind: "add" } | { kind: "edit"; entry: GitHostCredential };

/**
 * Settings page for the explicit Git credential table: which secret answers
 * for a host and which username Git sends. The built-in github.com entry is
 * shown read-only; a table row for github.com replaces it.
 */
export function GitCredentialsSettings({
  getSecrets,
  setGitHost,
  deleteGitHost,
}: SettingsSectionOwnerProps & GitCredentialActions) {
  const { settings, pending, error, run, act } =
    useSettingsResource(getSecrets);
  const [dialog, setDialog] = useState<Dialog>();
  const [confirming, setConfirming] = useState<string>();

  const remove = async (host: string) => {
    if (await act(() => deleteGitHost(host))) {
      setConfirming(undefined);
    }
  };

  const names = settings === undefined ? [] : allSecretNames(settings);
  const configured = new Set(names);
  const rows = settings?.gitHosts ?? [];
  const hasGithubRow = hasGithubCredentialRow(rows);

  return (
    <SettingsSection
      title="Git credentials"
      intro="New Workspaces clone over HTTPS. Add the token for a private host here; the password comes from the named secret, so a workspace that overrides the secret clones with its own value."
    >
      {settings === undefined && error === undefined ? (
        <LoadingLine style={introStyle} />
      ) : null}

      {settings !== undefined ? (
        <>
          <div style={groupStyle}>
            <h3 style={groupHeadStyle}>Hosts</h3>
            <ul style={{ ...cardStyle, ...listStyle }}>
              {hasGithubRow ? null : (
                <li style={firstRowStyle}>
                  <span style={identityStyle}>
                    <code style={codeStyle}>{GITHUB_HOST}</code>
                    <span style={mutedStyle}>{GITHUB_USERNAME}</span>
                    <code style={codeStyle}>{GITHUB_SECRET}</code>
                    <Tag tone="outline">built in</Tag>
                    {configured.has(GITHUB_SECRET) ? null : (
                      <Tag tone="warning">not set</Tag>
                    )}
                  </span>
                </li>
              )}
              {rows.map((entry) => (
                <li
                  key={entry.host}
                  style={
                    hasGithubRow && entry === rows[0] ? firstRowStyle : rowStyle
                  }
                >
                  <span style={identityStyle}>
                    <code style={codeStyle}>{entry.host}</code>
                    <span style={mutedStyle}>{entry.username}</span>
                    <code style={codeStyle}>{entry.secret}</code>
                    {configured.has(entry.secret) ? null : (
                      <Tag tone="warning">not set</Tag>
                    )}
                  </span>
                  <span style={actionsStyle}>
                    {confirming === entry.host ? (
                      <ConfirmActions
                        prompt="Remove?"
                        promptStyle={{ ...mutedStyle, marginRight: 4 }}
                        confirmLabel="Remove"
                        confirmAriaLabel={`Confirm remove ${entry.host}`}
                        disabled={pending}
                        onCancel={() => setConfirming(undefined)}
                        onConfirm={() => void remove(entry.host)}
                      />
                    ) : (
                      <>
                        <SmallButton
                          label="Edit"
                          disabled={pending}
                          onClick={() => {
                            setConfirming(undefined);
                            setDialog({ kind: "edit", entry });
                          }}
                          ariaLabel={`Edit ${entry.host}`}
                        />
                        <SmallButton
                          label="Remove"
                          disabled={pending}
                          onClick={() => setConfirming(entry.host)}
                          ariaLabel={`Remove ${entry.host}`}
                        />
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <button
            type="button"
            disabled={pending}
            onClick={() => {
              setConfirming(undefined);
              setDialog({ kind: "add" });
            }}
            style={{ ...addButtonStyle, opacity: pending ? 0.4 : 1 }}
          >
            <span aria-hidden="true">+</span> Add Git host
          </button>

          <GitHostDialog
            dialog={dialog}
            names={names}
            pending={pending}
            onSave={async (entry) => {
              await run(() =>
                setGitHost(entry.host, entry.username, entry.secret),
              );
            }}
            onClose={() => setDialog(undefined)}
          />
        </>
      ) : null}

      {error !== undefined ? <ErrorLine message={error} /> : null}
    </SettingsSection>
  );
}

interface GitHostDialogProps {
  dialog: Dialog | undefined;
  names: string[];
  pending: boolean;
  onSave: (entry: GitHostCredential) => Promise<void>;
  onClose: () => void;
}

/** Add a host, or edit one; the host is the key, so editing keeps it fixed. */
function GitHostDialog({
  dialog,
  names,
  pending,
  onSave,
  onClose,
}: GitHostDialogProps) {
  const [host, setHost] = useState("");
  const [username, setUsername] = useState(DEFAULT_GIT_USERNAME);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string>();
  const entry = dialog?.kind === "edit" ? dialog.entry : undefined;

  useEffect(() => {
    setHost(entry?.host ?? "");
    setUsername(entry?.username ?? DEFAULT_GIT_USERNAME);
    setSecret(entry?.secret ?? "");
    setError(undefined);
  }, [dialog, entry]);

  const editing = dialog?.kind === "edit";
  const trimmedHost = host.trim();
  const trimmedUsername = username.trim();
  const trimmedSecret = secret.trim();
  const complete =
    trimmedHost !== "" && trimmedUsername !== "" && trimmedSecret !== "";
  const missingSecret = trimmedSecret !== "" && !names.includes(trimmedSecret);
  const replacesBuiltIn = trimmedHost.toLowerCase() === GITHUB_HOST;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || !complete) {
      return;
    }
    setError(undefined);
    try {
      await onSave({
        host: trimmedHost,
        username: trimmedUsername,
        secret: trimmedSecret,
      });
      onClose();
    } catch (reason) {
      setError(describeError(reason));
    }
  };

  return (
    <FormModal
      open={dialog !== undefined}
      title={editing ? `Edit ${dialog.entry.host}` : "Add Git host"}
      formId="dsh-yawn-git-host-form"
      busy={pending}
      submitDisabled={pending || !complete}
      submitLabel={pending ? "Saving…" : "Save"}
      onSubmit={submit}
      onCancel={onClose}
    >
      <label htmlFor="dsh-yawn-git-host" style={firstFieldLabelStyle}>
        Host
      </label>
      <Input
        id="dsh-yawn-git-host"
        {...(editing ? {} : { "data-modal-autofocus": true })}
        placeholder="git.example.com"
        autoComplete="off"
        spellCheck={false}
        value={host}
        disabled={pending || editing}
        onChange={(event) => setHost(event.currentTarget.value)}
        style={fullWidthInputStyle}
      />
      <label htmlFor="dsh-yawn-git-username" style={fieldLabelStyle}>
        Username
      </label>
      <Input
        id="dsh-yawn-git-username"
        placeholder={DEFAULT_GIT_USERNAME}
        autoComplete="off"
        spellCheck={false}
        value={username}
        disabled={pending}
        onChange={(event) => setUsername(event.currentTarget.value)}
        style={fullWidthInputStyle}
      />
      <label htmlFor="dsh-yawn-git-secret" style={fieldLabelStyle}>
        Secret
      </label>
      <Input
        id="dsh-yawn-git-secret"
        {...(editing ? { "data-modal-autofocus": true } : {})}
        list="dsh-yawn-git-secret-names"
        placeholder="GITHUB_TOKEN"
        autoComplete="off"
        spellCheck={false}
        value={secret}
        disabled={pending}
        onChange={(event) => setSecret(event.currentTarget.value)}
        style={fullWidthInputStyle}
      />
      <datalist id="dsh-yawn-git-secret-names">
        {names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <p style={hintStyle}>
        Git sends the username and the secret&apos;s value. A workspace-scoped
        secret overrides the global one there.
      </p>
      {replacesBuiltIn ? (
        <p style={hintStyle}>
          This row replaces the built-in {GITHUB_SECRET} credential for{" "}
          {GITHUB_HOST}, even before the secret is set. Remove the row to use
          the built-in.
        </p>
      ) : null}
      {missingSecret ? (
        <p style={hintStyle}>
          No secret is named {trimmedSecret} yet. Add it on the Secrets page.
        </p>
      ) : null}
      {error !== undefined ? (
        <ErrorLine message={error} style={dialogErrorStyle} />
      ) : null}
    </FormModal>
  );
}

function allSecretNames(settings: SecretSettingsView): string[] {
  const names = [
    ...settings.global,
    ...settings.workspaces.flatMap((workspace) => workspace.names),
  ];
  return [...new Set(names)].sort();
}
