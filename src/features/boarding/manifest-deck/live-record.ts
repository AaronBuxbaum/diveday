import { settleOfflineRollCall, syncOfflineManifest } from "@/features/boarding/offline";
import { requestBackgroundFlush } from "@/lib/boarding/background-flush";
import type { RollCallCheckpoint } from "@/lib/boarding/manifests";
import {
  clientRollCallEvidenceId,
  type RollCallCausalContext,
} from "@/lib/boarding/roll-call-causality";
import { answerWithin } from "@/lib/platform/answer-within";
import { nowDate } from "@/lib/time/clock";
import type { OfflineRecordReceipt } from "./controls";
import { type OfflineStatement, queueRollCallOnPhone } from "./queue-roll-call";
import type { RollCallAction, RollCallResult } from "./roll-call-answer";

const LIVE_ANSWER_MS = 6000;

export type LiveRefusal = Extract<RollCallResult, { ok: false }>["reason"];

export type LiveRollCallContext = RollCallCausalContext & { liveRecountProof?: unknown };

type Subject = { bookingId: string } | { crewPersonId: string };

export type LiveTap = {
  tripId: string;
  shopSlug: string;
  checkpoint: RollCallCheckpoint;
  subject: Subject;
  statement: OfflineStatement;
  note?: string;
  clientEventId: string;
  /** Only a time the crew typed: this phone's clock may run ahead of DiveDay's. */
  observedAt?: string;
  observedEvidenceIds: string[];
  context: LiveRollCallContext | undefined;
  action: RollCallAction;
};

export function liveRollCallForm(tap: LiveTap): FormData {
  const { subject, statement, context } = tap;
  const form = new FormData();
  const set = (name: string, value: string | undefined) => {
    if (value) form.set(name, value);
  };
  if ("bookingId" in subject) set("bookingId", subject.bookingId);
  else set("personId", subject.crewPersonId);
  set("status", statement.status);
  set("clientEventId", tap.clientEventId);
  if (context) {
    set("observedEvidenceIds", JSON.stringify(tap.observedEvidenceIds));
    set("meetingDay", String(context.meetingDay));
    set("liveRecountProof", JSON.stringify(context.liveRecountProof));
  }
  set("reconcilesEvidence", String(statement.reconcilesEvidence === true));
  if (statement.status !== "cleared") set("observedAt", tap.observedAt);
  if (statement.physicalPresenceOnly) set("physicalPresenceOnly", "true");
  set("retractsClientEventId", statement.retractsClientEventId);
  set("retractsEventId", statement.retractsEventId);
  set("note", tap.note);
  return form;
}

type Kept = OfflineRecordReceipt | { ok: false; reason: LiveRefusal };

type HeardLater = {
  refusedLate: (reason: LiveRefusal) => void;
  sentTogether: () => void;
};

function groupRefusal(reason: string | undefined): LiveRefusal {
  return reason === "not_ready" || reason === "boat_full" ? reason : "error";
}

async function sendInOrder(tap: LiveTap, heard: HeardLater): Promise<void> {
  try {
    const sent = await syncOfflineManifest(tap.tripId, tap.shopSlug);
    const event = sent?.events.find((item) => item.clientEventId === tap.clientEventId);
    const cameBackUnsent = event?.syncStatus === "pending" && !event.reviewRequired;
    if (cameBackUnsent) {
      void requestBackgroundFlush();
      return;
    }
    if (event && event.syncStatus !== "applied")
      heard.refusedLate(groupRefusal(event.rejectionReason));
    heard.sentTogether();
  } catch {
    void requestBackgroundFlush();
  }
}

async function ask(tap: LiveTap): Promise<RollCallResult> {
  try {
    return await tap.action(null, liveRollCallForm(tap));
  } catch {
    return { ok: false, reason: "unanswered" };
  }
}

/** Kept on this phone, then sent; only silence leaves it waiting (ADR 20261222-one-local-first-deck). */
export async function recordLiveTap(tap: LiveTap, heard: HeardLater): Promise<Kept> {
  const { tripId, clientEventId } = tap;
  const { retractsEventId, ...statement } = tap.statement;
  const kept = retractsEventId
    ? null
    : await queueRollCallOnPhone({
        tripId,
        checkpoint: tap.checkpoint,
        subject: tap.subject,
        statement: { ...statement, occurredAt: tap.observedAt },
        note: tap.note,
        clientEventId,
        observedEvidenceIds: tap.observedEvidenceIds,
        meetingDay: tap.context?.meetingDay,
      });
  const receipt: OfflineRecordReceipt = {
    ok: true,
    // mutation-ok: a typed time is a full instant, never an empty string
    observedAt: kept?.ok ? kept.event.occurredAt : (tap.observedAt ?? nowDate().toISOString()),
    eventId: clientEventId,
    pending: true,
  };
  if (kept?.ok && kept.waiting > 1) {
    void sendInOrder(tap, heard);
    return receipt;
  }
  // A phone that cannot note the answer keeps the tap waiting; sending it again changes nothing.
  const settle = async (outcome: RollCallResult) => {
    if (kept?.ok && outcome && (outcome.ok || outcome.reason !== "unanswered"))
      await settleOfflineRollCall(
        tripId,
        clientEventId,
        outcome.ok
          ? {
              ok: true,
              storedOccurredAt: outcome.observedAt,
              snapshotRevision: outcome.snapshotRevision,
            }
          : { ok: false },
      ).catch(() => {});
    return outcome;
  };
  const asked = ask(tap).then(settle);
  const answer = kept?.ok
    ? await answerWithin(asked, LIVE_ANSWER_MS, "late" as const)
    : await asked;
  if (answer === "late") {
    void asked.then((late) => {
      if (late && !late.ok && late.reason !== "unanswered") heard.refusedLate(late.reason);
    });
    void requestBackgroundFlush();
    return receipt;
  }
  if (answer?.ok)
    return { ...receipt, observedAt: answer.observedAt || receipt.observedAt, pending: false };
  const reason = answer?.reason || "error";
  if (reason !== "unanswered") return { ok: false, reason };
  if (kept?.ok) {
    void requestBackgroundFlush();
    return receipt;
  }
  return { ok: false, reason: kept?.reason === "blocked" ? "not_ready" : "error" };
}

export function liveObservedEvidence(
  observed: readonly string[],
  statement: OfflineStatement,
): string[] {
  const named = statement.retractsClientEventId;
  return [...new Set([...observed, ...(named ? [clientRollCallEvidenceId(named)] : [])])];
}
