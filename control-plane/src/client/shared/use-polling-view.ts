import { useEffect, useState } from "react";

import { describeError } from "./errors.js";

/**
 * Read a session view on mount and poll it: quickly while a turn runs, slowly
 * otherwise. `trackFetchedAt` records the time of each successful read.
 */
export function usePollingView<T>(
  sessionId: string,
  running: boolean,
  load: (sessionId: string) => Promise<T>,
  trackFetchedAt = false,
) {
  const [view, setView] = useState<T>();
  const [error, setError] = useState<string>();
  const [fetchedAt, setFetchedAt] = useState<number>();

  useEffect(() => {
    let cancelled = false;
    const fetch = () => {
      load(sessionId).then(
        (next) => {
          if (!cancelled) {
            setView(next);
            setError(undefined);
            if (trackFetchedAt) {
              setFetchedAt(Date.now());
            }
          }
        },
        (reason: unknown) => {
          if (!cancelled) {
            setError(describeError(reason));
          }
        },
      );
    };
    fetch();
    const timer = setInterval(fetch, running ? 5_000 : 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sessionId, running, load, trackFetchedAt]);

  return { view, setView, error, setError, fetchedAt };
}
