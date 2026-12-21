"use client";

import { useEffect, useState, useTransition } from "react";
import { ErrorToast, SAFETY_TOAST_MS } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import {
  beginOfflineTenantVerificationRound,
  loadOfflineManifest,
  saveOfflineMedicalAlerts,
} from "@/features/boarding/offline";
import { fill } from "@/i18n/fill";
import type { OfflineMedicalAlertsResponse } from "@/lib/boarding/offline-manifests";
import { ROLL_CALL_PROTOCOL_HEADERS } from "@/lib/boarding/roll-call-protocol";

export type MedicalAlertOfflineSaveCopy = {
  heading: string;
  body: string;
  button: string;
  saving: string;
  /** `{name}`: who saved the words onto this phone's copy. */
  done: string;
  noCopy: string;
  failed: string;
};

/** The route's answer, checked rather than cast. */
function parsed(body: unknown): OfflineMedicalAlertsResponse | null {
  const { texts, savedBy } = (body ?? {}) as Partial<OfflineMedicalAlertsResponse>;
  if (!texts || typeof texts !== "object") return null;
  if (!savedBy || typeof savedBy.personId !== "string" || typeof savedBy.name !== "string") {
    return null;
  }
  const words: Record<string, string> = {};
  for (const [bookingId, text] of Object.entries(texts)) {
    if (typeof text === "string" && text !== "") words[bookingId] = text;
  }
  return { texts: words, savedBy };
}

/**
 * **"Save the medical alerts for offline"** (H-20261023-medical-alert-for-the amendment):
 * the one way a diver's medical alert words reach this phone. Offered only to
 * a reader allowed them on this departure (the owner, a manager, or crew a
 * manager put on it), inside the manifest's "On this phone" group. The tap
 * asks `POST /api/offline-manifests/[tripId]/medical-alerts`, which records
 * the save on each diver's trail, then puts the words on the copy this phone
 * already holds, with who saved them. Background saves never carry words; they
 * keep the ones saved here until sign-out, or until another person signs in.
 */
export function MedicalAlertOfflineSave({
  tripId,
  copy,
}: {
  tripId: string;
  copy: MedicalAlertOfflineSaveCopy;
}) {
  const [savedBy, setSavedBy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ message: string; attempt: number } | null>(null);
  const refuse = (message: string) =>
    setProblem((last) => ({ message, attempt: (last?.attempt ?? 0) + 1 }));
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    loadOfflineManifest(tripId)
      .then((envelope) => {
        if (!cancelled) setSavedBy(envelope?.medicalAlertsSavedBy?.name ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tripId]);

  const save = () =>
    startTransition(async () => {
      try {
        const held = await loadOfflineManifest(tripId).catch(() => null);
        if (!held) {
          refuse(copy.noCopy);
          return;
        }
        const tenantRound = await beginOfflineTenantVerificationRound();
        const response = await fetch(`/api/offline-manifests/${tripId}/medical-alerts`, {
          method: "POST",
          credentials: "same-origin",
          headers: ROLL_CALL_PROTOCOL_HEADERS,
        });
        const answer = response.ok ? parsed(await response.json()) : null;
        if (!answer) {
          refuse(copy.failed);
          return;
        }
        const saved = await saveOfflineMedicalAlerts(
          tripId,
          answer.texts,
          answer.savedBy,
          tenantRound,
        );
        setProblem(null);
        setSavedBy(saved?.medicalAlertsSavedBy?.name ?? null);
      } catch {
        refuse(copy.failed);
      }
    });

  return (
    <div className="rounded-inset bg-surface-sunken/70 p-4">
      <h3 className="font-semibold">{copy.heading}</h3>
      <p className="mt-1 text-sm leading-6 text-muted">{copy.body}</p>
      <button
        type="button"
        onClick={save}
        disabled={pending}
        aria-busy={pending}
        className={buttonClass({
          variant: "secondary",
          size: "boat",
          className: "mt-3 w-full sm:w-auto",
        })}
      >
        {pending ? copy.saving : copy.button}
      </button>
      <p className="mt-2 text-sm font-medium" aria-live="polite">
        {savedBy && !problem ? fill(copy.done, { name: savedBy }) : null}
      </p>
      {problem ? (
        <ErrorToast key={problem.attempt} message={problem.message} durationMs={SAFETY_TOAST_MS} />
      ) : null}
    </div>
  );
}
