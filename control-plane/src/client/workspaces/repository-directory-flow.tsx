import { useEffect, useRef, useState, type FormEvent } from "react";

import { Button, Input, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import type { DirectoryFlowOwnerProps } from "@deepseek-ai/dsh-client-ui-workspace/client";

import { describeError } from "../shared/errors.js";
import {
  dialogFormStyle,
  errorStyle,
  firstFieldLabelStyle,
  hintStyle,
} from "../shared/settings-page-style.js";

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
    <Modal
      open={open}
      onClose={() => {
        if (!disabled) {
          onCancel();
        }
      }}
      title="Add repository"
      description="Create an isolated workspace from a Git repository."
      closeLabel="Close"
      footer={
        <>
          <Button type="button" onClick={onCancel} disabled={disabled}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="dsh-yawn-repository-form"
            variant="primary"
            disabled={disabled || repositoryUrl.trim().length === 0}
          >
            {disabled ? "Adding…" : "Add repository"}
          </Button>
        </>
      }
    >
      <form
        id="dsh-yawn-repository-form"
        onSubmit={submit}
        style={dialogFormStyle}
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
          <p
            id="dsh-yawn-repository-error"
            role="alert"
            style={{ ...errorStyle, margin: "8px 0 0" }}
          >
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
