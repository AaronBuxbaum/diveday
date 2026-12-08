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
  show: string;
  showing: string;
  /** Says the tap is recorded before anyone makes it. */
  showHint: string;
  /** The server answered and refused. */
  failed: string;
  /** Under the words, wherever staff read them: the diver's, unreviewed, never a gate. */
  notReviewed: string;
  /** No signal and no copy saved with the words (`savedCopy` callers only). */
  noSignal?: string;
  /** `{name}`: who saved the copy the words came from (`savedCopy` callers only). */
  fromSavedCopy?: string;
};

/**
 * The emergency read's words: offered under `unreadable` to a
 * staffer the crew rule refuses, until the days of the trip are over.
 */
export type MedicalAlertEmergencyCopy = {
  /** "Emergency: show the alert". */
  offer: string;
  /** The confirm step: for emergencies only, it goes on the record, and the owner will see it. */
  confirmBody: string;
  confirm: string;
  cancel: string;
  /**
   * No signal right now, offline or after {@link EMERGENCY_READ_TIMEOUT_MS}:
   * try again, or the printed sheet or a crew phone with the alerts saved.
   */
  noSignal: string;
  /** The server refused because the trip's days have not begun: it opens on the day. */
  notYet: string;
  /** Any other refusal: it can't be opened now; ask the owner or a manager. Never "Try again". */
  closed: string;
};

/**
 * How long "Show it now" waits for the server before it says there is no
 * signal right now and offers the retry (domain review 2, S2): a server
 * action on a stalled cell link can otherwise hang for a minute at the rail.
 */
const EMERGENCY_READ_TIMEOUT_MS = 15_000;

type Revealed = { text: string; savedBy?: string };

/**
 * The words revealed in this visit, by `keepAs`, so closing and reopening a
 * sheet shows them again without a second call or a second read on the
 * diver's trail. Module state, so a full reload starts empty, and
 * `forgetThisDevice` empties it on sign-out for the next person.
 */
const revealedThisVisit = new Map<string, Revealed>();

/** Forgets every alert revealed in this visit (sign-out, `forgetThisDevice`). */
export function forgetRevealedMedicalAlerts(): void {
  revealedThisVisit.clear();
}

/**
 * The words for one seat from a copy this device saved **with** them (an
 * explicit save, `saveOfflineMedicalAlerts`), or null. Never throws: this is
 * the no-signal path.
 */
async function savedWords(seat: { tripId: string; bookingId: string }): Promise<Revealed | null> {
  try {
    const envelope = await loadOfflineManifest(seat.tripId);
    const savedBy = envelope?.medicalAlertsSavedBy;
    // mutation-ok: past it, a missing copy or saver throws below and reads as nothing saved
    if (!envelope || !savedBy) return null;
    for (const manifest of envelope.snapshot.manifests) {
      for (const diver of manifest.divers) {
        const text = diver.bookingId === seat.bookingId ? diver.medicalAlert?.text : undefined;
        if (text) return { text, savedBy: savedBy.name };
      }
    }
  } catch {
    // No IndexedDB, or an unreadable record: nothing saved to show.
  }
  return null;
}

/**
 * **A diver's medical alert for the crew, read on purpose** (glossary *Medical alert for the crew*,
 * H-20261023-medical-alert-for-the). At rest it shows nothing
 * of what the alert says, and the page that renders it carries none of the
 * words either: they leave the server only through `show`, whose action
 * checks the reader and writes the read to the diver's trail first
 * (`showSeatMedicalAlertAction` on the manifest,
 * `showMedicalAlertOnRecordAction` on the signed record). Anyone else reads
 * `unreadable`: that one exists, who can read it, and whom to ask.
 *
 * **It never takes the page down** (domain review 2, B1; the pattern of
 * `MissingReportButton`). A call that fails, or a device with the radio off,
 * falls back to a copy this phone saved with the words (`savedCopy`), shown
 * with who saved it; with none, it says there is no signal and to save the
 * trip for offline before leaving the dock. Nothing is thrown to `error.tsx`.
 */
export function MedicalAlertReveal({
  show,
  unreadable,
  copy,
  keepAs,
  savedCopy,
  emergency,
}: {
  /** The bound action, for a reader allowed the words here. */
  show?: () => Promise<MedicalAlertResult>;
  /** Said instead of a button to a reader who may not read it. */
  unreadable: string;
  copy: MedicalAlertRevealCopy;
  /** Keeps revealed words for this visit under this key (see `revealedThisVisit`). */
  keepAs?: string;
  /** The seat on this device's saved copies, for the no-signal fallback. */
  savedCopy?: { tripId: string; bookingId: string };
  /**
   * "Emergency: show the alert", bound only for a staffer the
   * crew rule refuses until the days of the trip are over; absent elsewhere,
   * offline copies and bearer pages included. Its words are never kept for
   * the visit: every reopen asks, confirms and records again.
   */
  emergency?: { show: () => Promise<MedicalAlertResult>; copy: MedicalAlertEmergencyCopy };
}) {
  const [revealed, setRevealed] = useState<Revealed | null>(() =>
    // mutation-ok: nothing is kept under no key, and a kept entry is an object or nothing
    keepAs ? (revealedThisVisit.get(keepAs) ?? null) : null,
  );
  const [problem, setProblem] = useState<{
    reason: "failed" | "no_signal";
    occurrence: number;
  } | null>(null);
  // mutation-ok: only a change of occurrence is read, never its value
  const problemOccurrence = useRef(0);
  const reportProblem = (reason: "failed" | "no_signal") => {
    setProblem({ reason, occurrence: ++problemOccurrence.current });
  };
  const [pending, startTransition] = useTransition();

  if (revealed) {
    return (
      <div className="flex flex-col gap-1">
        {/* The diver's own words, line breaks kept: "Bee-sting allergy.\nEpiPen
            in the blue dry bag." */}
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
    // mutation-ok: a sheet with no key never reads the map, so a word kept under none is never shown
    if (keepAs) revealedThisVisit.set(keepAs, words);
    setRevealed(words);
  };
  const fromThisPhone = async () => {
    // mutation-ok: a missing seat throws inside savedWords and reads as nothing saved
    const saved = savedCopy ? await savedWords(savedCopy) : null;
    if (saved) keep(saved);
    else reportProblem(savedCopy && copy.noSignal ? "no_signal" : "failed");
  };
  const reveal = () =>
    startTransition(async () => {
      // mutation-ok: this runs on a tap, where a navigator always exists
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        await fromThisPhone();
        return;
      }
      try {
        const result = await show();
        if (result.ok) keep({ text: result.text });
        else reportProblem("failed");
      } catch {
        // A server-action fetch that never reached the server: no signal.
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
          occurrenceKey={problem.occurrence}
          message={problem.reason === "no_signal" ? copy.noSignal : copy.failed}
          durationMs={SAFETY_TOAST_MS}
        />
      ) : null}
    </div>
  );
}

/**
 * **"Emergency: show the alert", then a confirm step** (H-20261023-medical-alert-for-the
 * amendment). The first tap only asks: it says this is for
 * emergencies, that it goes on the diver's record and that the owner will see
 * it. The confirm calls the server, which checks the reader again and records
 * the read before it answers. The server decides: before the trip's days it
 * says the read opens on the day of the trip; after, or for any other
 * refusal, that it can't be opened now and to ask the owner or a manager.
 *
 * On weak signal it gives up after {@link EMERGENCY_READ_TIMEOUT_MS}, says
 * there is no signal right now and leaves the retry one tap away; Cancel works
 * while it waits, and an answer that arrives after a cancel or a timeout is
 * dropped. Never offline: with the radio off it says so and calls nothing.
 * Nothing is thrown to the page.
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
  const [problem, setProblem] = useState<{
    reason: "not_yet" | "closed" | "no_signal";
    occurrence: number;
  } | null>(null);
  // mutation-ok: only a change of occurrence is read, never its value
  const problemOccurrence = useRef(0);
  const reportProblem = (reason: "not_yet" | "closed" | "no_signal") => {
    setProblem({ reason, occurrence: ++problemOccurrence.current });
  };
  const [pending, setPending] = useState(false);
  // Each confirm's number: a late answer to an earlier one, cancelled or timed
  // out, finds a newer number here and is dropped.
  // mutation-ok: only a change of attempt is read, never its value
  const attempt = useRef(0);
  const settle = (mine: number, outcome: () => void) => {
    if (attempt.current !== mine) return;
    // mutation-ok: only a change of attempt is read, never its value
    attempt.current += 1;
    setPending(false);
    outcome();
  };
  const confirm = () => {
    setProblem(null);
    // mutation-ok: this runs on a tap, where a navigator always exists
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      reportProblem("no_signal");
      return;
    }
    // mutation-ok: only a change of attempt is read, never its value
    attempt.current += 1;
    const mine = attempt.current;
    setPending(true);
    const timer = setTimeout(
      () => settle(mine, () => reportProblem("no_signal")),
      EMERGENCY_READ_TIMEOUT_MS,
    );
    show().then(
      (result) => {
        // mutation-ok: a timer left running finds a newer attempt and is dropped
        clearTimeout(timer);
        settle(mine, () => {
          if (result.ok) onRead(result.text);
          else reportProblem(result.reason === "not_yet" ? "not_yet" : "closed");
        });
      },
      () => {
        // A server-action fetch that never reached the server.
        // mutation-ok: a timer left running finds a newer attempt and is dropped
        clearTimeout(timer);
        settle(mine, () => reportProblem("no_signal"));
      },
    );
  };
  const cancel = () => {
    // mutation-ok: only a change of attempt is read, never its value
    attempt.current += 1;
    setPending(false);
    setConfirming(false);
    setProblem(null);
  };
  const problemText =
    problem?.reason === "no_signal"
      ? copy.noSignal
      : problem?.reason === "not_yet"
        ? copy.notYet
        : problem?.reason === "closed"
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
          occurrenceKey={problem?.occurrence}
          message={problemText}
          durationMs={SAFETY_TOAST_MS}
        />
      ) : null}
    </div>
  );
}
