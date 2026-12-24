import { and, eq, isNull } from "drizzle-orm";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { DbExecutor } from "@/db/client";
import { leaseCleared, leaseHeldBy, notificationQueueLease } from "@/db/platform/lease";
import { isTransactionExecutor } from "@/db/platform/query-helpers";
import { queuedFlySafeCorrectionState } from "@/db/safety/fly-safe-queued";
import { bookings, notificationSendQueue, peopleWithRemoved, waiverRecords } from "@/db/schema";
import {
  type Notification,
  type NotificationDelivery,
  type NotificationProvider,
  notificationIdempotencyKey,
  notificationIsQueueable,
  notificationProviderFromEnvironment,
  notificationSchema,
  notificationSubjectEmail,
  notificationSubjectPhone,
  reviveDates,
} from "@/lib/messages/notifications";
import { toEmailOrNull } from "@/lib/people/email";
import { errorClassToken } from "@/lib/platform/error-token";
import { log } from "@/lib/platform/log";
import {
  openSecret,
  type SecretKey,
  sealSecret,
  secretKeyFromEnvironment,
} from "@/lib/platform/secret-box";
import { nowDate } from "@/lib/time/clock";
import {
  DAILY_TICK_INTERVAL_MS,
  dailyPassesWithin,
  nextDailyTickAtOrAfter,
} from "@/lib/time/cron-schedule";
import { drainableStatus } from "./drainable";

export const RETRY_QUEUE_LIMIT = 100;

export type NotificationRetryPolicy = "queue" | "disabled";

/** How long a claimed row is held before another pass may take it back. */
export const LOCK_MS = 10 * 60 * 1_000;

/** Slack on the lock before reclaiming a `processing` row: a lapsed worker is more likely mid-send than dead. */
export const LOCK_GRACE_MS = 5 * 60 * 1_000;

export type ClaimedRetry = typeof notificationSendQueue.$inferSelect & { lockToken: string };

export const HANDLES_DROPPED = {
  recipientEmail: null,
  subjectEmail: null,
  subjectPhone: null,
  bookingId: null,
  recipientPersonId: null,
  recipientTripId: null,
} as const;

export async function settleClaimedRetry(
  db: DbExecutor,
  claimed: ClaimedRetry,
  outcome: Omit<
    Partial<typeof notificationSendQueue.$inferInsert>,
    "lockedUntil" | "lockToken" | "updatedAt"
  >,
): Promise<boolean> {
  const settled = await db
    .update(notificationSendQueue)
    .set({ ...outcome, ...leaseCleared(notificationQueueLease), updatedAt: nowDate() })
    .where(
      and(
        eq(notificationSendQueue.id, claimed.id),
        leaseHeldBy(notificationQueueLease, claimed.lockToken),
      ),
    )
    .returning({ id: notificationSendQueue.id });
  if (settled.length > 0) return true;
  const erased = !(await db.$count(
    notificationSendQueue,
    eq(notificationSendQueue.id, claimed.id),
  ));
  return erased;
}

/**
 * How long a transient failure is retried before giving up: three daily passes (OPS-6), in days because only the
 * daily `/api/cron/reminders` drains this queue. No staff surface by decision: giving up logs
 * `notification.send_abandoned` and pages via `NotificationSendFailures` (`infra/lib/observability.ts`).
 */
const RETRY_WINDOW_MS = 3 * DAILY_TICK_INTERVAL_MS;

/** One attempt per drain pass inside the window; bounds `sendAttemptsOf()`, not raw `attempts`. */
export const RETRY_QUEUE_MAX_ATTEMPTS = dailyPassesWithin(RETRY_WINDOW_MS);

/** Passes that reached or tried a provider: `attempts` less `recovery_attempts`; a pass that died after its claim counts. */
export function sendAttemptsOf(row: { attempts: number; recoveryAttempts: number }) {
  return row.attempts - row.recoveryAttempts;
}

/** Use the environment-configured SES provider by default; tests may inject a fake. */
export function notificationProviderForDb(provider?: NotificationProvider): NotificationProvider {
  return provider ?? notificationProviderFromEnvironment();
}

/** The next daily pass, or the first pass after a provider's `Retry-After` (OPS-6); no backoff ladder. */
export function retryDueAt(delivery: Extract<NotificationDelivery, { status: "failed" }>) {
  const providerDelay = Math.max(0, delivery.retryAfterMs ?? 0);
  return nextDailyTickAtOrAfter(new Date(nowDate().getTime() + providerDelay));
}

/** The queue's sealing key, or null (only on an unconfigured machine); logged, never thrown, so the cron survives. */
export function queueSealingKey(where: "queue" | "drain"): SecretKey | null {
  const result = secretKeyFromEnvironment();
  if (result.status === "ok") return result.key;
  // Through `log()` so CloudWatch can count and alarm on it (`infra/lib/observability.ts`).
  log("notification.queue_seal_unavailable", "error", {
    where,
    reason: result.status === "unset" ? "unset" : result.reason,
  });
  return null;
}

/** Why a notification will never be sent: the `reason` code on `notification.send_abandoned`. */
type SendAbandonedReason =
  | "retries_exhausted"
  | "rejected"
  | "not_configured"
  | "payload_unreadable"
  | "missing_payload"
  | "retry_subject_unbound"
  | QueueRefusal
  | "queue_write_failed";

/** The one line that says a notification is gone for good: ids and codes only, never addresses or payloads. */
export function logSendAbandoned(context: {
  reason: SendAbandonedReason;
  shopId: string | undefined;
  kind?: Notification["kind"];
  errorCode?: string | null;
  attempts?: number;
}): void {
  log("notification.send_abandoned", "error", context);
}

/**
 * Open a sealed payload, or null for a wrong key, tamper (AES-GCM) or no known message. The caller parks the row
 * (`sealed_payload_unreadable`) for re-offer rather than losing the notification.
 */
export function openQueuedPayload(sealed: string, key: SecretKey): Notification | null {
  const plaintext = openSecret(sealed, key);
  if (plaintext === null) return null;
  try {
    const payload = reviveDates(notificationSchema, JSON.parse(plaintext));
    return notificationSchema.safeParse(payload).data ?? null;
  } catch {
    return null;
  }
}

/**
 * Persist a retryable failure for the next daily pass.
 *
 * `notification_send_queue.shop_id` is a non-null FK, so this queue is
 * structurally tenant-scoped and a notification with no shop cannot be stored
 * in it. `operator_alert` (`usage_ceiling`) — a platform-level cost warning about the
 * deployment's own Vercel/Neon bill — is the one such kind
 * (ADR 20260806-provider-usage-guardrails), and it deliberately reaches the
 * provider through `notify()` rather than `sendNotification`, so it should
 * never arrive here at all. The guard is a belt-and-braces refusal rather than
 * a code path anyone exercises: inventing a shop id to satisfy the column
 * would attach a platform alert to an arbitrary tenant's row and put it in
 * that tenant's export.
 *
 * The second refusal is `notificationIsQueueable`, which asks whether legal
 * erasure could ever find the row again. Only `guardian_release_copy` answers
 * no, and its reasoning is written where the answer is given.
 *
 * Every refusal answers with its code rather than returning quietly, because
 * a refused retry is a message that will never go out and the caller logs it
 * as one (`queueRetryOrLog`).
 */
type QueueRefusal =
  | "no_shop"
  | "not_queueable"
  | "queue_seal_unavailable"
  | "queue_conflict"
  | "stale_recipient";

/** A thrown send's class name only; messages can quote addresses or bound parameters. */
export function thrownErrorDetail(error: unknown): string {
  return errorClassToken(error);
}

/** The seat a queued retry is bound to, read by field; the writer and drain share this one function. */
export function queuedSeatId(notification: Notification): string | null {
  if ("seatId" in notification && typeof notification.seatId === "string")
    return notification.seatId;
  return "bookingId" in notification ? (notification.bookingId ?? null) : null;
}

async function queueRetry(
  db: DbExecutor,
  input: Notification,
  delivery: Extract<NotificationDelivery, { status: "failed" }>,
): Promise<"queued" | QueueRefusal> {
  if (!("shopId" in input)) return "no_shop";
  if (!notificationIsQueueable(input)) return "not_queueable";
  // Sealed before storage; with no key nothing is queued, never plaintext with a capability URL.
  const key = queueSealingKey("queue");
  if (!key) return "queue_seal_unavailable";
  const persist = async (tx: DbExecutor): Promise<"queued" | QueueRefusal> => {
    const bookingId = queuedSeatId(input);
    let recipientPersonId: string | null = null;
    let recipientTripId: string | null = null;
    if (bookingId) {
      await lockBoardingCertificationEvidence(tx, input.shopId, "boarding");
      const [snapshot] = await tx
        .select({
          personId: bookings.personId,
          tripId: bookings.tripId,
          deliveryEmail: bookings.deliveryEmail,
        })
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, input.shopId)));
      if (!snapshot) return "stale_recipient";
      const [subject] = await tx
        .select({
          id: peopleWithRemoved.id,
          email: peopleWithRemoved.email,
          anonymizedAt: peopleWithRemoved.anonymizedAt,
        })
        .from(peopleWithRemoved)
        .where(
          and(
            eq(peopleWithRemoved.id, snapshot.personId),
            eq(peopleWithRemoved.shopId, input.shopId),
            isNull(peopleWithRemoved.deletedAt),
          ),
        )
        .for("no key update");
      const [seat] = await lockSeatRows(
        tx
          .select({ personId: bookings.personId, tripId: bookings.tripId, status: bookings.status })
          .from(bookings)
          .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, input.shopId))),
      );
      if (
        !subject ||
        subject.anonymizedAt ||
        !seat ||
        seat.personId !== snapshot.personId ||
        seat.tripId !== snapshot.tripId ||
        seat.status === "cancelled" ||
        ("personId" in input && input.personId && input.personId !== subject.id) ||
        ("tripId" in input && input.tripId && input.tripId !== seat.tripId) ||
        ("to" in input &&
          input.to &&
          input.kind !== "fly_safe_correction" &&
          // The seat's shared inbox (`bookings.delivery_email`) before the record's.
          input.to !== (snapshot.deliveryEmail ?? subject.email))
      )
        return "stale_recipient";
      recipientPersonId = subject.id;
      recipientTripId = seat.tripId;
      if (
        input.kind === "fly_safe_correction" &&
        (await queuedFlySafeCorrectionState(tx, input)) !== "valid"
      )
        return "stale_recipient";
    } else if (
      (input.kind === "waiver_request" && !input.bookingId) ||
      input.kind === "guardian_release_copy"
    ) {
      // Independent waivers have no booking to identify their subject. Bind
      // the retry to the immutable person on its waiver record while holding
      // the same evidence→person fence used by erasure.
      await lockBoardingCertificationEvidence(tx, input.shopId, "boarding");
      const [waiver] = await tx
        .select({ personId: waiverRecords.personId, guardianEmail: waiverRecords.guardianEmail })
        .from(waiverRecords)
        .where(
          and(
            eq(waiverRecords.id, input.waiverRecordId),
            eq(waiverRecords.shopId, input.shopId),
            ...(input.kind === "waiver_request" ? [isNull(waiverRecords.bookingId)] : []),
          ),
        )
        .limit(1);
      if (!waiver) return "stale_recipient";
      const [subject] = await tx
        .select({
          id: peopleWithRemoved.id,
          email: peopleWithRemoved.email,
          deletedAt: peopleWithRemoved.deletedAt,
          anonymizedAt: peopleWithRemoved.anonymizedAt,
          mergedIntoPersonId: peopleWithRemoved.mergedIntoPersonId,
        })
        .from(peopleWithRemoved)
        .where(
          and(
            eq(peopleWithRemoved.id, waiver.personId),
            eq(peopleWithRemoved.shopId, input.shopId),
            isNull(peopleWithRemoved.deletedAt),
          ),
        )
        .for("no key update")
        .limit(1);
      if (
        !subject ||
        subject.deletedAt ||
        subject.anonymizedAt ||
        subject.mergedIntoPersonId ||
        (input.kind === "waiver_request"
          ? subject.email !== input.to
          : waiver.guardianEmail !== input.to)
      )
        return "stale_recipient";
      recipientPersonId = subject.id;
    }
    return persistQueuedRetry(tx, input, delivery, key, { recipientPersonId, recipientTripId });
  };
  return isTransactionExecutor(db) ? persist(db) : db.transaction(persist);
}

async function persistQueuedRetry(
  db: DbExecutor,
  input: Notification & { shopId: string },
  delivery: Extract<NotificationDelivery, { status: "failed" }>,
  key: SecretKey,
  subject: { recipientPersonId: string | null; recipientTripId: string | null },
): Promise<"queued" | QueueRefusal> {
  const [inserted] = await db
    .insert(notificationSendQueue)
    .values({
      shopId: input.shopId,
      idempotencyKey: notificationIdempotencyKey(input),
      payloadSealed: sealSecret(JSON.stringify(input), key),
      // Beside the seal so erasure can find them; `kinds.test.ts` keeps `subjectEmail` declared.
      recipientEmail: "to" in input ? toEmailOrNull(input.to) : null,
      subjectEmail: toEmailOrNull(notificationSubjectEmail(input)),
      subjectPhone: notificationSubjectPhone(input),
      bookingId: queuedSeatId(input),
      recipientPersonId: subject.recipientPersonId,
      recipientTripId: subject.recipientTripId,
      status: "queued",
      nextAttemptAt: retryDueAt(delivery),
      httpStatus: delivery.httpStatus ?? null,
      errorCode: delivery.errorCode ?? null,
      lastError: delivery.detail ?? null,
    })
    .onConflictDoNothing({ target: notificationSendQueue.idempotencyKey })
    .returning({ id: notificationSendQueue.id });
  if (!inserted) {
    if (input.kind === "fly_safe_correction") return "queue_conflict";
    // An idempotency conflict is not itself proof of a retry: a prior row may
    // already be terminal, with its sealed payload cleared. Report durable
    // queueing only while this key still names a row the drain can offer.
    const [drainable] = await db
      .select({ id: notificationSendQueue.id })
      .from(notificationSendQueue)
      .where(
        and(
          eq(notificationSendQueue.idempotencyKey, notificationIdempotencyKey(input)),
          drainableStatus(),
        ),
      )
      .limit(1);
    if (!drainable) return "queue_conflict";
  }
  return "queued";
}

/** Queue a retryable failure or log why not; shared by single and batch sends; a thrown insert logs the error name only. */
export async function queueRetryOrLog(
  db: DbExecutor,
  input: Notification,
  delivery: Extract<NotificationDelivery, { status: "failed" }>,
): Promise<boolean> {
  const shopId = "shopId" in input ? input.shopId : undefined;
  try {
    const outcome = await queueRetry(db, input, delivery);
    if (outcome === "queued") return true;
    logSendAbandoned({ reason: outcome, shopId, kind: input.kind, errorCode: delivery.errorCode });
  } catch (error) {
    logSendAbandoned({
      reason: "queue_write_failed",
      shopId,
      kind: input.kind,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
  return false;
}
