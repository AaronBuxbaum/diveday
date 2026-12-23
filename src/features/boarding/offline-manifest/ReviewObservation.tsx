import { useState } from "react";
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
  OfflineManifestPayload,
  OfflineRollCallEvent,
} from "@/lib/boarding/offline-manifests";
import { fieldOf } from "@/lib/platform/unknown-value";
import { ReviewRoster } from "./ReviewRoster";
import { readReviewContext } from "./read-review-context";

type Confirmation = {
  confirmationId: string;
  context: { snapshotId: string; meetingDay: number; witness: string };
};

/** A held observation is evidence, not a live mark. Every live mark requires an explicit choice. */
// length-ok: over the limit when the rule was set
// state-ok: there when the rule was set
export function ReviewObservation({
  event,
  controls,
}: {
  event: OfflineRollCallEvent;
  controls: OfflineTripControls;
}) {
  const { t, reviewTenant, onReviewEnvelope } = controls;
  const [current, setCurrent] = useState<OfflineManifestPayload | null>(null);
  const [originalName, setOriginalName] = useState<string | null>(null);
  // mutation-ok: every read resets it before a roster can appear
  const [sameAssignment, setSameAssignment] = useState(false);
  const [status, setStatus] = useState<"boarded" | "not_boarded" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  if (!reviewTenant || !onReviewEnvelope) return null;
  const confirmation = event.reviewConfirmation;

  const loadCurrent = async () => {
    setBusy(true);
    setError(false);
    setOriginalName(null);
    setSameAssignment(false);
    try {
      const tenant = await reviewTenant();
      if (!tenant) throw new Error("tenant unavailable");
      setCurrent(
        await readReviewContext(event, tenant, reviewTenant, (name, matches) => {
          setOriginalName(name);
          setSameAssignment(matches);
        }),
      );
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  /**
   * Resolves only on a receipt naming this confirmation; an exact no-write refusal releases it, anything
   * else leaves it held for a retry.
   */
  const settle = async (
    selected: "boarded" | "not_boarded",
    prepare: (tenant: { shopSlug: string; round: number }) => Promise<Confirmation>,
  ) => {
    setBusy(true);
    setError(false);
    try {
      const tenant = await reviewTenant();
      if (!tenant || (current && current.shop.slug !== tenant.shopSlug))
        throw new Error("tenant changed");
      const prepared = await prepare(tenant);
      const response = await fetch("/api/offline-manifests/review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tripId: event.tripId,
          bookingId: event.bookingId,
          checkpoint: event.checkpoint,
          status: selected,
          ...prepared.context,
          originalWitness: event.rollCallWitness,
          originalSnapshotId: event.snapshotId,
          originalMeetingDay: event.meetingDay,
          confirmationId: prepared.confirmationId,
          confirmed: true,
        }),
      });
      const receipt: unknown = await response.json();
      const named =
        fieldOf(receipt, "confirmationId") === prepared.confirmationId
          ? fieldOf(receipt, "status")
          : undefined;
      if (response.status === 409 && named === "not_applied") {
        onReviewEnvelope(
          await releaseOfflineRollCallConfirmation({
            tripId: event.tripId,
            eventId: event.clientEventId,
            confirmationId: prepared.confirmationId,
            shopSlug: tenant.shopSlug,
            tenantRound: tenant.round,
          }),
        );
        setCurrent(null);
        setStatus(null);
        setOriginalName(null);
        throw new Error("confirmation refused");
      }
      if (!response.ok || (named !== "applied" && named !== "duplicate"))
        throw new Error("confirmation unavailable");
      onReviewEnvelope(
        await completeOfflineRollCallConfirmation({
          tripId: event.tripId,
          eventId: event.clientEventId,
          confirmationId: prepared.confirmationId,
          shopSlug: tenant.shopSlug,
          tenantRound: tenant.round,
        }),
      );
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const confirm = (selected: "boarded" | "not_boarded", context: Confirmation["context"]) =>
    settle(selected, async (tenant) => {
      const prepared = await prepareOfflineRollCallConfirmation({
        tripId: event.tripId,
        eventId: event.clientEventId,
        status: selected,
        shopSlug: tenant.shopSlug,
        tenantRound: tenant.round,
        context,
      });
      const retained = await loadOfflineManifest(event.tripId);
      if (retained) onReviewEnvelope(retained);
      return prepared;
    });

  const discard = async () => {
    setBusy(true);
    setError(false);
    try {
      const tenant = await reviewTenant();
      // mutation-ok: without it the missing tenant throws on its first read all the same
      if (!tenant) throw new Error("tenant unavailable");
      onReviewEnvelope(
        await discardOfflineRollCallReview(
          event.tripId,
          event.clientEventId,
          tenant.shopSlug,
          tenant.round,
        ),
      );
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const manifest = current?.manifests.find((entry) => entry.checkpoint === event.checkpoint);
  const person = manifest?.divers.find((diver) => diver.bookingId === event.bookingId);
  const witness = current?.rollCallWitnesses?.[`seat:${event.bookingId}:${event.checkpoint}`];
  // The live seat this observation can be confirmed onto: the same person, on a roster carrying the seat's
  // witness and meeting day.
  const target =
    person &&
    sameAssignment &&
    current?.snapshotId &&
    current.rollCallMeetingDay !== undefined &&
    witness
      ? {
          person,
          context: {
            snapshotId: current.snapshotId,
            meetingDay: current.rollCallMeetingDay,
            witness,
          },
        }
      : null;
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
      {originalName && (
        <p>{t("shared.offlineManifest.single.reviewOriginalNameOnline", { name: originalName })}</p>
      )}
      {current && manifest && (
        <div className="space-y-4">
          <ReviewRoster current={current} manifest={manifest} event={event} controls={controls} />
          {target ? (
            <div className="space-y-3">
              <p>
                {t("shared.offlineManifest.single.reviewVerifyPerson", {
                  name: target.person.fullName,
                })}
              </p>
              {!confirmation && (
                <fieldset className="space-y-2">
                  <legend className="font-semibold">
                    {t("shared.offlineManifest.single.reviewChoose")}
                  </legend>
                  <label
                    className={`flex min-h-14 items-center gap-3 rounded-lg border border-border px-4 ${radioRingClass}`}
                  >
                    <input
                      type="radio"
                      className={radioClass}
                      name={`review-${event.clientEventId}`}
                      checked={status === "boarded"}
                      onChange={() => setStatus("boarded")}
                    />
                    {t("shared.presence.boarded")}
                  </label>
                  <label
                    className={`flex min-h-14 items-center gap-3 rounded-lg border border-border px-4 ${radioRingClass}`}
                  >
                    <input
                      type="radio"
                      className={radioClass}
                      name={`review-${event.clientEventId}`}
                      checked={status === "not_boarded"}
                      onChange={() => setStatus("not_boarded")}
                    />
                    {t(
                      event.checkpoint === "departure"
                        ? "shared.presence.notBoarded"
                        : "shared.offlineManifest.single.notBackAboardActive",
                    )}
                  </label>
                </fieldset>
              )}
              {!confirmation && (
                <button
                  type="button"
                  className={buttonClass({ size: "boat" })}
                  disabled={busy || !status}
                  onClick={() => {
                    // mutation-ok: the button is disabled until a status is chosen
                    if (status) void confirm(status, target.context);
                  }}
                >
                  {t("shared.offlineManifest.single.reviewConfirm")}
                </button>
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
        (discarding ? (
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
            onClick={() => setDiscarding(true)}
          >
            {t("shared.offlineManifest.single.reviewDiscard")}
          </button>
        ))}
      {error && <ErrorToast message={t("shared.offlineManifest.single.reviewFailed")} />}
    </div>
  );
}
