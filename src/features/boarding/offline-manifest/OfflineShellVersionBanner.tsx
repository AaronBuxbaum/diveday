"use client";

import { useState, useSyncExternalStore } from "react";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { OFFLINE_NOTICE_CLASS } from "@/features/boarding/manifest-deck";
import { getActiveOfflineShellVersion } from "@/features/boarding/offline";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { OFFLINE_MANIFEST_SHELL_VERSION } from "@/lib/boarding/offline-manifests";

type ShellStanding = "current" | "stale" | "updateReady";

function serviceWorkerContainer(): ServiceWorkerContainer | undefined {
  return navigator.serviceWorker;
}

function watchOfflineShell() {
  let standing: ShellStanding = "current";
  return {
    read: () => standing,
    subscribe(onChange: () => void) {
      void getActiveOfflineShellVersion().then((version) => {
        // A ready update outranks the stale-on-load warning: a reload resolves both.
        if (standing === "updateReady") return;
        if (!version || version === OFFLINE_MANIFEST_SHELL_VERSION) return;
        standing = "stale";
        onChange();
      });
      const serviceWorker = serviceWorkerContainer();
      const controlled = () => Boolean(serviceWorker?.controller);
      // The first worker taking control is an install, not an update.
      let hadController = controlled();
      const onControllerChange = () => {
        if (hadController) {
          standing = "updateReady";
          onChange();
        }
        hadController = controlled();
      };
      serviceWorker?.addEventListener("controllerchange", onControllerChange);
      return () => {
        serviceWorker?.removeEventListener("controllerchange", onControllerChange);
      };
    },
  };
}

/**
 * A deploy that lands while offline leaves the worker's cached shell behind (`skipWaiting()` is silent).
 * Covers an active worker older than this build and a new worker taking over mid-session.
 */
export function OfflineShellVersionBanner({ t }: { t: OfflineManifestTranslator }) {
  const [shell] = useState(watchOfflineShell);
  const standing = useSyncExternalStore(shell.subscribe, shell.read, shell.read);

  if (standing === "updateReady") {
    return (
      <p
        className={`mb-4 flex flex-wrap items-center gap-3 ${OFFLINE_NOTICE_CLASS} border-accent/40 bg-accent/10 font-semibold`}
      >
        {t("shared.offlineManifest.shellVersion.updateBanner")}
        <TapButton
          onClick={() => window.location.reload()}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("shared.offlineManifest.shellVersion.refreshButton")}
        </TapButton>
      </p>
    );
  }

  if (standing === "stale") {
    return (
      <p className={`mb-4 ${OFFLINE_NOTICE_CLASS} border-warning/40 bg-warning/10 font-semibold`}>
        {t("shared.offlineManifest.shellVersion.staleBanner")}
      </p>
    );
  }

  return null;
}
