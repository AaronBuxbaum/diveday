"use client";

import { useEffect, useState } from "react";
import { OFFLINE_NOTICE_CLASS } from "@/components/offline-notice";
import { buttonClass } from "@/components/ui/button";
import { getActiveOfflineShellVersion } from "@/lib/boarding/offline-manifest-store";
import { OFFLINE_MANIFEST_SHELL_VERSION } from "@/lib/boarding/offline-manifests";

export type OfflineShellVersionBannerCopy = {
  staleBanner: string;
  updateBanner: string;
  refreshButton: string;
};

/**
 * A deploy that lands while a device is offline leaves its service worker —
 * and the shell it serves from cache — on whatever version it last
 * installed, with no signal anything changed (`manifest-sw.js` calls
 * `skipWaiting()` silently). This covers the two distinct moments that
 * matters for: the *currently active* worker already predates this page's
 * own build (a stale saved copy — compared against
 * `OFFLINE_MANIFEST_SHELL_VERSION`), and a *new* worker taking over
 * mid-session (an update just landed; refreshing picks it up). Task 124 /
 * persona 15 (Leo).
 */
export function OfflineShellVersionBanner({ copy }: { copy: OfflineShellVersionBannerCopy }) {
  const [stale, setStale] = useState(false);
  const [updateReady, setUpdateReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getActiveOfflineShellVersion().then((version) => {
      if (!cancelled && version && version !== OFFLINE_MANIFEST_SHELL_VERSION) setStale(true);
    });
    if (!("serviceWorker" in navigator)) return;
    // `controllerchange` also fires when the first worker takes control of a
    // page that had none, which is an install, not an update (issue #1971).
    // Only a change from one controller to another means a newer version.
    let hadController = navigator.serviceWorker.controller !== null;
    const onControllerChange = () => {
      if (hadController) setUpdateReady(true);
      hadController = navigator.serviceWorker.controller !== null;
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);

  // A freshly activated worker takes priority over the stale-on-load check —
  // it means an update is already sitting there ready, which a reload
  // resolves outright, so there's nothing left to warn about separately.
  if (updateReady) {
    return (
      <p
        className={`mb-4 flex flex-wrap items-center gap-3 ${OFFLINE_NOTICE_CLASS} border-accent/40 bg-accent/10 font-semibold`}
      >
        {copy.updateBanner}
        <button
          type="button"
          onClick={() => window.location.reload()}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {copy.refreshButton}
        </button>
      </p>
    );
  }

  if (stale) {
    return (
      <p className={`mb-4 ${OFFLINE_NOTICE_CLASS} border-warning/40 bg-warning/10 font-semibold`}>
        {copy.staleBanner}
      </p>
    );
  }

  return null;
}
