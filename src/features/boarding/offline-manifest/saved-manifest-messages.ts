import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import {
  type OfflineChecklistEvent,
  type OfflineManifestEnvelope,
  type OfflineRollCallEvent,
  offlineRollCallReference,
  pendingOfflineEventCount,
  rejectedOfflineEventCount,
} from "@/lib/boarding/offline-manifests";
import { hasForeignPendingManifestChanges } from "./use-saved-manifest-list";

function describeDiscardedNoteEvent(
  event: OfflineRollCallEvent | OfflineChecklistEvent,
  t: OfflineManifestTranslator,
  includeTripReference = false,
) {
  const isChecklist = "checklistItemId" in event;
  const subjectId = isChecklist ? event.checklistItemId : offlineRollCallReference(event);
  const subject = isChecklist
    ? t("shared.offlineManifest.reconcile.noteChecklistReference", {
        reference: subjectId.slice(-8),
      })
    : event.bookingId
      ? t("shared.offlineManifest.reconcile.noteDiverReference", {
          reference: subjectId.slice(-8),
        })
      : t("shared.offlineManifest.reconcile.noteCrewReference", {
          reference: subjectId.slice(-8),
        });
  const checkpoint =
    "checkpoint" in event
      ? event.checkpoint === "departure"
        ? t("shared.rollCallCheckpoint.departure")
        : t("shared.rollCallCheckpoint.afterDive", {
            n: Number(event.checkpoint.slice("after_dive_".length)),
          })
      : t("shared.offlineManifest.reconcile.checklistLocation");
  const result = t(
    event.syncStatus === "rejected"
      ? "shared.offlineManifest.reconcile.noteMarkNeedsReview"
      : "shared.offlineManifest.reconcile.noteMarkKept",
  );
  const entry = t("shared.offlineManifest.reconcile.noteEntry", { subject, checkpoint, result });
  return includeTripReference
    ? t("shared.offlineManifest.reconcile.noteEntryWithTrip", {
        trip: t("shared.offlineManifest.reconcile.noteTripReference", {
          reference: event.tripId.slice(-8),
        }),
        entry,
      })
    : entry;
}

function discardedNoteMessage(
  events: readonly (OfflineRollCallEvent | OfflineChecklistEvent)[],
  t: OfflineManifestTranslator,
  includeTripReference = false,
) {
  const removed = events.filter((event) => event.noteDisposition !== undefined);
  if (!removed.length) return "";
  return [
    t(
      includeTripReference
        ? "shared.offlineManifest.reconcile.noteRemovedList"
        : "shared.offlineManifest.reconcile.noteRemoved",
    ),
    ...removed.map((event) => describeDiscardedNoteEvent(event, t, includeTripReference)),
  ].join("\n");
}

export function tripNoteLossMessage(
  envelope: Pick<OfflineManifestEnvelope, "events" | "checklistEvents">,
  t: OfflineManifestTranslator,
) {
  return discardedNoteMessage([...envelope.events, ...envelope.checklistEvents], t);
}

export function selectedTripNoteLossMessage(
  envelope: OfflineManifestEnvelope | null,
  currentShopSlug: string | null,
  t: OfflineManifestTranslator,
) {
  return envelope && (!currentShopSlug || envelope.snapshot.shop.slug === currentShopSlug)
    ? tripNoteLossMessage(envelope, t)
    : "";
}

function listNoteLossMessage(
  envelopes: readonly OfflineManifestEnvelope[],
  t: OfflineManifestTranslator,
  currentShopSlug: string | null,
) {
  // Offline the server cannot verify the shop: policy accepts non-name, non-note references until a
  // verified tenant scopes them.
  const scopedEnvelopes = currentShopSlug
    ? envelopes.filter((saved) => saved.snapshot.shop.slug === currentShopSlug)
    : envelopes;
  const events = scopedEnvelopes.flatMap((saved) => [...saved.events, ...saved.checklistEvents]);
  return discardedNoteMessage(events, t, true);
}

export function initialListMessage(
  envelopes: readonly OfflineManifestEnvelope[],
  t: OfflineManifestTranslator,
  currentShopSlug: string | null = null,
) {
  const visibleEnvelopes = currentShopSlug
    ? envelopes.filter((saved) => saved.snapshot.shop.slug === currentShopSlug)
    : envelopes;
  return [
    ...(visibleEnvelopes.length > 0
      ? [t("shared.offlineManifest.reconcile.savedCount", { count: visibleEnvelopes.length })]
      : []),
    listNoteLossMessage(visibleEnvelopes, t, currentShopSlug),
  ]
    .filter(Boolean)
    .join("\n");
}

export function reconciledListMessage(
  envelopes: readonly OfflineManifestEnvelope[],
  t: OfflineManifestTranslator,
  currentShopSlug: string,
) {
  const authorized = envelopes.filter(
    (envelope) => envelope.snapshot.shop.slug === currentShopSlug,
  );
  const rejected = authorized.reduce(
    (sum, envelope) => sum + rejectedOfflineEventCount(envelope),
    0,
  );
  const pending = authorized.reduce((sum, envelope) => sum + pendingOfflineEventCount(envelope), 0);
  const foreignPending = hasForeignPendingManifestChanges(envelopes, currentShopSlug);
  const noteLoss = listNoteLossMessage(authorized, t, currentShopSlug);
  const syncMessage =
    rejected > 0
      ? t("shared.offlineManifest.reconcile.listPendingRejected", { count: rejected })
      : pending > 0
        ? t("shared.offlineManifest.reconcile.pendingWaiting", { count: pending })
        : noteLoss || foreignPending
          ? ""
          : t("shared.offlineManifest.reconcile.listAllCaughtUp");
  return [syncMessage, noteLoss].filter(Boolean).join("\n");
}

export function reconciledTripMessage(
  envelope: OfflineManifestEnvelope,
  t: OfflineManifestTranslator,
  foreignPending: boolean,
  additionalPending = 0,
) {
  const rejected = rejectedOfflineEventCount(envelope);
  const pending = Math.max(pendingOfflineEventCount(envelope), additionalPending);
  const noteMessage = tripNoteLossMessage(envelope, t);
  return [
    ...(rejected > 0
      ? [t("shared.offlineManifest.reconcile.pendingRejectedSingle", { count: rejected })]
      : pending > 0
        ? [t("shared.offlineManifest.reconcile.pendingWaiting", { count: pending })]
        : foreignPending || noteMessage
          ? []
          : [t("shared.offlineManifest.reconcile.allCaughtUp")]),
  ]
    .filter(Boolean)
    .join(" ");
}
