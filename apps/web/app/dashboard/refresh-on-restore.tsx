"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * A page restored from the back/forward cache is a snapshot, not a fresh read: a device revoked
 * or disconnected while the person was elsewhere would still show its old state. `no-store` on
 * the server read does not cover this, because bfcache restoration makes no request at all.
 * On a persisted pageshow, ask the router for fresh server data instead of trusting the snapshot.
 */
export function RefreshOnRestore() {
  const router = useRouter();
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) router.refresh();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [router]);
  return null;
}
