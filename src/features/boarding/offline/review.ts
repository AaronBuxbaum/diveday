"use client";
import { heldOfflineRollCallIds } from "@/lib/boarding/offline-manifest-events";
import type {
  OfflineManifestEnvelope,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import {
  loadOfflineManifest,
  OfflineManifestError,
  persistEnvelope,
  withManifestLock,
} from "./storage";

/** Reserve the live confirmation identity durably before any request is sent. */
export async function prepareOfflineRollCallConfirmation({
  tripId,
  eventId,
  status,
  shopSlug,
  tenantRound,
  context,
}: {
  tripId: string;
  eventId: string;
  status: "boarded" | "not_boarded";
  shopSlug: string;
  tenantRound: number;
  context: { snapshotId: string; meetingDay: number; witness: string };
}): Promise<{
  confirmationId: string;
  event: OfflineRollCallEvent;
  context: { snapshotId: string; meetingDay: number; witness: string };
}> {
  return withManifestLock(tripId, async () => {
    const envelope = await loadOfflineManifest(tripId);
    if (!envelope || envelope.snapshot.shop.slug !== shopSlug)
      throw new OfflineManifestError("shop_changed");
    const event = envelope.events.find((item) => item.clientEventId === eventId);
    if (!event) throw new OfflineManifestError("not_allowed");
    if (
      event.syncStatus !== "pending" ||
      !event.reviewRequired ||
      event.reviewResolution ||
      (status !== "boarded" && status !== "not_boarded") ||
      (event.reviewConfirmation && event.reviewConfirmation.status !== status)
    )
      throw new OfflineManifestError("not_allowed");
    event.reviewConfirmation ??= { clientEventId: crypto.randomUUID(), status, context };
    if (!(await persistEnvelope(envelope, tenantRound, "record")))
      throw new OfflineManifestError("round_superseded");
    return {
      confirmationId: event.reviewConfirmation.clientEventId,
      context: event.reviewConfirmation.context,
      event,
    };
  });
}

/** Record a confirmed live receipt without calling the original offline observation synced. */
export async function completeOfflineRollCallConfirmation({
  tripId,
  eventId,
  confirmationId,
  shopSlug,
  tenantRound,
}: {
  tripId: string;
  eventId: string;
  confirmationId: string;
  shopSlug: string;
  tenantRound: number;
}): Promise<OfflineManifestEnvelope> {
  return withManifestLock(tripId, async () => {
    const envelope = await loadOfflineManifest(tripId);
    if (!envelope || envelope.snapshot.shop.slug !== shopSlug)
      throw new OfflineManifestError("shop_changed");
    const event = envelope.events.find((item) => item.clientEventId === eventId);
    if (!event) throw new OfflineManifestError("not_allowed");
    if (!event.reviewRequired || event.reviewConfirmation?.clientEventId !== confirmationId)
      throw new OfflineManifestError("not_allowed");
    event.reviewResolution = "confirmed";
    if (!(await persistEnvelope(envelope, tenantRound, "record")))
      throw new OfflineManifestError("round_superseded");
    return envelope;
  });
}

/** Release only the exact ID for which the server committed a no-write refusal. */
export async function releaseOfflineRollCallConfirmation({
  tripId,
  eventId,
  confirmationId,
  shopSlug,
  tenantRound,
}: {
  tripId: string;
  eventId: string;
  confirmationId: string;
  shopSlug: string;
  tenantRound: number;
}): Promise<OfflineManifestEnvelope> {
  return withManifestLock(tripId, async () => {
    const envelope = await loadOfflineManifest(tripId);
    if (!envelope || envelope.snapshot.shop.slug !== shopSlug)
      throw new OfflineManifestError("shop_changed");
    const event = envelope.events.find((item) => item.clientEventId === eventId);
    if (
      !event?.reviewRequired ||
      event.reviewResolution ||
      event.reviewConfirmation?.clientEventId !== confirmationId
    )
      throw new OfflineManifestError("not_allowed");
    delete event.reviewConfirmation;
    if (!(await persistEnvelope(envelope, tenantRound, "record")))
      throw new OfflineManifestError("round_superseded");
    return envelope;
  });
}

/** Discard one explicitly selected review, without releasing dependent queued observations. */
export async function discardOfflineRollCallReview(
  tripId: string,
  eventId: string,
  shopSlug: string,
  tenantRound: number,
): Promise<OfflineManifestEnvelope> {
  return withManifestLock(tripId, async () => {
    const envelope = await loadOfflineManifest(tripId);
    if (!envelope || envelope.snapshot.shop.slug !== shopSlug)
      throw new OfflineManifestError("shop_changed");
    const event = envelope.events.find((item) => item.clientEventId === eventId);
    // A confirmation request may have committed even if its response was lost.
    if (!event?.reviewRequired || event.reviewConfirmation)
      throw new OfflineManifestError("not_allowed");
    const held = heldOfflineRollCallIds(envelope.events);
    envelope.events = envelope.events
      .filter((item) => item.clientEventId !== eventId)
      .map((item) =>
        item.syncStatus === "pending" && held.has(item.clientEventId.toLowerCase())
          ? {
              ...item,
              reviewRequired: true,
              rejectionReason: item.rejectionReason ?? "causal_dependency_unresolved",
            }
          : item,
      );
    if (!(await persistEnvelope(envelope, tenantRound, "record")))
      throw new OfflineManifestError("round_superseded");
    return envelope;
  });
}

export async function selectOfflineRollCallDay(
  tripId: string,
  day: number,
): Promise<OfflineManifestEnvelope> {
  return withManifestLock(tripId, async () => {
    const envelope = await loadOfflineManifest(tripId);
    if (!envelope) throw new OfflineManifestError("unavailable");
    const total = envelope.snapshot.rollCallMeetingDays?.length ?? 1;
    if (!Number.isInteger(day) || day < 0 || day >= total)
      throw new OfflineManifestError("not_allowed");
    envelope.selectedRollCallMeetingDay = day;
    await persistEnvelope(envelope, undefined, "record");
    return envelope;
  });
}
