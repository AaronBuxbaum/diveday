"use client";

import { useRef, useState, useTransition } from "react";
import { ErrorToast, SAFETY_TOAST_MS } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { loadOfflineManifest } from "@/features/boarding/offline";
import { fill } from "@/i18n/fill";

export type MedicalAlertResult =
  | { ok: true; text: string }
  /** `reason` only on the emergency read: the trip's days are not open yet, or are over. */
  | { ok: false; reason?: "not_yet" | "closed" };

export type MedicalAlertRevealCopy = {
  // copy-type-ok: there when the rule was set
  show: string;
  // copy-type-ok: there when the rule was set
  showing: string;
  // copy-type-ok: there when the rule was set
  showHint: string;
  // copy-type-ok: there when the rule was set
  failed: string;
  /** The diver's words, unreviewed, never a gate. */
  // copy-type-ok: there when the rule was set
  notReviewed: string;
  // copy-type-ok: there when the rule was set
  noSignal?: string;
  // copy-type-ok: there when the rule was set
  fromSavedCopy?: string;
};

/** Offered under `unreadable` to a staffer the crew rule refuses, until the trip's days are over. */
export type MedicalAlertEmergencyCopy = {
  // copy-type-ok: there when the rule was set
  offer: string;
  // copy-type-ok: there when the rule was set
  confirmBody: string;
  // copy-type-ok: there when the rule was set
  confirm: string;
  // copy-type-ok: there when the rule was set
  cancel: string;
  /**
   * No signal right now, offline or after {@link EMERGENCY_READ_TIMEOUT_MS}:
   * try again, or the printed sheet or a crew phone with the alerts saved.
   */
  // copy-type-ok: there when the rule was set
  noSignal: string;
  // copy-type-ok: there when the rule was set
  notYet: string;
  // copy-type-ok: there when the rule was set
  closed: string;
};

/** A server action on a stalled cell link can otherwise hang for a minute at the rail. */
const EMERGENCY_READ_TIMEOUT_MS = 15_000;

type Revealed = { text: string; savedBy?: string };

/**
 * Words revealed in this visit, by `keepAs`, so reopening a sheet needs no second read on the diver's
 * trail. `forgetThisDevice` empties it on sign-out.
 */
const revealedThisVisit = new Map<string | undefined, Revealed>();

export function forgetRevealedMedicalAlerts(): void {
  revealedThisVisit.clear();
}

/** Words from a copy this device saved with them, or null. Never throws: the no-signal path. */
async function savedWords(seat: { tripId: string; bookingId: string }): Promise<Revealed | null> {
  // No IndexedDB, or an unreadable record: nothing saved to show.
  const envelope = await loadOfflineManifest(seat.tripId).catch(() => null);
  if (!envelope) return null;
  const savedBy = envelope.medicalAlertsSavedBy;
  for (const manifest of envelope.snapshot.manifests) {
    for (const diver of manifest.divers) {
      const text = diver.bookingId === seat.bookingId ? diver.medicalAlert?.text : undefined;
      if (text && savedBy) return { text, savedBy: savedBy.name };
    }
  }
  return null;
}

/**
 * A diver's medical alert for the crew, read on purpose (H-20261023-medical-alert-for-the). The words
 * leave the server only through `show`, which checks the reader and records the read first. It never
 * takes the page down: a failure falls back to a copy saved with the words, or says there is no signal.
 */
export function MedicalAlertReveal({
  show,
  unreadable,
  copy,
  keepAs,
  savedCopy,
  emergency,
}: {
  show?: () => Promise<MedicalAlertResult>;
  unreadable: string;
  copy: MedicalAlertRevealCopy;
  keepAs?: string;
  // copy-type-ok: there when the rule was set
  savedCopy?: { tripId: string; bookingId: string };
  /** Bound only for a staffer the crew rule refuses. Its words are never kept: every reopen records again. */
  emergency?: { show: () => Promise<MedicalAlertResult>; copy: MedicalAlertEmergencyCopy };
}) {
  const [revealed, setRevealed] = useState(() => revealedThisVisit.get(keepAs));
  /** Every problem so far, so saying the same one again is a new toast. */
  const [problems, setProblems] = useState<("failed" | "no_signal")[]>([]);
  const problem = problems.at(-1);
  const reportProblem = (reason: "failed" | "no_signal") => setProblems((all) => [...all, reason]);
  const [pending, startTransition] = useTransition();

  if (revealed) {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-base whitespace-pre-wrap [overflow-wrap:anywhere]">{revealed.text}</p>
        {revealed.savedBy && copy.fromSavedCopy ? (
          <p className="text-xs text-muted">
            {fill(copy.fromSavedCopy, { name: revealed.savedBy })}
          </p>
        ) : null}
        <p className="text-xs text-muted">{copy.notReviewed}</p>
      </div>
    );
  }
  if (!show) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-sm text-muted">{unreadable}</p>
        {emergency ? (
          <EmergencyRead
            show={emergency.show}
            copy={emergency.copy}
            showing={copy.showing}
            onRead={(text) => setRevealed({ text })}
          />
        ) : null}
      </div>
    );
  }

  const keep = (words: Revealed) => {
    if (keepAs) revealedThisVisit.set(keepAs, words);
    setRevealed(words);
  };
  const fromThisPhone = async () => {
    if (!savedCopy) {
      reportProblem("failed");
      return;
    }
    const saved = await savedWords(savedCopy);
    if (saved) keep(saved);
    else reportProblem(copy.noSignal ? "no_signal" : "failed");
  };
  const reveal = () =>
    startTransition(async () => {
      if (!navigator.onLine) {
        await fromThisPhone();
        return;
      }
      try {
        const result = await show();
        if (result.ok) keep({ text: result.text });
        else reportProblem("failed");
      } catch {
        await fromThisPhone();
      }
    });

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={reveal}
        disabled={pending}
        aria-busy={pending}
        className={buttonClass({ variant: "secondary", size: "sm", busy: true })}
      >
        {pending ? copy.showing : copy.show}
      </button>
      <p className="text-xs text-muted">{copy.showHint}</p>
      {problem ? (
        <ErrorToast
          occurrenceKey={problems.length}
          message={problem === "no_signal" ? copy.noSignal : copy.failed}
          durationMs={SAFETY_TOAST_MS}
        />
      ) : null}
    </div>
  );
}

/**
 * "Emergency: show the alert", then a confirm step (H-20261023-medical-alert-for-the). The server checks
 * the reader again and records the read. Times out after {@link EMERGENCY_READ_TIMEOUT_MS}; a late answer
 * after cancel or timeout is dropped. Never offline. Nothing is thrown to the page.
 */
function EmergencyRead({
  show,
  copy,
  showing,
  onRead,
}: {
  show: () => Promise<MedicalAlertResult>;
  copy: MedicalAlertEmergencyCopy;
  showing: string;
  onRead: (text: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  /** Each problem raised and each time it was taken down, so a repeat is a new toast. */
  const [problems, setProblems] = useState<("not_yet" | "closed" | "no_signal" | null)[]>([]);
  const reportProblem = (reason: (typeof problems)[number]) =>
    setProblems((all) => [...all, reason]);
  const [pending, setPending] = useState(false);
  // The confirm still waiting. The answer, the timeout and a cancel each end it; whichever comes later
  // finds another here and is dropped.
  const attempt = useRef<symbol | null>(null);
  const settle = (mine: symbol, outcome: () => void) => {
    if (attempt.current !== mine) return;
    attempt.current = null;
    setPending(false);
    outcome();
  };
  const confirm = () => {
    reportProblem(null);
    if (!navigator.onLine) {
      reportProblem("no_signal");
      return;
    }
    const mine = Symbol();
    attempt.current = mine;
    setPending(true);
    // effect-ok: over the limit when the rule was set
    setTimeout(() => settle(mine, () => reportProblem("no_signal")), EMERGENCY_READ_TIMEOUT_MS);
    void show().then(
      (result) =>
        settle(mine, () => {
          if (result.ok) onRead(result.text);
          else reportProblem(result.reason === "not_yet" ? "not_yet" : "closed");
        }),
      // A server-action fetch that never reached the server.
      () => settle(mine, () => reportProblem("no_signal")),
    );
  };
  const cancel = () => {
    attempt.current = null;
    setPending(false);
    setConfirming(false);
    reportProblem(null);
  };
  const problem = problems.at(-1);
  const problemText =
    problem === "no_signal"
      ? copy.noSignal
      : problem === "not_yet"
        ? copy.notYet
        : problem === "closed"
          ? copy.closed
          : null;
  return (
    <div className="flex flex-col items-start gap-2">
      {confirming ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2">
          <p className="text-sm font-medium">{copy.confirmBody}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={confirm}
              disabled={pending}
              aria-busy={pending}
              className={buttonClass({ variant: "primary", size: "sm", busy: true })}
            >
              {pending ? showing : copy.confirm}
            </button>
            {/* Enabled while it waits: on one bar the staffer must be able to back out. */}
            <button
              type="button"
              onClick={cancel}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              {copy.cancel}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {copy.offer}
        </button>
      )}
      {problemText ? (
        <ErrorToast
          occurrenceKey={problems.length}
          message={problemText}
          durationMs={SAFETY_TOAST_MS}
        />
      ) : null}
    </div>
  );
}
