"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Toast } from "@/components/Toast";
import {
  beginOfflineTenantVerificationRound,
  primeOfflineManifestShell,
  purgeOfflineManifestsExceptShop,
  saveOfflineManifest,
  wipeOfflineMedicalAlerts,
} from "@/lib/boarding/offline-manifest-store";
import {
  offlineManifestMayHoldMedicalAlertWords,
  offlineManifestPayloads,
  offlineManifestShopSlug,
  offlineManifestViewerPersonId,
} from "@/lib/boarding/offline-manifests";
import { ROLL_CALL_PROTOCOL_HEADERS } from "@/lib/boarding/roll-call-protocol";
import { nowMs } from "@/lib/time/clock";

// Matches the single-trip cadence in OfflineManifestManager (ADR
// 20260726-shopwide-offline-manifest-priming). Failures stay silent: the next
// trigger (interval, focus, reconnect) retries, and the "On this phone" chip
// reads the saved copy itself.
const AUTO_SAVE_INTERVAL_MS = 5 * 60 * 1000;

/** One tab saves at a time; another tab's run already covers this device. */
const AUTO_SAVE_LOCK = "diveday-offline-auto-save";

/**
 * An installed iPhone app has its own storage, apart from Safari's, so its
 * first launch starts with no saved boats. Set once that launch has saved.
 */
const INSTALLED_PRIMED_KEY = "diveday-installed-app-saved";

function runsInstalled(): boolean {
  if (typeof window.matchMedia !== "function") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function installedNeedsFirstSave(): boolean {
  try {
    return runsInstalled() && window.localStorage.getItem(INSTALLED_PRIMED_KEY) === null;
  } catch {
    return false;
  }
}

function markInstalledSaved() {
  try {
    if (runsInstalled()) window.localStorage.setItem(INSTALLED_PRIMED_KEY, "1");
  } catch {
    // Storage refused: the notice shows again next launch, which is harmless.
  }
}

/** Runs `fn` unless another tab is already saving for this device. */
async function aloneAcrossTabs(fn: () => Promise<void>) {
  if (!navigator.locks) return fn();
  await navigator.locks.request(AUTO_SAVE_LOCK, { ifAvailable: true }, (lock) =>
    lock ? fn() : undefined,
  );
}

/**
 * The shortest gap between a finished save and the next one that a tab becoming visible or the
 * network returning may start (#4392). A staffer who unlocks a phone many times an hour used to
 * start a full build of every departure in the window each time. The mount run and the interval
 * ignore it, and the freshness label on the copy still shows its true age.
 */
export const MIN_TRIGGERED_GAP_MS = 90 * 1000;

/**
 * Primes the offline shell and saves a device copy of every trip in the
 * shop's rolling 48-hour window (windowed server-side by
 * GET /api/offline-manifests/upcoming), whichever staff page is open. Mounted
 * once in the shop layout. Overlap with OfflineManifestManager's per-trip
 * save on the same trip is accepted: saveOfflineManifest is idempotent.
 */
export function OfflineManifestAutoSave({ copy }: { copy?: { savingToApp: string } }) {
  const [savingToApp, setSavingToApp] = useState(false);
  const inFlight = useRef<Promise<void> | null>(null);
  // Wall clock on purpose: a monotonic clock stops while a phone sleeps, and a copy that is
  // forty minutes old after an unlock must refetch. A clock set backwards counts as expired.
  // Set only by a run whose saves finished; a failed run leaves the next trigger free to try.
  const lastSuccessAt = useRef<number | null>(null);

  const run = useCallback((): Promise<void> => {
    if (!navigator.onLine) return Promise.resolve();
    if (inFlight.current) return inFlight.current;
    const task = aloneAcrossTabs(async () => {
      // Independent of the fetch/purge/save sequence below: the shell is
      // static and shop-agnostic, and must prime even if the upcoming fetch
      // fails, so a device never lacks its root-path offline fallback.
      // primeOfflineManifestShell() dedupes overlapping callers, so no await.
      void primeOfflineManifestShell().catch(() => {});
      try {
        const tenantRound = await beginOfflineTenantVerificationRound();
        const response = await fetch("/api/offline-manifests/upcoming", {
          credentials: "same-origin",
          headers: ROLL_CALL_PROTOCOL_HEADERS,
        });
        if (!response.ok) return;
        // Parsed, never cast: an unchecked body could yield an undefined slug
        // that matches no saved record, so the device-wide purge would delete every one.
        const body: unknown = await response.json();
        // Server-verified viewer's shop, never client-supplied, so a device
        // that switched shops drops the previous shop's rosters on this run.
        // Taken from this response, not /identity, to avoid a second request.
        const shopSlug = offlineManifestShopSlug(body);
        // No tenant, no round: saving without a purge is a cross-tenant leak.
        if (!shopSlug) return;
        // Not caught on purpose: a failed purge fails the round so the next
        // trigger retries it first, rather than saving across tenants.
        await purgeOfflineManifestsExceptShop(shopSlug, tenantRound);
        // Medical alert words saved by another person on this device are
        // wiped before saving. An unnamed viewer wipes all of them (fail closed).
        await wipeOfflineMedicalAlerts(
          offlineManifestViewerPersonId(body) ?? undefined,
          tenantRound,
        );
        await Promise.all(
          offlineManifestPayloads(body).map((payload) =>
            saveOfflineManifest(payload, {
              // Words this viewer may no longer hold go (security review 2, L3).
              keepMedicalAlertWords: offlineManifestMayHoldMedicalAlertWords(
                body,
                payload.manifests[0]?.trip.id,
              ),
              tenantRound,
            }).catch(() => {}),
          ),
        );
        lastSuccessAt.current = nowMs();
        markInstalledSaved();
      } catch {
        // Best-effort; see the module comment.
      }
    })
      .catch(() => {})
      .finally(() => {
        inFlight.current = null;
        setSavingToApp(false);
      });
    inFlight.current = task;
    return task;
  }, []);

  useEffect(() => {
    if (navigator.onLine && installedNeedsFirstSave()) setSavingToApp(true);
    void run();
    const recentlySaved = () => {
      if (lastSuccessAt.current === null) return false;
      const elapsed = nowMs() - lastSuccessAt.current;
      return elapsed >= 0 && elapsed < MIN_TRIGGERED_GAP_MS;
    };
    const onOnline = () => {
      if (navigator.onLine && !recentlySaved()) void run();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && navigator.onLine && !recentlySaved())
        void run();
    };
    // A hidden tab waits: becoming visible again starts a run of its own.
    const interval = setInterval(() => {
      if (navigator.onLine && document.visibilityState !== "hidden") void run();
    }, AUTO_SAVE_INTERVAL_MS);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
    };
  }, [run]);

  return savingToApp && copy ? <Toast message={copy.savingToApp} durationMs={60_000} /> : null;
}
