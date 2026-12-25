import { useReducer } from "react";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { radioClass, radioRingClass } from "@/components/ui/form";
import type { OfflineTripControls } from "@/features/boarding/manifest-deck";
import {
  completeOfflineRollCallConfirmation,
  discardOfflineRollCallReview,
  loadOfflineManifest,
  prepareOfflineRollCallConfirmation,
  releaseOfflineRollCallConfirmation,
} from "@/features/boarding/offline";
import type {
  OfflineManifestEnvelope,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { fieldOf } from "@/lib/platform/unknown-value";
import { ReviewRoster } from "./ReviewRoster";
import { readReviewContext } from "./read-review-context";
import {
  REVIEW_NOT_STARTED,
  type ReviewAttempt,
  type ReviewStatus,
  reviewAttemptReducer,
} from "./review-attempt";

type Confirmation = {
  confirmationId: string;
  context: { snapshotId: string; meetingDay: number; witness: string };
};

type ReviewTenant = { shopSlug: string; round: number };

type ReviewAccess = {
  reviewTenant: () => Promise<ReviewTenant>;
  onReviewEnvelope: (envelope: OfflineManifestEnvelope) => void;
};

async function shopTookConfirmation(
  event: OfflineRollCallEvent,
  status: ReviewStatus,
  { confirmationId, context }: Confirmation,
): Promise<boolean> {
  const response = await fetch("/api/offline-manifests/review", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tripId: event.tripId,
      bookingId: event.bookingId,
      checkpoint: event.checkpoint,
      status,
      ...context,
      originalWitness: event.rollCallWitness,
      originalSnapshotId: event.snapshotId,
      originalMeetingDay: event.meetingDay,
      confirmationId,
      confirmed: true,
    }),
  });
  const receipt: unknown = await response.json();
  const named =
    fieldOf(receipt, "confirmationId") === confirmationId ? fieldOf(receipt, "status") : undefined;
  const refused = response.status === 409 && named === "not_applied";
  const taken = response.ok && (named === "applied" || named === "duplicate");
  if (!refused && !taken) throw new Error("confirmation unavailable");
  return taken;
}

function useReviewAttempt(
  event: OfflineRollCallEvent,
  { reviewTenant, onReviewEnvelope }: ReviewAccess,
) {
  const [attempt, dispatch] = useReducer(reviewAttemptReducer, REVIEW_NOT_STARTED);

  const loadCurrent = async () => {
    dispatch({ type: "load-started" });
    try {
      const tenant = await reviewTenant();
      const current = await readReviewContext(event, tenant, reviewTenant, (name, sameAssignment) =>
        dispatch({ type: "original-read", name, sameAssignment }),
      );
      dispatch({ type: "loaded", current });
    } catch {
      dispatch({ type: "failed" });
    }
  };

  /**
   * Resolves only on a receipt naming this confirmation; an exact no-write refusal releases it, anything
   * else leaves it held for a retry.
   */
  const settle = async (
    status: ReviewStatus,
    prepare: (tenant: ReviewTenant) => Promise<Confirmation>,
  ) => {
    dispatch({ type: "send-started" });
    try {
      const tenant = await reviewTenant();
      if (attempt.current && attempt.current.shop.slug !== tenant.shopSlug)
        throw new Error("tenant changed");
      const prepared = await prepare(tenant);
      const taken = await shopTookConfirmation(event, status, prepared);
      const held = {
        tripId: event.tripId,
        eventId: event.clientEventId,
        confirmationId: prepared.confirmationId,
        shopSlug: tenant.shopSlug,
        tenantRound: tenant.round,
      };
      if (!taken) {
        onReviewEnvelope(await releaseOfflineRollCallConfirmation(held));
        dispatch({ type: "refused" });
        return;
      }
      onReviewEnvelope(await completeOfflineRollCallConfirmation(held));
      dispatch({ type: "finished" });
    } catch {
      dispatch({ type: "failed" });
    }
  };

  const confirm = (status: ReviewStatus, context: Confirmation["context"]) =>
    settle(status, async (tenant) => {
      const prepared = await prepareOfflineRollCallConfirmation({
        tripId: event.tripId,
        eventId: event.clientEventId,
        status,
        shopSlug: tenant.shopSlug,
        tenantRound: tenant.round,
        context,
      });
      const retained = await loadOfflineManifest(event.tripId);
      if (retained) onReviewEnvelope(retained);
      return prepared;
    });

  const discard = async () => {
    dispatch({ type: "send-started" });
    try {
      const tenant = await reviewTenant();
      onReviewEnvelope(
        await discardOfflineRollCallReview(
          event.tripId,
          event.clientEventId,
          tenant.shopSlug,
          tenant.round,
        ),
      );
      dispatch({ type: "finished" });
    } catch {
      dispatch({ type: "failed" });
    }
  };

  return { attempt, dispatch, loadCurrent, settle, confirm, discard };
}

/**
 * The live seat this observation can be confirmed onto: the same person, on a roster carrying the seat's
 * witness and meeting day.
 */
function confirmableSeat(event: OfflineRollCallEvent, { current, original }: ReviewAttempt) {
  const person = current?.manifests
    .find((entry) => entry.checkpoint === event.checkpoint)
    ?.divers.find((diver) => diver.bookingId === event.bookingId);
  const witness = current?.rollCallWitnesses?.[`seat:${event.bookingId}:${event.checkpoint}`];
  if (
    !person ||
    !original?.sameAssignment ||
    !current?.snapshotId ||
    current.rollCallMeetingDay === undefined ||
    !witness
  )
    return null;
  return {
    person,
    context: {
      snapshotId: current.snapshotId,
      meetingDay: current.rollCallMeetingDay,
      witness,
    },
  };
}

function ReviewChoice({
  event,
  t,
  status,
  busy,
  onChoose,
  onConfirm,
}: {
  event: OfflineRollCallEvent;
  t: OfflineTripControls["t"];
  status: ReviewStatus | null;
  busy: boolean;
  onChoose: (status: ReviewStatus) => void;
  onConfirm: (status: ReviewStatus) => void;
}) {
  const choices = [
    { value: "boarded", label: t("shared.presence.boarded") },
    {
      value: "not_boarded",
      label: t(
        event.checkpoint === "departure"
          ? "shared.presence.notBoarded"
          : "shared.offlineManifest.single.notBackAboardActive",
      ),
    },
  ] as const;
  const confirm = status ? () => onConfirm(status) : undefined;
  return (
    <>
      <fieldset className="space-y-2">
        <legend className="font-semibold">{t("shared.offlineManifest.single.reviewChoose")}</legend>
        {choices.map(({ value, label }) => (
          <label
            key={value}
            className={`flex min-h-14 items-center gap-3 rounded-lg border border-border px-4 ${radioRingClass}`}
          >
            <input
              type="radio"
              className={radioClass}
              name={`review-${event.clientEventId}`}
              checked={status === value}
              onChange={() => onChoose(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <button
        type="button"
        className={buttonClass({ size: "boat" })}
        disabled={busy || !confirm}
        onClick={confirm}
      >
        {t("shared.offlineManifest.single.reviewConfirm")}
      </button>
    </>
  );
}

/** A held observation is evidence, not a live mark. Every live mark requires an explicit choice. */
export function ReviewObservation({
  event,
  controls,
}: {
  event: OfflineRollCallEvent;
  controls: OfflineTripControls;
}) {
  const { reviewTenant, onReviewEnvelope } = controls;
  if (!reviewTenant || !onReviewEnvelope) return null;
  return (
    <HeldObservation
      event={event}
      controls={controls}
      access={{ reviewTenant, onReviewEnvelope }}
    />
  );
}

function HeldObservation({
  event,
  controls,
  access,
}: {
  event: OfflineRollCallEvent;
  controls: OfflineTripControls;
  access: ReviewAccess;
}) {
  const { t } = controls;
  const { attempt, dispatch, loadCurrent, settle, confirm, discard } = useReviewAttempt(
    event,
    access,
  );
  const { current, original, status, busy } = attempt;
  const confirmation = event.reviewConfirmation;
  const manifest = current?.manifests.find((entry) => entry.checkpoint === event.checkpoint);
  const seat = confirmableSeat(event, attempt);
  return (
    <div className="mt-2 space-y-2 text-foreground">
      <button
        type="button"
        className={buttonClass({ variant: "secondary", size: "boat" })}
        disabled={busy}
        onClick={() => void loadCurrent()}
      >
        {t("shared.offlineManifest.single.reviewLoad")}
      </button>
      {original?.name && (
        <p>
          {t("shared.offlineManifest.single.reviewOriginalNameOnline", { name: original.name })}
        </p>
      )}
      {current && manifest && (
        <div className="space-y-4">
          <ReviewRoster current={current} manifest={manifest} event={event} controls={controls} />
          {seat ? (
            <div className="space-y-3">
              <p>
                {t("shared.offlineManifest.single.reviewVerifyPerson", {
                  name: seat.person.fullName,
                })}
              </p>
              {!confirmation && (
                <ReviewChoice
                  event={event}
                  t={t}
                  status={status}
                  busy={busy}
                  onChoose={(chosen) => dispatch({ type: "chose", status: chosen })}
                  onConfirm={(chosen) => void confirm(chosen, seat.context)}
                />
              )}
            </div>
          ) : (
            <p>{t("shared.offlineManifest.single.reviewNoMatch")}</p>
          )}
        </div>
      )}
      {confirmation && (
        <button
          type="button"
          className={buttonClass({ variant: "secondary", size: "boat" })}
          disabled={busy}
          onClick={() =>
            void settle(confirmation.status, async () => ({
              confirmationId: confirmation.clientEventId,
              context: confirmation.context,
            }))
          }
        >
          {t("shared.offlineManifest.single.reviewRetry")}
        </button>
      )}
      {!confirmation &&
        (attempt.discarding ? (
          <button
            type="button"
            className={buttonClass({ variant: "danger", size: "boat" })}
            disabled={busy}
            onClick={() => void discard()}
          >
            {t("shared.offlineManifest.single.reviewDiscardConfirm")}
          </button>
        ) : (
          <button
            type="button"
            className={buttonClass({ variant: "secondary", size: "boat" })}
            disabled={busy}
            onClick={() => dispatch({ type: "discard-asked" })}
          >
            {t("shared.offlineManifest.single.reviewDiscard")}
          </button>
        ))}
      {attempt.failed && <ErrorToast message={t("shared.offlineManifest.single.reviewFailed")} />}
    </div>
  );
}
