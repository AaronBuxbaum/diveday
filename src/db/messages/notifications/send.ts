import { eq } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { notificationHeldBeforeSend } from "@/db/messages/send-holds";
import { shops } from "@/db/schema";
import {
  type Notification,
  type NotificationDelivery,
  type NotificationProvider,
  type NotificationSender,
  notificationSchema,
  notify,
  shopSenderOf,
} from "@/lib/messages/notifications";
import {
  currentSendActor,
  type SendActor,
  sentByFor,
} from "@/lib/messages/notifications/send-actor";
import { shopVoiceOf } from "@/lib/messages/notifications/shop-voice";
import { log } from "@/lib/platform/log";
import {
  type NotificationRetryPolicy,
  notificationProviderForDb,
  queueRetryOrLog,
  thrownErrorDetail,
} from "./queue";

/**
 * The shop's `Reply-To` and postal footer (ADR
 * 20260902-sender-standards-for-ses), read off the shop row. `undefined` for
 * a shop with neither on file, and for a shop id that matches no row.
 */
export async function shopSenderFor(
  db: DbExecutor,
  shopId: string,
): Promise<NotificationSender | undefined> {
  const [shop] = await db
    .select({
      inboundEmailToken: shops.inboundEmailToken,
      contactEmail: shops.contactEmail,
      contactEmailConfirmedAt: shops.contactEmailConfirmedAt,
      contactPhone: shops.contactPhone,
      addressStreet: shops.addressStreet,
      addressLocality: shops.addressLocality,
      addressRegion: shops.addressRegion,
      addressPostalCode: shops.addressPostalCode,
      addressCountry: shops.addressCountry,
      isDemo: shops.isDemo,
      logoUrl: shops.logoUrl,
      brandColor: shops.brandColor,
      nameFlaggedAt: shops.nameFlaggedAt,
      nameClearedAt: shops.nameClearedAt,
    })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  return shop ? shopSenderOf(shop) : undefined;
}

/**
 * Attach the shop's sender profile to a notification that names a shop and
 * does not already carry one. Resolved here, at the one place every
 * shop-scoped send passes through, rather than by each of the twenty
 * composers — a composer that forgot would silently ship a dead-letter
 * sender. A `cache` lets a fan-out (a deal blast, a retry drain) read each
 * shop once.
 */
export async function withShopSender(
  db: DbExecutor,
  notification: Notification,
  cache: Map<string, NotificationSender | undefined> = new Map(),
): Promise<Notification> {
  // Who sent it rides on `sender` without being a sender profile: set aside,
  // so a send that carries only that still gets the shop's profile, and put
  // back on whatever comes out.
  const sentByPersonId = notification.sender?.sentByPersonId;
  const input = sentByPersonId ? withoutSentBy(notification) : notification;
  const resolved = await withShopProfile(db, input, cache);
  return sentByPersonId
    ? { ...resolved, sender: { ...resolved.sender, sentByPersonId } }
    : resolved;
}

function withoutSentBy(notification: Notification): Notification {
  const { sentByPersonId: _, ...profile } = notification.sender ?? {};
  return Object.keys(profile).length > 0
    ? { ...notification, sender: profile }
    : { ...notification, sender: undefined };
}

/**
 * Stamp the staff member whose request is sending (`currentSendActor`) on mail
 * for their own shop, unless it already names one. Done before the first
 * attempt, so a queued retry still names them.
 */
function withSentBy(input: Notification, actor: SendActor | null): Notification {
  if (input.sender?.sentByPersonId) return input;
  const sentByPersonId = sentByFor(actor, input);
  return sentByPersonId ? { ...input, sender: { ...input.sender, sentByPersonId } } : input;
}

async function withShopProfile(
  db: DbExecutor,
  input: Notification,
  cache: Map<string, NotificationSender | undefined>,
): Promise<Notification> {
  if (!("shopId" in input)) return input;
  // A caller that brought its own sender profile cannot vouch for the shop's
  // name: whether it is held for review (issue #2450) is read from the shop
  // here, for every message that speaks in a shop's voice, so a path that
  // skipped the flag cannot send a flagged name through the From column.
  if (input.sender && shopVoiceOf(input) === null) return input;
  if (!cache.has(input.shopId)) cache.set(input.shopId, await shopSenderFor(db, input.shopId));
  const sender = cache.get(input.shopId);
  if (input.sender) {
    return sender?.nameUnderReview && !input.sender.nameUnderReview
      ? { ...input, sender: { ...input.sender, nameUnderReview: true } }
      : input;
  }
  return sender ? { ...input, sender } : input;
}

/** Send immediately and retain retryable failures for the next worker pass. */
export async function sendNotification(
  db: DbExecutor,
  notification: Notification,
  provider?: NotificationProvider,
  options?: { signal?: AbortSignal; retryPolicy?: NotificationRetryPolicy },
): Promise<NotificationDelivery> {
  const input = withSentBy(notification, await currentSendActor());
  // Checked here rather than left to `notify`'s own hard `parse` below. A
  // notification the schema refuses never reached a provider, so reporting it
  // as `provider_error` names the wrong thing — and, because that code is
  // retryable, it was also written into `notification_send_queue` to fail
  // identically on every drain until the attempt cap. Nothing about the payload
  // changes between attempts, so the only honest answer is a refusal.
  //
  // Field paths only, never values: the payload carries a diver's address and,
  // on a staff reply, the staffer's own words.
  const parsed = notificationSchema.safeParse(input);
  if (!parsed.success) {
    log("notification.invalid", "error", {
      kind: input.kind,
      issues: parsed.error.issues
        .map((issue) => issue.path.join("."))
        .slice(0, 5)
        .join(","),
    });
    return { status: "failed", retryable: false, errorCode: "invalid_notification" };
  }

  // **A rehearsal sends nothing to anyone** (ADR 20261012-rehearsal-departures).
  // Held here, at the one door every shop-scoped email passes through, before
  // the provider is asked, and reported as a non-retryable code so it is never
  // queued for a second try.
  const held = await notificationHeldBeforeSend(db, input);
  if (held) return held;

  let delivery: NotificationDelivery;
  try {
    // Left catching everything on purpose: `withShopSender` reads the database
    // and can still throw, and that genuinely is retryable.
    const addressed = await withShopSender(db, input);
    const resolved = notificationProviderForDb(provider);
    delivery = options?.signal
      ? await notify(addressed, resolved, { signal: options.signal })
      : await notify(addressed, resolved);
  } catch (error) {
    delivery = {
      status: "failed",
      retryable: true,
      errorCode: "provider_error",
      detail: thrownErrorDetail(error),
    };
  }
  if (delivery.status === "failed" && delivery.retryable) {
    if (options?.retryPolicy === "disabled") return { ...delivery, retryQueued: false };
    const queued = await queueRetryOrLog(db, input, delivery);
    return { ...delivery, retryQueued: queued };
  }
  return delivery;
}

/**
 * Send a known fan-out through the provider's batch endpoint when it has one
 * (`NotificationProvider.sendBatch` is optional; SES has none, so this falls
 * back to sending each notification individually). Batches are capped at 100
 * per request; each returned id remains aligned to its input.
 */
export async function sendNotificationBatch(
  db: AppDb,
  inputs: Notification[],
  provider?: NotificationProvider,
): Promise<NotificationDelivery[]> {
  const resolved = notificationProviderForDb(provider);
  const deliveries: NotificationDelivery[] = [];
  const senders = new Map<string, NotificationSender | undefined>();
  // One session read for the fan-out, not one per member.
  const actor = await currentSendActor();
  const stamped = inputs.map((input) => withSentBy(input, actor));
  for (let offset = 0; offset < stamped.length; offset += 100) {
    const batch = stamped.slice(offset, offset + 100);
    const results: (NotificationDelivery | undefined)[] = new Array(batch.length);

    // **Partition before the send, or one bad member costs ninety-nine good
    // ones a delivery cycle** (issue 1544). `notify` parses hard, so a single
    // member the schema refuses used to throw out of the whole chunk's try:
    // every member of that hundred was reported failed and written into
    // `notification_send_queue`, none of them having reached the provider at
    // all. A fan-out is exactly where one recipient's bad row must not be the
    // other ninety-nine's problem.
    //
    // Same refusal `sendNotification` gives one notification — non-retryable,
    // because nothing about the payload changes between attempts — and the same
    // discipline about what is logged: field paths only, never values, since
    // these payloads carry divers' addresses.
    const sendable: { index: number; input: Notification }[] = [];
    for (let index = 0; index < batch.length; index += 1) {
      const input = batch[index];
      const parsed = notificationSchema.safeParse(input);
      if (parsed.success) {
        // A member about a rehearsal is held, not sent (ADR
        // 20261012-rehearsal-departures); the rest of the fan-out goes on.
        const held = await notificationHeldBeforeSend(db, input);
        if (held) {
          results[index] = held;
          continue;
        }
        sendable.push({ index, input });
        continue;
      }
      log("notification.invalid", "error", {
        kind: input.kind,
        issues: parsed.error.issues
          .map((issue) => issue.path.join("."))
          .slice(0, 5)
          .join(","),
      });
      results[index] = { status: "failed", retryable: false, errorCode: "invalid_notification" };
    }

    if (sendable.length > 0) {
      let sent: NotificationDelivery[];
      try {
        // Still catching everything: `withShopSender` reads the database and
        // can throw, and that genuinely is retryable — the same reasoning
        // `sendNotification` states at its own try.
        const addressed: Notification[] = [];
        for (const { input } of sendable) addressed.push(await withShopSender(db, input, senders));
        if (resolved.sendBatch) {
          sent = await resolved.sendBatch(addressed);
        } else {
          sent = [];
          for (const input of addressed) sent.push(await notify(input, resolved));
        }
      } catch (error) {
        sent = sendable.map(() => ({
          status: "failed" as const,
          retryable: true,
          errorCode: "provider_error" as const,
          detail: thrownErrorDetail(error),
        }));
      }
      // `sendBatch` answers aligned to what it was *given*, which is now the
      // sendable subset — so each result goes back to the position its input
      // came from. Callers index this array against their own work list
      // (`trip-promos.ts`, `reminders.ts`, `recap.ts` all do), so a shifted
      // answer would credit one diver's delivery to another.
      for (let position = 0; position < sendable.length; position += 1) {
        results[sendable[position].index] = sent[position];
      }
    }

    for (let index = 0; index < batch.length; index += 1) {
      const delivery = results[index] ?? { status: "failed" as const, retryable: true };
      if (delivery.status === "failed" && delivery.retryable) {
        const queued = await queueRetryOrLog(db, batch[index], delivery);
        deliveries.push({ ...delivery, retryQueued: queued });
      } else {
        deliveries.push(delivery);
      }
    }
  }
  return deliveries;
}
