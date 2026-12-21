import { useState, type FormEvent } from "react";

import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import type { SettingsSectionOwnerProps } from "@deepseek-ai/dsh-client-ui-settings/client";

import type { InstructionSettingsView } from "../../instructions/instructions-remote.js";
import { describeError } from "../shared/errors.js";
import {
  noteStyle,
  pageErrorStyle,
  pageSuccessStyle,
} from "../shared/settings-page-style.js";
import {
  ErrorLine,
  LoadingLine,
  SettingsSection,
} from "../shared/settings-ui.js";
import { useSettingsResource } from "../shared/use-settings-resource.js";
import { GLOBAL_SCOPE, ScopeSelector } from "../shared/scope-selector.js";

interface InstructionActions {
  getInstructions: () => Promise<InstructionSettingsView>;
  setGlobalInstructions: (content: string) => Promise<InstructionSettingsView>;
  setWorkspaceInstructions: (
    repositoryUrl: string,
    content: string,
  ) => Promise<InstructionSettingsView>;
}

/** Settings page for UI-managed global and per-repository AGENTS.md layers. */
export function InstructionsSettings({
  getInstructions,
  setGlobalInstructions,
  setWorkspaceInstructions,
}: SettingsSectionOwnerProps & InstructionActions) {
  const { settings, pending, error, setError, run } =
    useSettingsResource(getInstructions);
  const [scope, setScope] = useState(GLOBAL_SCOPE);
  /** One draft per scope, so switching away keeps unsaved text. */
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<string>();

  const saved = contentFor(settings, scope);
  const draft = drafts[scope] ?? saved;
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending || settings === undefined) {
      return;
    }
    setStatus(undefined);
    setError(undefined);
    try {
      const updated = await run(() =>
        scope === GLOBAL_SCOPE
          ? setGlobalInstructions(draft)
          : setWorkspaceInstructions(scope, draft),
      );
      setDrafts((current) => ({
        ...current,
        [scope]: contentFor(updated, scope),
      }));
      setStatus("Saved");
    } catch (reason) {
      setError(describeError(reason));
    }
  };

  return (
    <SettingsSection
      title="Instructions"
      intro="Add instructions without changing a repository. Global instructions apply everywhere; workspace instructions add guidance for one repository."
    >
      {settings === undefined && error === undefined ? <LoadingLine /> : null}

      {settings !== undefined ? (
        <form onSubmit={save}>
          <label
            htmlFor="dsh-yawn-instruction-scope"
            style={{ display: "block", marginBottom: 8, fontWeight: 500 }}
          >
            Scope
          </label>
          <ScopeSelector
            id="dsh-yawn-instruction-scope"
            workspaces={settings.workspaces}
            scope={scope}
            disabled={pending}
            onScopeChange={(nextScope) => {
              setScope(nextScope);
              setStatus(undefined);
              setError(undefined);
            }}
          />

          <label
            htmlFor="dsh-yawn-instructions"
            style={{ display: "block", margin: "20px 0 8px", fontWeight: 500 }}
          >
            Markdown instructions
          </label>
          <textarea
            id="dsh-yawn-instructions"
            value={draft}
            disabled={pending}
            spellCheck={false}
            placeholder={
              scope === GLOBAL_SCOPE
                ? "Instructions for every workspace…"
                : "Instructions for this repository…"
            }
            onChange={(event) => {
              const value = event.currentTarget.value;
              setDrafts((current) => ({ ...current, [scope]: value }));
              setStatus(undefined);
            }}
            style={{
              display: "block",
              width: "100%",
              minHeight: 280,
              resize: "vertical",
              boxSizing: "border-box",
              padding: 12,
              border: "1px solid var(--dsw-alias-border-l2)",
              borderRadius: 8,
              background: "var(--dsw-alias-bg-layer-1)",
              color: "var(--dsw-alias-label-primary)",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: 13,
              lineHeight: 1.5,
            }}
          />

          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              marginTop: 12,
            }}
          >
            <span
              style={{
                color: "var(--dsw-alias-label-tertiary)",
                fontSize: 13,
              }}
            >
              {new TextEncoder().encode(draft).length.toLocaleString()} bytes
            </span>
            <Button
              type="submit"
              variant="primary"
              disabled={pending || draft === saved}
            >
              {pending ? "Saving…" : "Save"}
            </Button>
          </div>

          {status !== undefined ? (
            <p
              role="status"
              style={{
                ...pageSuccessStyle,
                margin: "12px 0 0",
              }}
            >
              {status}
            </p>
          ) : null}
        </form>
      ) : null}

      {error !== undefined ? (
        <ErrorLine message={error} style={pageErrorStyle} />
      ) : null}

      <p style={noteStyle}>
        Changes apply to the next model request, usually after your next
        message. Checked-in and nested AGENTS.md files remain active. Empty the
        editor and save to clear this scope. Global plus workspace instructions
        may total up to 65,536 UTF-8 bytes.
      </p>
    </SettingsSection>
  );
}

function contentFor(
  settings: InstructionSettingsView | undefined,
  scope: string,
): string {
  if (settings === undefined) {
    return "";
  }
  return scope === GLOBAL_SCOPE
    ? settings.global
    : (settings.workspaces.find(
        (workspace) => workspace.repositoryUrl === scope,
      )?.content ?? "");
}
