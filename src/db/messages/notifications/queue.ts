import { and, eq, isNull } from "drizzle-orm";
import { lockBoardingCertificationEvidence } from "@/db/boarding/boarding-certification-snapshot";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { DbExecutor } from "@/db/client";
import { isTransactionExecutor } from "@/db/platform/query-helpers";
import { queuedFlySafeCorrectionState } from "@/db/safety/fly-safe-correction";
import { bookings, notificationSendQueue, peopleWithRemoved, waiverRecords } from "@/db/schema";
import {
  type Notification,
  type NotificationDelivery,
  type NotificationProvider,
  notificationIdempotencyKey,
  notificationIsQueueable,
  notificationProviderFromEnvironment,
  notificationSubjectEmail,
  notificationSubjectPhone,
} from "@/lib/messages/notifications";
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
import { drainableStatus } from "./drain-checks";

export const RETRY_QUEUE_LIMIT = 100;

export type NotificationRetryPolicy = "queue" | "disabled";

/** How long a claimed row is held before another pass may take it back. */
export const LOCK_MS = 10 * 60 * 1_000;

/**
 * Slack on top of the lock before a `processing` row is handed back. A worker
 * whose lock lapsed one second ago is far more likely to be mid-send than dead,
 * and the cost of guessing wrong is a diver receiving the same message twice.
 */
export const LOCK_GRACE_MS = 5 * 60 * 1_000;

/**
 * How long a transient send failure keeps being retried before it is parked
 * for a human.
 *
 * Stated in wall-clock days rather than as an attempt count, because the two
 * are not interchangeable here and confusing them is what OPS-6 found. The
 * previous bound — a bare `8` — was sized for the 30s → 1h ladder below and
 * meant "give up after about two hours". Nothing drains this queue except the
 * daily `/api/cron/reminders` tick, so under the schedule that actually ships
 * the same 8 attempts meant "give up after eight days": a waiver email that
 * SES refused on Monday would still be quietly re-offered the following
 * Tuesday, long after the trip it was for had sailed.
 *
 * Three days is a deliberate figure, not the old one re-derived. A diver-
 * facing message that has not gone out after three daily passes does not need
 * a fourth silent attempt, while the trip it concerns is still ahead of the
 * shop.
 *
 * That last clause used to read "it needs the staff-visible parked-failure
 * surface", and **there is no such surface, by decision**.
 * `listNotificationDeliveryIssues` feeds the Today panel from
 * `notification_deliveries` and never reads this queue, and that stays: a
 * booking-carrying send already lands its last failure there (the drain
 * records it before the terminal write), and what is left — a password
 * reset, a staff invite, an email verification, a payload that will not
 * open — is the deployment's problem, not something a staffer can act on.
 * So the honest surface is the operator's: every write below that gives a
 * notification up logs `notification.send_abandoned`, every unreadable park
 * logs `notification.queue_payload_unreadable`, and both page through
 * `NotificationSendFailures` in `infra/lib/observability.ts`. Before that, a
 * row that gave up here was cleared and nothing told anybody.
 * Widen this if a real provider outage ever outlasts it — and widen it here,
 * in days, so the code keeps saying how long it actually waits.
 */
const RETRY_WINDOW_MS = 3 * DAILY_TICK_INTERVAL_MS;

/**
 * Derived, never hand-tuned: one attempt per drain pass inside the window.
 *
 * Bounds `sendAttemptsOf()` — the passes that reached a provider — and not the
 * raw `attempts` column, which also counts the passes that never got the
 * payload open. See that helper for why the difference matters.
 */
export const RETRY_QUEUE_MAX_ATTEMPTS = dailyPassesWithin(RETRY_WINDOW_MS);

/**
 * How many drain passes a row parked as `sealed_payload_unreadable` keeps
 * being re-offered for, before the drain stops asking.
 *
 * Deliberately not the three days above, because the two faults have
 * different owners. A provider that refuses a send is telling us about
 * itself, and a fourth silent attempt buys nothing a human could act on. A
 * payload that will not open is telling us about *this deployment* — a
 * rotated or mis-set `SECRET_ENCRYPTION_KEY` — and whoever can put the key
 * back has to notice the fault first. Three daily passes is not that window;
 * a fortnight is roughly one person's holiday, which is the real unit here.
 *
 * The pass that reaches the bound is the row's last, and it writes the row off
 * the way every other finished write does: payload and all six auxiliary
 * columns cleared. Why that is the right end for a row nothing will offer again is
 * argued where it happens, at the park in `drainNotificationRetries` below.
 *
 * Counted in `recovery_attempts`. It used to
 * share `attempts` with the three-pass bound above, which is how a row that
 * waited a week for its key arrived at its first real send with its transient
 * budget already spent.
 */
export const UNREADABLE_RETRY_MAX_ATTEMPTS = dailyPassesWithin(14 * DAILY_TICK_INTERVAL_MS);

/**
 * The passes that actually reached, or tried to reach, a provider.
 *
 * `attempts` counts every pass that claimed the row — it is incremented once,
 * at the claim, so a worker that dies mid-send still spends one. Some of those
 * passes never got as far as a provider: the payload would not open and the
 * row was parked again, and each of those is counted a second time in
 * `recovery_attempts`. The difference is what the three-day transient bound is
 * about, and subtracting is what keeps a fortnight of recovery passes from
 * spending a budget they never used.
 *
 * **A pass that died between the claim and the park counts as a send**, since
 * only `attempts` moved. That is the conservative reading and it is deliberate:
 * nothing in the row can say whether the dead worker had reached SES or not, so
 * the tighter of the two budgets absorbs it.
 */
export function sendAttemptsOf(row: { attempts: number; recoveryAttempts: number }) {
  return row.attempts - row.recoveryAttempts;
}

/** Use the environment-configured SES provider by default; tests may inject a fake. */
export function notificationProviderForDb(provider?: NotificationProvider): NotificationProvider {
  return provider ?? notificationProviderFromEnvironment();
}

/**
 * When a failed send becomes eligible again.
 *
 * There used to be an exponential ladder here — 30s, doubling, capped at an
 * hour — and it described a system that does not exist. Nothing polls this
 * queue; the only thing that reads `next_attempt_at` is the daily
 * `/api/cron/reminders` pass, so every rung below a day rounded to the same
 * place and the ladder's only observable effect was to make the code look
 * more responsive than it is (OPS-6).
 *
 * What is real: a retry happens on the next daily pass. A provider that asks
 * for longer (SES/SNS `Retry-After`, a throttle telling us to come back in six
 * hours — or in three days) is still obeyed, by snapping forward to the first
 * pass at or after the delay it named, never by retrying sooner than it
 * allowed. `attempts` no longer participates: spacing successive attempts
 * further apart is meaningless when the floor between any two of them is
 * already a day, and pretending otherwise is what produced an eight-day tail.
 */
export function retryDueAt(delivery: Extract<NotificationDelivery, { status: "failed" }>) {
  const providerDelay = Math.max(0, delivery.retryAfterMs ?? 0);
  return nextDailyTickAtOrAfter(new Date(nowDate().getTime() + providerDelay));
}

/**
 * The key the queue's payload is sealed under, or `null` when none is set.
 *
 * `SECRET_ENCRYPTION_KEY` is `derived` in `config/env-registry.mjs` — every
 * real deployment gets one from `APP_SECRET_SEED`, and the unit and e2e
 * harnesses set fixed ones. So "no key" means an unconfigured local machine,
 * where nothing is reaching a provider to fail in the first place. It is
 * logged rather than thrown for the reason every other reader of this key
 * degrades: a mis-set key must not take the reminder cron down with it.
 */
export function queueSealingKey(where: "queue" | "drain"): SecretKey | null {
  const result = secretKeyFromEnvironment();
  if (result.status === "ok") return result.key;
  // Through `log()`, not `console.error`: only lines written this way are
  // buffered to CloudWatch, and only a `$.event` code can be counted by a
  // metric filter and alarmed on (`infra/lib/observability.ts`). This is the
  // one signal that says a deployment is dropping every retryable
  // notification, so stdout alone is not where it belongs.
  log("notification.queue_seal_unavailable", "error", {
    where,
    reason: result.status === "unset" ? "unset" : result.reason,
  });
  return null;
}

/**
 * Why a notification will never be sent. Codes, never sentences: these are
 * the `reason` field on `notification.send_abandoned`, and an operator reads
 * them off a log line to pick the next move.
 *
 * - `retries_exhausted` — still failing retryably when the three-day window ran out.
 * - `rejected` — a drain attempt failed and the provider said retrying would not help.
 * - `not_configured` — a drain attempt found no provider configured at all.
 * - `payload_unreadable` — the fortnight of unreadable parks is spent.
 * - `missing_payload` — a claimed row had no payload to send.
 * - `retry_subject_unbound` — a claimed row's binding no longer matched its payload.
 * - `no_shop` / `not_queueable` / `queue_seal_unavailable` / `queue_write_failed`
 *   — a retryable first failure that could not be put on the queue at all.
 */
type SendAbandonedReason =
  | "retries_exhausted"
  | "rejected"
  | "not_configured"
  | "payload_unreadable"
  | "missing_payload"
  | "retry_subject_unbound"
  | QueueRefusal
  | "queue_write_failed";

/**
 * The one line that says a notification is gone for good.
 *
 * A staffer is deliberately never shown these — see `RETRY_WINDOW_MS` — so
 * this line, and the alarm counting it, is the whole of the trace. Ids and
 * codes only (`LogContext`): the kind, the shop, the provider's error code,
 * never the address, the payload or a provider's free-text detail, which can
 * quote an address back. `kind` is absent where the payload could not be read,
 * because the queue keeps no plaintext copy of it.
 */
export function logSendAbandoned(context: {
  reason: SendAbandonedReason;
  shopId?: string;
  kind?: Notification["kind"];
  errorCode?: string | null;
  attempts?: number;
}): void {
  log("notification.send_abandoned", "error", context);
}

/**
 * Read a sealed payload back, or `null` when it cannot be opened.
 *
 * Three ways that happens, and none of them may be treated as "this row has
 * nothing in it": no key, the wrong key, and a tampered value — AES-GCM
 * authenticates, so a modified ciphertext fails to open rather than decrypting
 * to something that then gets sent. The caller parks the row loudly instead
 * (`sealed_payload_unreadable`), because throwing the notification away on a
 * key rotation is exactly the silent loss this whole queue exists to prevent —
 * and the drain re-offers a row parked under that code on each following pass
 * until its bound, so what is retained here is a recovery rather than a claim
 * that somebody will one day go and look.
 */
export function openQueuedPayload(sealed: string, key: SecretKey): Notification | null {
  const plaintext = openSecret(sealed, key);
  if (plaintext === null) return null;
  try {
    return JSON.parse(plaintext) as Notification;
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

/**
 * What a thrown send is recorded as: the error's class, never its message.
 * This becomes the queue row's `last_error` and the delivery
 * record's error, and a thrown message can quote the recipient's address or a
 * driver's bound parameters.
 */
export function thrownErrorDetail(error: unknown): string {
  return errorClassToken(error);
}

/**
 * The seat a queued retry is bound to: `bookingId` for a kind tracked per
 * booking, `seatId` for a kind that names its seat without being tracked.
 * Read by field, not by kind, so a seat-naming kind made queueable later is
 * bound without anyone remembering this list. The writer and the drain read
 * it through this one function, so a row is never written under one binding
 * and checked against another.
 */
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
  // Sealed before it reaches the column, never after. With no
  // key there is nowhere safe to put a payload carrying a capability URL, and
  // storing one in plaintext to preserve a retry would trade a working
  // credential at rest for a message that was going to be re-sendable by hand
  // anyway. `queueSealingKey` has already said so in the log.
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
      // Kept beside the sealed blob, not inside it: legal erasure sweeps on
      // these and cannot read through the seal. `subjectEmail`
      // is the person the message is *about* when that is not the person it is
      // addressed to — two kinds, and `kinds.test.ts` refuses a third that
      // forgets to say so.
      recipientEmail: "to" in input ? input.to : null,
      subjectEmail: notificationSubjectEmail(input),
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

/**
 * Queue a retryable first failure, and say so when it cannot be queued.
 *
 * The one shape `sendNotification` and `sendNotificationBatch` share, so the
 * two cannot drift on what a refused retry logs. A thrown insert is logged by
 * the error's *name* only: a driver's message can quote the bound parameters,
 * and those include the recipient's address.
 */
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
