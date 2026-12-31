import type {
  ButtonHTMLAttributes,
  CSSProperties,
  FormEvent,
  ReactNode,
} from "react";

import {
  Button,
  Modal,
  type ButtonVariant,
} from "@deepseek-ai/dsh-client-ui-primitives";

import {
  dialogFormStyle,
  errorStyle,
  introStyle,
  loadingStyle,
  messageStyle,
  sectionStyle,
  titleStyle,
} from "./settings-page-style.js";

interface SectionProps {
  title: string;
  intro: string;
  children: ReactNode;
}

/** A settings page: heading, one-line summary, then the page body. */
export function SettingsSection({ title, intro, children }: SectionProps) {
  return (
    <section style={sectionStyle}>
      <h2 style={titleStyle}>{title}</h2>
      <p style={introStyle}>{intro}</p>
      {children}
    </section>
  );
}

interface LineProps {
  style?: CSSProperties;
}

export function LoadingLine({ style = loadingStyle }: LineProps) {
  return <p style={style}>Loading…</p>;
}

/** A small button with the page's default ghost styling. */
type SmallButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "aria-label" | "children"
> & {
  variant?: ButtonVariant;
  ariaLabel?: string;
  label: string;
};

export function SmallButton({
  label,
  variant = "ghost",
  ariaLabel,
  ...props
}: SmallButtonProps) {
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      aria-label={ariaLabel}
      {...props}
    >
      {label}
    </Button>
  );
}

interface ErrorLineProps extends LineProps {
  message: string;
  id?: string;
}

export function ErrorLine({ message, style = errorStyle, id }: ErrorLineProps) {
  return (
    <p id={id} role="alert" style={style}>
      {message}
    </p>
  );
}

interface ConfirmActionsProps {
  prompt: string;
  promptStyle: CSSProperties;
  confirmLabel?: string;
  confirmAriaLabel: string;
  disabled: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/** The Cancel/primary-confirm pair for an inline confirmation prompt. */
export function ConfirmActions({
  prompt,
  promptStyle,
  confirmLabel = "Delete",
  confirmAriaLabel,
  disabled,
  onCancel,
  onConfirm,
}: ConfirmActionsProps) {
  return (
    <>
      <span style={promptStyle}>{prompt}</span>
      <SmallButton label="Cancel" disabled={disabled} onClick={onCancel} />
      <SmallButton
        label={confirmLabel}
        variant="primary"
        disabled={disabled}
        onClick={onConfirm}
        ariaLabel={confirmAriaLabel}
      />
    </>
  );
}

interface FormModalProps {
  open?: boolean;
  title: string;
  description?: string | undefined;
  formId: string;
  busy: boolean;
  submitDisabled: boolean;
  submitLabel: string;
  footerStart?: ReactNode;
  footerNote?: ReactNode;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  children: ReactNode;
}

/** A settings form dialog: guarded close, form body, and action footer. */
export function FormModal({
  open = true,
  title,
  description,
  formId,
  busy,
  submitDisabled,
  submitLabel,
  footerStart,
  footerNote,
  onSubmit,
  onCancel,
  children,
}: FormModalProps) {
  const actions = (
    <>
      {footerStart}
      <Button type="button" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      <Button
        type="submit"
        form={formId}
        variant="primary"
        disabled={submitDisabled}
      >
        {submitLabel}
      </Button>
    </>
  );

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) {
          onCancel();
        }
      }}
      title={title}
      {...(description === undefined ? {} : { description })}
      closeLabel="Close"
      footer={
        footerNote === undefined ? (
          actions
        ) : (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              width: "100%",
            }}
          >
            <span style={{ ...messageStyle, fontSize: 12 }}>{footerNote}</span>
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: 8,
              }}
            >
              {actions}
            </div>
          </div>
        )
      }
    >
      <form id={formId} onSubmit={onSubmit} style={dialogFormStyle}>
        {children}
      </form>
    </Modal>
  );
}
