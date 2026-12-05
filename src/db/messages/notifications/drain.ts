import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { rearmFailedFlySafeCorrection } from "@/db/safety/fly-safe-correction";
import { notificationSendQueue } from "@/db/schema";
import type { NotificationProvider, NotificationSender } from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { nowDate, nowMs } from "@/lib/time/clock";
import { recordIndependentWaiverDelivery } from "./delivery";
import {
  dispatchQueuedRetry,
  parkUnreadableQueuedPayload,
  settleIndependentWaiverRetry,
} from "./dispatch";
import {
  courtesyRecipientOptedOut,
  drainableStatus,
  dueNotificationRetries,
  type NotificationRetrySummary,
  rearmLostFlySafePayload,
  requeueExpiredNotificationClaims,
  reviveQueuedNotification,
  switchedOffSinceQueued,
  terminalizeStaleRetry,
} from "./drain-checks";
import {
  LOCK_MS,
  logSendAbandoned,
  notificationProviderForDb,
  openQueuedPayload,
  queuedSeatId,
  queueSealingKey,
  RETRY_QUEUE_LIMIT,
  RETRY_QUEUE_MAX_ATTEMPTS,
  retryDueAt,
  sendAttemptsOf,
} from "./queue";

export async function drainNotificationRetries(
  db: AppDb,
  options: {
    now?: Date;
    limit?: number;
    provider?: NotificationProvider;
    /**
     * `held` releases the held sends and stops there: the hourly tick's
     * sweep for a closed tab (`/api/cron/trip-reminders`), which must not move
     * the retries' daily cadence (OPS-6). Default `all`.
     */
    scope?: "all" | "held";
  } = {},
): Promise<NotificationRetrySummary> {
  const now = options.now ?? nowDate();
  // The held sends first, and before the sealing key: they store ids, not a
  // sealed payload, so a pass with no key still releases them (issue #2730).
  // Imported at call time: the held executor sends through this module.
  const { drainHeldQueueRows } = await import("@/db/messages/held-sends");
  const held = await drainHeldQueueRows(db, now);
  if (options.scope === "held") return { scanned: 0, sent: 0, queued: 0, failed: 0, held };
  // Resolved before anything is claimed, and a `null` ends the pass having
  // touched nothing.
  //
  // This is not a nicety. A pass that ran with an unset or rotated key would
  // claim every due row, fail to open it, and park the lot `failed` in one
  // tick: every pending waiver link, password reset, staff invite and booking
  // confirmation, all at once. Returning here is what makes a restored key a
  // recovery rather than an autopsy, and it costs nothing — a pass with no key
  // could not have sent anything anyway.
  //
  // It is still the first line of defence rather than the only one. Since
  // issue #1340 a parked row is re-offered by `drainableStatus()` until its
  // attempts bound, so the *wrong* key — which gets past this check, because a
  // key is set — is survivable too. Every other terminal write below remains
  // genuinely terminal.
  const key = queueSealingKey("drain");
  const summary: NotificationRetrySummary = { scanned: 0, sent: 0, queued: 0, failed: 0, held };
  if (!key) return summary;

  // A worker that died between claiming a row and writing its outcome left it
  // `processing` with a lock that has since lapsed, and nothing anywhere put it
  // back: the candidate query below only ever looked for `queued`. That is two
  // losses at once — a notification nobody will ever send again, and, since
  // #1297 sealed it, a payload that never reaches the `payload_sealed = null`
  // every terminal path writes. Hand it back to the queue before selecting, so
  // the ordinary claim below picks it up and its attempt count still bounds it.
  await requeueExpiredNotificationClaims(db, now);
  const candidates = await dueNotificationRetries(db, now, options.limit ?? RETRY_QUEUE_LIMIT);
  summary.scanned = candidates.length;
  if (candidates.length === 0) return summary;
  const provider = notificationProviderForDb(options.provider);
  const senders = new Map<string, NotificationSender | undefined>();

  for (const candidate of candidates) {
    // From the wall clock, never from `now` — that is the *pass's* start, and a
    // pass drains up to a hundred rows one network send at a time. Nine minutes
    // in, a row claimed against the pass start would carry a lock with sixty
    // seconds left on it, and the last rows of a slow pass would be claimed
    // already expired — handing a live worker's row to the reclaim above and
    // sending the same message twice.
    const lockedUntil = new Date(nowMs() + LOCK_MS);
    // `attempts` counts *passes*, and it is incremented here rather than at the
    // outcome so a worker that dies mid-send still spends one. Which budget
    // this pass ends up costing is not knowable yet — a claim off the parked
    // arm may still open on this pass and reach a provider — so the second
    // counter is written where the answer is known, at the park below.
    const [claimed] = await db
      .update(notificationSendQueue)
      .set({
        status: "processing",
        attempts: sql`${notificationSendQueue.attempts} + 1`,
        lockedUntil,
        updatedAt: nowDate(),
      })
      .where(
        and(
          eq(notificationSendQueue.id, candidate.id),
          // The same predicate the SELECT used, never a narrower one: widening
          // only the SELECT would hand this compare-and-swap a parked row it
          // then refuses, and the pass would re-scan the same row every tick
          // while claiming none of them.
          drainableStatus(),
          or(isNull(notificationSendQueue.lockedUntil), lt(notificationSendQueue.lockedUntil, now)),
        ),
      )
      .returning();
    if (!claimed) continue;

    if (!candidate.payloadSealed) {
      await rearmLostFlySafePayload(db, claimed.shopId, claimed.idempotencyKey);
      await db
        .update(notificationSendQueue)
        .set({
          status: "failed",
          lockedUntil: null,
          errorCode: "missing_payload",
          lastError: null,
          // **Finished, so it drops its handles like the other finished
          // writes.** There is nothing here to restore — the payload is
          // already gone, which is this branch's own condition — and nothing
          // prunes a finished row only once its payload is null, so a row that
          // kept a recipient would keep it.
          recipientEmail: null,
          subjectEmail: null,
          subjectPhone: null,
          bookingId: null,
          recipientPersonId: null,
          recipientTripId: null,
          updatedAt: nowDate(),
        })
        .where(eq(notificationSendQueue.id, claimed.id));
      logSendAbandoned({
        reason: "missing_payload",
        shopId: claimed.shopId,
        attempts: claimed.attempts,
      });
      summary.failed += 1;
      continue;
    }

    // Reaching here means the key is present and this particular row still will
    // not open: the wrong key, or a value that failed its authentication tag.
    // It is parked under its own code rather than folded into `missing_payload`
    // because the two describe different faults, and a `failed` row's
    // `error_code` is the only place either is written down. (The recoverable
    // case, no key at all, never gets this far: the pass returned above.)
    //
    // **While the bound still has passes left, it keeps its payload and its
    // handles, and that is the one write here that does.** The value is left in
    // place so a restored key can still drain it — and since issue #1340
    // something actually does that: `drainableStatus()` re-offers this exact
    // code on the next daily pass, bounded by attempts, so putting the right
    // key back is the whole of the recovery. Keeping the handles is what keeps
    // the row findable meanwhile; erasure's own delete carries no status
    // filter, so it still reaches this one.
    //
    // **The park that crosses the bound is the row's last write, so it is the
    // one that finishes the row off.** `drainableStatus()` offers this code
    // only while `recovery_attempts` is below the bound and this write is what
    // increments it, so a row leaving here at or past it is never claimed
    // again by anything. Past that point the payload buys no recovery — no
    // code path would ever open it — and what it costs is a rendered outbound
    // message, a name and an address, held with no end date. That is the same
    // thing the `missing_payload` branch above refuses, and H-20260730-evidence-retention-period-deletion's retention
    // promise refuses it here too (`security-reviewer`).
    //
    // `next_attempt_at` moves forward with the park. Left in the past the row
    // would be due on every invocation rather than once a day, and two
    // overlapping cron runs could burn two of the fourteen passes the bound
    // above counts in wall-clock days.
    const opened = openQueuedPayload(candidate.payloadSealed, key);
    if (!opened) {
      await parkUnreadableQueuedPayload(db, claimed);
      summary.failed += 1;
      continue;
    }

    const notification = reviveQueuedNotification(opened);
    const payloadBookingId = queuedSeatId(notification);
    if (
      (payloadBookingId &&
        (claimed.bookingId !== payloadBookingId ||
          !claimed.recipientPersonId ||
          !claimed.recipientTripId)) ||
      (claimed.bookingId && !payloadBookingId) ||
      (((notification.kind === "waiver_request" && !notification.bookingId) ||
        notification.kind === "guardian_release_copy") &&
        !claimed.recipientPersonId)
    ) {
      // The row's binding no longer matches the person/trip that owned its
      // sealed content. Do not infer that identity from today's booking or
      // contact: a seat may have been repointed while this payload waited. No
      // supported writer leaves a row like this (`persistQueuedRetry` binds
      // every booking- and person-scoped retry it queues), so only an
      // out-of-band edit reaches here.
      //
      // **It is a finishing write, so it drops the payload and its handles.**
      // Nothing re-offers this code, so the payload buys no recovery, and
      // H-20260730-evidence-retention-period-deletion's retention promise refuses to hold a rendered message with no end
      // date — the same call as `missing_payload` and the final unreadable park
      // above (issue #3312). The error code and the abandoned line are the
      // record that it happened, and the 90-day prune takes the row.
      await db
        .update(notificationSendQueue)
        .set({
          status: "failed",
          payloadSealed: null,
          recipientEmail: null,
          subjectEmail: null,
          subjectPhone: null,
          bookingId: null,
          recipientPersonId: null,
          recipientTripId: null,
          lockedUntil: null,
          httpStatus: null,
          errorCode: "retry_subject_unbound",
          lastError: null,
          updatedAt: nowDate(),
        })
        .where(eq(notificationSendQueue.id, claimed.id));
      logSendAbandoned({
        reason: "retry_subject_unbound",
        shopId: claimed.shopId,
        kind: notification.kind,
        attempts: claimed.attempts,
      });
      summary.failed += 1;
      continue;
    }
    const dropped = await switchedOffSinceQueued(db, notification);
    if (dropped || (await courtesyRecipientOptedOut(db, notification))) {
      // Finished, so it drops its handles like every other finished write. Not
      // a `send_abandoned` loss: the diver, or the shop's switch, asked for this.
      await db
        .update(notificationSendQueue)
        .set({
          status: "failed",
          payloadSealed: null,
          recipientEmail: null,
          subjectEmail: null,
          subjectPhone: null,
          bookingId: null,
          recipientPersonId: null,
          recipientTripId: null,
          lockedUntil: null,
          httpStatus: null,
          errorCode: dropped ?? "opted_out",
          lastError: null,
          updatedAt: nowDate(),
        })
        .where(eq(notificationSendQueue.id, claimed.id));
      log(
        dropped === "switched_off"
          ? "notification.retry_dropped_switched_off"
          : dropped === "checkout_closed"
            ? "notification.retry_dropped_checkout_closed"
            : "notification.retry_dropped_opted_out",
        "info",
        {
          shopId: claimed.shopId,
          kind: notification.kind,
        },
      );
      summary.failed += 1;
      continue;
    }
    const dispatch = await dispatchQueuedRetry(db, claimed, notification, provider, senders, now);
    if (dispatch.suppressed) {
      await terminalizeStaleRetry(db, claimed.id);
      summary.failed += 1;
      continue;
    }
    if (dispatch.trackingSuppressed) {
      await terminalizeStaleRetry(db, claimed.id);
      summary.failed += 1;
      continue;
    }
    const delivery = dispatch.delivery;
    const independentPersonWaiver =
      notification.kind === "waiver_request" && !notification.bookingId;
    if (!independentPersonWaiver) {
      try {
        if (!dispatch.trackingRecorded)
          await recordIndependentWaiverDelivery(db, notification, delivery);
      } catch (error) {
        log("notification.waiver_delivery_record_failed", "error", {
          waiverRecordId:
            notification.kind === "waiver_request" ? notification.waiverRecordId : undefined,
          errorCode: error instanceof Error ? error.name : "unknown_error",
        });
      }
    }

    // Independent person waivers have no booking fence. Their provider and
    // delivery record are protected in dispatchQueuedRetry; settle the claimed
    // queue row under the same durable person binding so erasure cannot win
    // between delivery and this terminal write.
    if (independentPersonWaiver && notification.kind === "waiver_request") {
      const outcome = await settleIndependentWaiverRetry(
        db,
        claimed,
        notification,
        delivery,
        dispatch.trackingRecorded,
      );
      if (outcome === null) {
        summary.failed += 1;
        continue;
      }
      summary[outcome] += 1;
      if (outcome === "failed") {
        logSendAbandoned({
          reason:
            delivery.status !== "failed"
              ? "not_configured"
              : delivery.retryable
                ? "retries_exhausted"
                : "rejected",
          shopId: claimed.shopId,
          kind: notification.kind,
          errorCode: delivery.status === "failed" ? (delivery.errorCode ?? null) : null,
          attempts: claimed.attempts,
        });
      }
      continue;
    }

    if (delivery.status === "sent") {
      await db
        .update(notificationSendQueue)
        .set({
          status: "sent",
          payloadSealed: null,
          recipientEmail: null,
          subjectEmail: null,
          subjectPhone: null,
          bookingId: null,
          recipientPersonId: null,
          recipientTripId: null,
          lockedUntil: null,
          providerMessageId: delivery.providerMessageId,
          // A `sent` row says nothing about why it once failed. It used to keep
          // whichever code the last failure wrote — most conspicuously
          // `sealed_payload_unreadable`, so a row that recovered exactly as
          // #1340 intended ended its life looking like one that never did.
          // Nothing reads `error_code` off a sent row today, which made this a
          // trap for the first reader who does rather than a live defect
          // (issue #1719). Cleared here with the rest of the failure state, so
          // the only shape a sent row has is the one this write gives it.
          httpStatus: null,
          errorCode: null,
          lastError: null,
          updatedAt: nowDate(),
        })
        .where(eq(notificationSendQueue.id, claimed.id));
      summary.sent += 1;
    } else if (
      delivery.status === "failed" &&
      delivery.retryable &&
      sendAttemptsOf(claimed) < RETRY_QUEUE_MAX_ATTEMPTS
    ) {
      await db
        .update(notificationSendQueue)
        .set({
          status: "queued",
          lockedUntil: null,
          nextAttemptAt: retryDueAt(delivery),
          httpStatus: delivery.httpStatus ?? null,
          errorCode: delivery.errorCode ?? null,
          lastError: delivery.detail ?? null,
          updatedAt: nowDate(),
        })
        .where(eq(notificationSendQueue.id, claimed.id));
      summary.queued += 1;
    } else {
      // Re-arm first: a crash before parking the queue row can duplicate a correction,
      // while parking first could lose the only recoverable retry.
      if (notification.kind === "fly_safe_correction" && notification.correctionId) {
        await rearmFailedFlySafeCorrection(db, {
          shopId: notification.shopId,
          bookingId: notification.seatId,
          correctionId: notification.correctionId,
        });
      }
      await db
        .update(notificationSendQueue)
        .set({
          status: "failed",
          payloadSealed: null,
          recipientEmail: null,
          subjectEmail: null,
          subjectPhone: null,
          bookingId: null,
          recipientPersonId: null,
          recipientTripId: null,
          lockedUntil: null,
          httpStatus: delivery.status === "failed" ? (delivery.httpStatus ?? null) : null,
          errorCode: delivery.status === "failed" ? (delivery.errorCode ?? null) : null,
          lastError: delivery.status === "failed" ? (delivery.detail ?? null) : null,
          updatedAt: nowDate(),
        })
        .where(eq(notificationSendQueue.id, claimed.id));
      logSendAbandoned({
        reason:
          delivery.status !== "failed"
            ? "not_configured"
            : delivery.retryable
              ? "retries_exhausted"
              : "rejected",
        shopId: claimed.shopId,
        kind: notification.kind,
        errorCode: delivery.status === "failed" ? (delivery.errorCode ?? null) : null,
        attempts: claimed.attempts,
      });
      summary.failed += 1;
    }
  }
  return summary;
}
