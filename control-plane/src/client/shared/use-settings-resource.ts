import { useCallback, useEffect, useState } from "react";

import { describeError } from "./errors.js";

/**
 * Load a settings view on mount, re-read it on demand, and run writes that
 * return the updated view. Loading failures become the page's error; write
 * failures stay with the caller unless it uses `act`.
 */
export function useSettingsResource<T>(load: () => Promise<T>) {
  const [settings, setSettings] = useState<T>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  /** Re-read the view; a failure shows as the page error. */
  const reload = useCallback(
    () =>
      load().then(
        (next) => {
          setSettings(next);
          setError(undefined);
          return next;
        },
        (reason: unknown) => {
          setError(describeError(reason));
          return undefined;
        },
      ),
    [load],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Run one write; the caller decides where a failure shows. */
  const run = async (action: () => Promise<T>): Promise<T> => {
    setPending(true);
    try {
      const next = await action();
      setSettings(next);
      return next;
    } finally {
      setPending(false);
    }
  };

  /** Run one write and show a failure as the page error. */
  const act = async (action: () => Promise<T>): Promise<boolean> => {
    setError(undefined);
    try {
      await run(action);
      return true;
    } catch (reason) {
      setError(describeError(reason));
      return false;
    }
  };

  return { settings, pending, error, setError, run, act, reload };
}
