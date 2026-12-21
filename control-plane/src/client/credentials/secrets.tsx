import { useEffect, useState, type CSSProperties, type FormEvent } from "react";

import { Input, Tag } from "@deepseek-ai/dsh-client-ui-primitives";
import type { SettingsSectionOwnerProps } from "@deepseek-ai/dsh-client-ui-settings/client";

import { gitHostsForSecret } from "../../credentials/git-hosts.js";
import type { SecretSettingsView } from "../../credentials/secrets-remote.js";
import { describeError } from "../shared/errors.js";
import { GLOBAL_SCOPE, ScopeSelector } from "../shared/scope-selector.js";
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
  monoStyle,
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

interface SecretsActions {
  getSecrets: () => Promise<SecretSettingsView>;
  setGlobalSecret: (name: string, value: string) => Promise<SecretSettingsView>;
  setWorkspaceSecret: (
    repositoryUrl: string,
    name: string,
    value: string,
  ) => Promise<SecretSettingsView>;
  deleteGlobalSecret: (name: string) => Promise<SecretSettingsView>;
  deleteWorkspaceSecret: (
    repositoryUrl: string,
    name: string,
  ) => Promise<SecretSettingsView>;
}

/** One secret, addressed by its scope: GLOBAL_SCOPE or a repository URL. */
interface SecretRef {
  scope: string;
  name: string;
}

/** The open dialog: a new secret, or a new value for an existing one. */
type Dialog = { kind: "add" } | ({ kind: "replace" } & SecretRef);

/**
 * Settings page for the host credential broker: every scope's secret names at
 * once, grouped like the stock Agent presets page, with adding and replacing
 * in a dialog. Values are write-only: saving one stores it, and nothing reads
 * it back.
 */
export function SecretsSettings({
  getSecrets,
  setGlobalSecret,
  setWorkspaceSecret,
  deleteGlobalSecret,
  deleteWorkspaceSecret,
}: SettingsSectionOwnerProps & SecretsActions) {
  const { settings, pending, error, run, act } =
    useSettingsResource(getSecrets);
  const [dialog, setDialog] = useState<Dialog>();
  const [confirming, setConfirming] = useState<SecretRef>();

  const save = async (scope: string, name: string, value: string) => {
    await run(() =>
      scope === GLOBAL_SCOPE
        ? setGlobalSecret(name, value)
        : setWorkspaceSecret(scope, name, value),
    );
  };

  const remove = async ({ scope, name }: SecretRef) => {
    if (
      await act(() =>
        scope === GLOBAL_SCOPE
          ? deleteGlobalSecret(name)
          : deleteWorkspaceSecret(scope, name),
      )
    ) {
      setConfirming(undefined);
    }
  };

  const globalNames = settings?.global ?? [];
  const workspaces = (settings?.workspaces ?? []).filter(
    (workspace) => workspace.names.length > 0,
  );
  const gitHostsForName = (name: string) =>
    settings === undefined ? [] : gitHostsForSecret(settings.gitHosts, name);

  // A row draws its own top divider; the global card has no header above
  // its first row, so that one goes without.
  const rows = (scope: string, names: string[], divideFirst: boolean) =>
    names.map((name, index) => (
      <li
        key={name}
        style={divideFirst || index > 0 ? rowStyle : firstRowStyle}
      >
        <span style={identityStyle}>
          <code style={codeStyle}>{name}</code>
          {gitHostsForName(name).map((host) => (
            <Tag key={host} tone="outline">
              Git: {host}
            </Tag>
          ))}
          {scope !== GLOBAL_SCOPE && globalNames.includes(name) ? (
            <Tag tone="outline">overrides global</Tag>
          ) : null}
        </span>
        <span style={actionsStyle}>
          {confirming?.scope === scope && confirming.name === name ? (
            <ConfirmActions
              prompt="Delete?"
              promptStyle={{ ...mutedStyle, marginRight: 4 }}
              confirmAriaLabel={`Confirm delete ${name}`}
              disabled={pending}
              onCancel={() => setConfirming(undefined)}
              onConfirm={() => void remove({ scope, name })}
            />
          ) : (
            <>
              <SmallButton
                label="Replace"
                disabled={pending}
                onClick={() => {
                  setConfirming(undefined);
                  setDialog({ kind: "replace", scope, name });
                }}
                ariaLabel={`Replace ${name}`}
              />
              <SmallButton
                label="Delete"
                disabled={pending}
                onClick={() => setConfirming({ scope, name })}
                ariaLabel={`Delete ${name}`}
              />
            </>
          )}
        </span>
      </li>
    ));

  return (
    <SettingsSection
      title="Secrets"
      intro="Environment variables for sandbox commands. Values are write-only."
    >
      {settings === undefined && error === undefined ? (
        <LoadingLine style={introStyle} />
      ) : null}

      {settings !== undefined ? (
        <>
          <div style={groupStyle}>
            <h3 style={groupHeadStyle}>Global</h3>
            <ul style={{ ...cardStyle, ...listStyle }}>
              {globalNames.length === 0 ? (
                <li style={{ ...firstRowStyle, ...mutedStyle }}>
                  No global secrets yet.
                </li>
              ) : (
                rows(GLOBAL_SCOPE, globalNames, false)
              )}
            </ul>
          </div>

          {workspaces.length > 0 ? (
            <div style={{ ...groupStyle, marginTop: 20 }}>
              <h3 style={groupHeadStyle}>Workspaces</h3>
              {workspaces.map((workspace) => (
                <div key={workspace.repositoryUrl} style={cardStyle}>
                  <div style={cardHeadStyle}>
                    <h4 style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>
                      {workspace.title}
                    </h4>
                    <span style={{ ...monoStyle, ...mutedStyle, fontSize: 11 }}>
                      {workspace.repositoryUrl}
                    </span>
                  </div>
                  <ul style={listStyle}>
                    {rows(workspace.repositoryUrl, workspace.names, true)}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}

          <button
            type="button"
            disabled={pending}
            onClick={() => {
              setConfirming(undefined);
              setDialog({ kind: "add" });
            }}
            style={{ ...addButtonStyle, opacity: pending ? 0.4 : 1 }}
          >
            <span aria-hidden="true">+</span> Add secret
          </button>

          <SecretDialog
            dialog={dialog}
            settings={settings}
            pending={pending}
            onSave={save}
            onClose={() => setDialog(undefined)}
          />
        </>
      ) : null}

      {error !== undefined ? <ErrorLine message={error} /> : null}
    </SettingsSection>
  );
}

interface SecretDialogProps {
  dialog: Dialog | undefined;
  settings: SecretSettingsView;
  pending: boolean;
  onSave: (scope: string, name: string, value: string) => Promise<void>;
  onClose: () => void;
}

/**
 * Add a secret, or replace the value of one. Replacing fixes the name and
 * scope, because a value cannot be read back to move it.
 */
function SecretDialog({
  dialog,
  settings,
  pending,
  onSave,
  onClose,
}: SecretDialogProps) {
  const [scope, setScope] = useState(GLOBAL_SCOPE);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();

  useEffect(() => {
    setScope(dialog?.kind === "replace" ? dialog.scope : GLOBAL_SCOPE);
    setName(dialog?.kind === "replace" ? dialog.name : "");
    setValue("");
    setError(undefined);
  }, [dialog]);

  const replacing = dialog?.kind === "replace";
  const trimmed = name.trim();
  const workspace = settings.workspaces.find(
    (candidate) => candidate.repositoryUrl === scope,
  );
  const namesInScope =
    scope === GLOBAL_SCOPE ? settings.global : (workspace?.names ?? []);
  const replaceNote = `${
    scope === GLOBAL_SCOPE
      ? "Global secret"
      : `Secret for ${workspace?.title ?? scope}`
  }. The new value replaces the saved one.`;

  // Hints help pick a name and scope, so only adding shows them.
  const hints: string[] = [];
  if (!replacing) {
    if (namesInScope.includes(trimmed)) {
      hints.push("Already set here; saving replaces its value.");
    } else if (scope !== GLOBAL_SCOPE && settings.global.includes(trimmed)) {
      hints.push("Overrides the global value in this workspace.");
    }
    for (const host of gitHostsForSecret(settings.gitHosts, trimmed)) {
      hints.push(`Also used as the Git credential for ${host}.`);
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || trimmed === "" || value === "") {
      return;
    }
    setError(undefined);
    try {
      await onSave(scope, trimmed, value);
      onClose();
    } catch (reason) {
      setError(describeError(reason));
    }
  };

  return (
    <FormModal
      open={dialog !== undefined}
      title={replacing ? `Replace ${dialog.name}` : "Add secret"}
      description={replacing ? replaceNote : undefined}
      formId="dsh-yawn-secret-form"
      busy={pending}
      submitDisabled={pending || trimmed === "" || value === ""}
      submitLabel={pending ? "Saving…" : "Save"}
      onSubmit={submit}
      onCancel={onClose}
    >
      {replacing ? null : (
        <>
          <label htmlFor="dsh-yawn-secret-name" style={firstFieldLabelStyle}>
            Name
          </label>
          <Input
            id="dsh-yawn-secret-name"
            data-modal-autofocus
            placeholder="GITHUB_TOKEN"
            autoComplete="off"
            spellCheck={false}
            value={name}
            disabled={pending}
            onChange={(event) => setName(event.currentTarget.value)}
            style={fullWidthInputStyle}
          />
        </>
      )}
      <label
        htmlFor="dsh-yawn-secret-value"
        style={replacing ? firstFieldLabelStyle : fieldLabelStyle}
      >
        Value
      </label>
      <Input
        id="dsh-yawn-secret-value"
        {...(replacing ? { "data-modal-autofocus": true } : {})}
        type="password"
        autoComplete="off"
        value={value}
        disabled={pending}
        onChange={(event) => setValue(event.currentTarget.value)}
        style={fullWidthInputStyle}
      />
      {replacing ? null : (
        <>
          <label htmlFor="dsh-yawn-secret-scope" style={fieldLabelStyle}>
            Scope
          </label>
          <ScopeSelector
            id="dsh-yawn-secret-scope"
            workspaces={settings.workspaces}
            scope={scope}
            disabled={pending}
            onScopeChange={setScope}
            style={selectStyle}
          />
        </>
      )}
      {hints.length > 0 ? <p style={hintStyle}>{hints.join(" ")}</p> : null}
      {error !== undefined ? (
        <ErrorLine message={error} style={dialogErrorStyle} />
      ) : null}
    </FormModal>
  );
}

const cardHeadStyle: CSSProperties = {
  display: "flex",
  alignItems: "baseline",
  justifyContent: "space-between",
  gap: 12,
  padding: "12px 16px",
};

/** The native select drawn like the Input primitive beside it. */
const selectStyle: CSSProperties = {
  height: 32,
  minHeight: 0,
  padding: "0 8px",
  border: "0.5px solid var(--dsw-alias-border-l4)",
  borderRadius: "var(--dsw-radius-md)",
  fontSize: 14,
};
