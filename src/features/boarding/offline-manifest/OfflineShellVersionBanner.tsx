"use client";

import { useEffect, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { OFFLINE_NOTICE_CLASS } from "@/features/boarding/manifest-deck";
import { getActiveOfflineShellVersion } from "@/features/boarding/offline";
import { OFFLINE_MANIFEST_SHELL_VERSION } from "@/lib/boarding/offline-manifests";

export type OfflineShellVersionBannerCopy = {
  // copy-type-ok: there when the rule was set
  staleBanner: string;
  // copy-type-ok: there when the rule was set
  updateBanner: string;
  // copy-type-ok: there when the rule was set
  refreshButton: string;
};

/**
 * A deploy that lands while offline leaves the worker's cached shell behind (`skipWaiting()` is silent).
 * Covers an active worker older than this build and a new worker taking over mid-session.
 */
export function OfflineShellVersionBanner({ copy }: { copy: OfflineShellVersionBannerCopy }) {
  const [stale, setStale] = useState(false);
  const [updateReady, setUpdateReady] = useState(false);

  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    let cancelled = false;
    void getActiveOfflineShellVersion().then((version) => {
      if (!cancelled && version && version !== OFFLINE_MANIFEST_SHELL_VERSION) setStale(true);
    });
    if (!("serviceWorker" in navigator)) return;
    // The first worker taking control is an install, not an update.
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

  // A ready update outranks the stale-on-load warning: a reload resolves both.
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
