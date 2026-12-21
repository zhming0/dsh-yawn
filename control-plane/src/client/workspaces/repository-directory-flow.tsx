import { useEffect, useRef, useState, type FormEvent } from "react";

import { Input } from "@deepseek-ai/dsh-client-ui-primitives";
import type { DirectoryFlowOwnerProps } from "@deepseek-ai/dsh-client-ui-workspace/client";

import { describeError } from "../shared/errors.js";
import {
  dialogErrorStyle,
  firstFieldLabelStyle,
  hintStyle,
} from "../shared/settings-page-style.js";
import { ErrorLine, FormModal } from "../shared/settings-ui.js";

export interface RepositoryDirectoryFlowProps extends DirectoryFlowOwnerProps {
  createWorkspaceAnchor: (repositoryUrl: string) => Promise<string>;
}

/** Repository URL dialog occupying dsh's two Workspace directory-flow slots. */
export function RepositoryDirectoryFlow({
  open,
  busy,
  onPicked,
  onCancel,
  createWorkspaceAnchor,
}: RepositoryDirectoryFlowProps) {
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setRepositoryUrl("");
      setPending(false);
      setError(undefined);
    }
    wasOpen.current = open;
  }, [open]);

  const disabled = pending || busy;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled) {
      return;
    }
    setPending(true);
    setError(undefined);
    try {
      onPicked(await createWorkspaceAnchor(repositoryUrl));
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setPending(false);
    }
  };

  return (
    <FormModal
      open={open}
      title="Add repository"
      description="Create an isolated workspace from a Git repository."
      formId="dsh-yawn-repository-form"
      busy={disabled}
      submitDisabled={disabled || repositoryUrl.trim().length === 0}
      submitLabel={disabled ? "Adding…" : "Add repository"}
      onSubmit={submit}
      onCancel={onCancel}
    >
      <label htmlFor="dsh-yawn-repository-url" style={firstFieldLabelStyle}>
        Repository URL
      </label>
      <Input
        id="dsh-yawn-repository-url"
        type="text"
        inputMode="url"
        autoComplete="url"
        data-modal-autofocus
        placeholder="https://github.com/owner/repository"
        value={repositoryUrl}
        disabled={disabled}
        onChange={(event) => setRepositoryUrl(event.currentTarget.value)}
        aria-describedby={
          error === undefined
            ? "dsh-yawn-repository-hint"
            : "dsh-yawn-repository-error"
        }
      />
      {error === undefined ? (
        <p id="dsh-yawn-repository-hint" style={hintStyle}>
          Workspaces clone over HTTPS. An SSH URL is converted; private
          repositories need a token for the host.
        </p>
      ) : (
        <ErrorLine
          id="dsh-yawn-repository-error"
          message={error}
          style={dialogErrorStyle}
        />
      )}
    </FormModal>
  );
}
