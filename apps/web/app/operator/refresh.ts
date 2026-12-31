'use client';

import { useEffect, useRef } from 'react';

/**
 * Re-run a loader on an interval, while the tab is in front.
 *
 * The operator page is a window on a database other people write to: somebody joins the waitlist
 * while it is open, and a page that reads once shows a number that was true when it loaded. A
 * hidden tab is not being looked at, so it does not ask.
 */
export function useRefresh(load: () => void, intervalMs = 10_000): void {
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') latest.current();
    }, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
}
