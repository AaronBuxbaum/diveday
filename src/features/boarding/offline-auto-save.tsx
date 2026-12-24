"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Toast } from "@/components/Toast";
import {
  beginOfflineTenantVerificationRound,
  primeOfflineManifestShell,
  purgeOfflineManifestsExceptShop,
  saveMissingMedicalAlertWords,
  saveOfflineManifest,
  wipeOfflineMedicalAlerts,
} from "@/features/boarding/offline";
import {
  offlineManifestMayHoldMedicalAlertWords,
  offlineManifestPayloads,
  offlineManifestShopSlug,
  offlineManifestViewerPersonId,
} from "@/lib/boarding/offline-manifest-identity";
import type { OfflineManifestPayload } from "@/lib/boarding/offline-manifests";
import { ROLL_CALL_PROTOCOL_HEADERS } from "@/lib/boarding/roll-call-protocol";
import { fieldOf } from "@/lib/platform/unknown-value";
import { nowMs } from "@/lib/time/clock";

// The single-trip cadence (ADR 20260726-shopwide-offline-manifest-priming). Failures stay silent: the next trigger retries.
const AUTO_SAVE_INTERVAL_MS = 5 * 60 * 1000;

const AUTO_SAVE_LOCK = "diveday-offline-auto-save";

/** An installed iPhone app has storage apart from Safari's, so its first launch has no saved boats. */
const INSTALLED_PRIMED_KEY = "diveday-installed-app-saved";

function runsInstalled(): boolean {
  if (typeof window.matchMedia !== "function") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    fieldOf(navigator, "standalone") === true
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

async function aloneAcrossTabs(fn: () => Promise<void>) {
  if (!navigator.locks) return fn();
  await navigator.locks.request(AUTO_SAVE_LOCK, { ifAvailable: true }, (lock) =>
    lock ? fn() : undefined,
  );
}

/**
 * The least gap after a finished save before a visibility or reconnect trigger starts another.
 * The mount run and the interval ignore it.
 */
export const MIN_TRIGGERED_GAP_MS = 90 * 1000;

/**
 * Saves a device copy of every trip in the shop's rolling window, whichever staff page is open.
 * Overlap with the per-trip save is fine: `saveOfflineManifest` is idempotent.
 */
// copy-type-ok: there when the rule was set
export function OfflineManifestAutoSave({ copy }: { copy?: { savingToApp: string } }) {
  const [savingToApp, setSavingToApp] = useState(false);
  const inFlight = useRef<Promise<void> | null>(null);
  // Wall clock on purpose: a monotonic clock stops while a phone sleeps. Set only by a run whose saves finished.
  const lastSuccessAt = useRef<number | null>(null);

  const run = useCallback((): Promise<void> => {
    if (!navigator.onLine) return Promise.resolve();
    if (inFlight.current) return inFlight.current;
    const task = aloneAcrossTabs(async () => {
      // Independent of the fetch below: a device must never lack its offline shell. Deduped, so no await.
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
        const mayHoldWords = (payload: OfflineManifestPayload) =>
          offlineManifestMayHoldMedicalAlertWords(body, payload.manifests[0]?.trip.id);
        const copies = await Promise.all(
          offlineManifestPayloads(body).map(async (payload) => {
            const saved = saveOfflineManifest(payload, {
              // Words this viewer may no longer hold go.
              keepMedicalAlertWords: mayHoldWords(payload),
              tenantRound,
            });
            const savedCopy = await saved.catch(() => null);
            return savedCopy && mayHoldWords(payload) ? savedCopy : null;
          }),
        );
        for (const savedCopy of copies)
          if (savedCopy) await saveMissingMedicalAlertWords(savedCopy, tenantRound);
        lastSuccessAt.current = nowMs();
        markInstalledSaved();
      } catch {
        // Best-effort.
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

  // effect-ok: over the limit when the rule was set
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
    // effect-ok: over the limit when the rule was set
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
