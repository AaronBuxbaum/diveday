import type { Dispatch, SetStateAction } from "react";
import { type OfflineStatement, offlineRollCallInput } from "@/features/boarding/manifest-deck";
import {
  appendOfflineArrival,
  appendOfflineChecklistCheck,
  appendOfflineRollCall,
  OfflineManifestError,
} from "@/features/boarding/offline";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { ArrivalStatus } from "@/lib/boarding/arrival";
import { type RollCallCheckpoint, rollCallNoteAllowed } from "@/lib/boarding/manifests";
import {
  latestOfflineArrival,
  latestOfflineChecklistCheck,
  type OfflineRollCallResult,
} from "@/lib/boarding/offline-manifest-latest-records";
import type { OfflineManifestEnvelope } from "@/lib/boarding/offline-manifests";
import type { PreDepartureCheckStatus } from "@/lib/boarding/pre-departure-check";
import { mustExist } from "@/lib/platform/must-exist";
import type { DeviceWriteEvent } from "./device-writes";
import type { SavedCopyAction } from "./saved-copy";

function refusalMessage(t: OfflineManifestTranslator, error: unknown): string {
  if (error instanceof OfflineManifestError) {
    return error.code === "expired"
      ? t("shared.offlineManifest.single.record.expiredCannotRecord")
      : error.code === "not_allowed"
        ? t("shared.offlineManifest.single.record.notAllowed")
        : t("shared.offlineManifest.single.record.unavailable");
  }
  return t("shared.offlineManifest.single.record.genericError");
}

export function offlineRecorders({
  t,
  tripId,
  envelope,
  checkpoint,
  expired,
  noteDrafts,
  setNoteDrafts,
  dispatchWrites,
  dispatchSaved,
  setMessage,
  reconcile,
}: {
  t: OfflineManifestTranslator;
  tripId: string;
  envelope: OfflineManifestEnvelope;
  checkpoint: RollCallCheckpoint;
  expired: boolean;
  noteDrafts: Record<string, string>;
  setNoteDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  dispatchWrites: Dispatch<DeviceWriteEvent>;
  dispatchSaved: Dispatch<SavedCopyAction>;
  setMessage: Dispatch<SetStateAction<string>>;
  reconcile: () => Promise<void>;
}) {
  // A tap is done once it is on this phone: each asks for a sync without waiting. `reconcile` runs one pass
  // at a time and folds taps made meanwhile into the next. A row clears only its own busy mark.

  /**
   * Queue one result for a diver or crew member: the expiry stop rule, refusal wording and reconcile are
   * one act. Booking and person ids are uuids from disjoint tables, so one busy map is unambiguous.
   */
  async function record(
    subject: { bookingId: string } | { crewPersonId: string },
    statement: OfflineStatement,
    /** What stands at this row, so the device applies the server's `rollCallNoteAllowed`. */
    standing?: Pick<OfflineRollCallResult, "state" | "implied">,
  ) {
    if (expired) {
      setMessage(t("shared.offlineManifest.single.record.expiredCannotRecord"));
      return false;
    }
    const subjectId = "bookingId" in subject ? subject.bookingId : subject.crewPersonId;
    const sentNote = rollCallNoteAllowed(checkpoint, statement.status, standing)
      ? noteDrafts[subjectId]?.trim() || undefined
      : undefined;
    dispatchWrites({ type: "started", row: "booking", id: subjectId });
    try {
      const next = await appendOfflineRollCall(
        tripId,
        offlineRollCallInput(envelope, subject, statement, checkpoint, sentNote),
      );
      // Cleared only if it went.
      if (sentNote) {
        setNoteDrafts((drafts) => {
          if (!(subjectId in drafts)) return drafts;
          const { [subjectId]: _sent, ...rest } = drafts;
          return rest;
        });
      }
      dispatchSaved({ type: "loaded", envelope: next });
      setMessage(t("shared.offlineManifest.single.record.saved"));
      if (navigator.onLine) void reconcile();
      const saved = mustExist(next.events.at(-1), "the tap just saved");
      return {
        ok: true as const,
        observedAt: saved.occurredAt,
        eventId: saved.clientEventId,
        pending: saved.syncStatus === "pending",
      };
    } catch (error) {
      setMessage(refusalMessage(t, error));
      return false;
    } finally {
      dispatchWrites({ type: "finished", row: "booking", id: subjectId });
    }
  }

  /** The checklist's own tap: no checkpoint, no confirm dialog, and its own busy key. */
  async function recordChecklistCheck(checklistItemId: string, status: PreDepartureCheckStatus) {
    if (expired) {
      setMessage(t("shared.offlineManifest.single.record.expiredCannotRecord"));
      return;
    }
    dispatchWrites({ type: "started", row: "checklistItem", id: checklistItemId });
    try {
      const next = await appendOfflineChecklistCheck(tripId, {
        checklistItemId,
        status,
        note: null,
        retractsClientEventId:
          status === "cleared"
            ? latestOfflineChecklistCheck(
                envelope.snapshot,
                checklistItemId,
                envelope.checklistEvents,
              )?.clientEventId
            : undefined,
      });
      dispatchSaved({ type: "loaded", envelope: next });
      setMessage(t("shared.offlineManifest.single.record.saved"));
      if (navigator.onLine) void reconcile();
    } catch (error) {
      setMessage(refusalMessage(t, error));
    } finally {
      dispatchWrites({ type: "finished", row: "checklistItem", id: checklistItemId });
    }
  }

  /**
   * The counter's own tap (ADR 20260907-the-counter-survives-offline): no status here can say a diver is
   * on the boat.
   */
  async function recordArrival(bookingId: string, status: ArrivalStatus) {
    if (expired) {
      setMessage(t("shared.offlineManifest.single.record.expiredCannotRecord"));
      return;
    }
    dispatchWrites({ type: "started", row: "arrival", id: bookingId });
    try {
      const next = await appendOfflineArrival(tripId, {
        bookingId,
        status,
        retractsClientEventId:
          status === "cleared"
            ? latestOfflineArrival(envelope.snapshot, bookingId, envelope.arrivalEvents)
                ?.clientEventId
            : undefined,
      });
      dispatchSaved({ type: "loaded", envelope: next });
      setMessage(t("shared.offlineManifest.single.record.saved"));
      if (navigator.onLine) void reconcile();
    } catch (error) {
      setMessage(refusalMessage(t, error));
    } finally {
      dispatchWrites({ type: "finished", row: "arrival", id: bookingId });
    }
  }

  return { record, recordChecklistCheck, recordArrival };
}
