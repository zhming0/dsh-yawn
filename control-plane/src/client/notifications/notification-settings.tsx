import { useState } from "react";

import { Button, Switch } from "@deepseek-ai/dsh-client-ui-primitives";

import { describeError } from "../shared/errors.js";
import {
  messageStyle,
  noteStyle,
  pageErrorStyle,
} from "../shared/settings-page-style.js";
import { ErrorLine, SettingsSection } from "../shared/settings-ui.js";
import {
  notificationBlockedReason,
  notificationPermission,
  notificationsEnabled,
  requestNotificationPermission,
  setNotificationsEnabled,
  showTestNotification,
  type NotificationPermissionState,
} from "./notifications.js";

/** Settings page for browser notifications when a turn finishes. */
export function NotificationsSettings() {
  const [enabled, setEnabled] = useState(notificationsEnabled);
  const [permission, setPermission] = useState<NotificationPermissionState>(
    notificationPermission,
  );
  const [error, setError] = useState<string>();
  const blocked = notificationBlockedReason();
  const active = enabled && permission === "granted";
  const blockedMessage =
    blocked === "insecure"
      ? "This page cannot show notifications. Browsers allow them only on https:// pages, or on localhost."
      : blocked === "unsupported"
        ? "This browser does not offer notifications to web pages, so there is nothing to turn on here. On an iPhone or iPad, use Safari 16.4 or later, and add this page to the Home Screen."
        : undefined;

  const toggle = async (next: boolean) => {
    setError(undefined);
    if (!next) {
      setNotificationsEnabled(false);
      setEnabled(false);
      return;
    }
    try {
      // Called inside the click, before any await: browsers only ask for
      // notification permission from a user gesture.
      const result = await requestNotificationPermission();
      setPermission(result);
      setNotificationsEnabled(result === "granted");
      setEnabled(result === "granted");
    } catch (reason) {
      setEnabled(false);
      setError(describeError(reason));
    }
  };

  return (
    <SettingsSection
      title="Notifications"
      intro="Shows a browser notification when a turn finishes while you are looking at another tab or window. The choice is stored in this browser, not on the control plane."
    >
      {blockedMessage !== undefined ? (
        <p style={messageStyle}>{blockedMessage}</p>
      ) : (
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Switch
            checked={active}
            label="Notify me when a turn finishes"
            onChange={(next) => void toggle(next)}
          />
          <span>Notify me when a turn finishes</span>
        </div>
      )}

      {permission === "denied" ? (
        <p role="alert" style={messageStyle}>
          This browser has blocked notifications for this site. Allow them in
          the browser's site settings, then reload this page.
        </p>
      ) : null}

      {active ? (
        <div>
          <Button variant="outline" onClick={showTestNotification}>
            Send test notification
          </Button>
        </div>
      ) : null}

      {error !== undefined ? (
        <ErrorLine message={error} style={pageErrorStyle} />
      ) : null}

      <p
        style={{
          ...noteStyle,
          color: "var(--dsw-alias-label-tertiary)",
        }}
      >
        Notifications need this page to stay open in a tab; a fully closed
        browser receives nothing. A background tab may delay one until the
        browser wakes it.
      </p>
    </SettingsSection>
  );
}
