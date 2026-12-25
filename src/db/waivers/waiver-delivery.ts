import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import type { sendAndRecordNotification } from "@/db/messages/notifications";
import { optedOutPhones, stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import { unshownOrder } from "@/db/platform/query-helpers";
import type { NotificationDeliveryStatus } from "@/db/schema";
import { notificationDeliveries } from "@/db/schema";
import {
  type CourtesyProviders,
  deliveryAsStored,
  type NotificationProvider,
  notificationProviderSignal,
  sendCourtesyMessage,
  smsProviderFromEnvironment,
  smsRecipient,
  waiverLinkText,
} from "@/lib/messages/notifications";
import type { WaiverDeliveryChannel } from "@/lib/waivers/delivery-channels";

/** The one place that issues a waiver link and delivers it (transactions in `openWaiverInThread`, `openPersonRelease`). */

/** How the shop asked for the link; `link` attempts no delivery (the staffer hands it over). */
export type WaiverSendChannel = WaiverDeliveryChannel;

/** How the diver got (or did not get) the link; anything but `sent` shows staff the fallback. */
export type WaiverDelivery =
  | "sent"
  | "no_email"
  /** Asked to text, but the record carries no internationally dialable number. */
  | "no_phone"
  /** No `APP_HOST`, so there is no origin to build the link on — nothing was attempted. */
  | "no_app_origin"
  | "unconfigured"
  | "test_recipient"
  | "failed"
  /** The `link` channel: issued on purpose with nothing sent, so staff can pass it on. */
  | "link_only"
  /** `link` on a seat is refused: a seat's release is its holder's thread link, sent only to the contact on file. */
  | "thread_only"
  /** A minor's seat whose address the lead typed: nothing sent, as that address cannot prove a guardian. */
  | "guardian_needed"
  /** Copy link on a minor's seatless release before the desk confirmed a guardian: nothing minted. */
  | "guardian_check";

/** The shop's text senders, injectable for tests; WhatsApp-over-SMS stays in `sendCourtesyMessage`. */
async function waiverTextProviders(db: DbExecutor, shopId: string): Promise<CourtesyProviders> {
  const senders = await whatsAppProvidersForShops(db, [shopId]);
  return {
    sms: stopListedSmsProvider(db, smsProviderFromEnvironment()),
    whatsapp: senders.get(shopId) ?? null,
  };
}

/** The shop can send a text at all: its own WhatsApp, or platform SMS. */
function shopCanText(providers: CourtesyProviders): boolean {
  return Boolean(providers.whatsapp) || providers.sms.configured !== false;
}

/** A number on file, a shop that can text, and not on the STOP list (WhatsApp too). */
export async function canTextNumber(
  db: DbExecutor,
  shopId: string,
  phone: string | null,
  injected?: CourtesyProviders,
): Promise<boolean> {
  const to = smsRecipient(phone);
  if (!to) return false;
  const providers = injected ?? (await waiverTextProviders(db, shopId));
  if (!shopCanText(providers)) return false;
  return !((await providers.sms.isStopListed?.(to)) ?? false);
}

/** Seats a text can reach, by `canTextNumber`'s rule, in one STOP-list read. */
export async function textableSeats(
  db: DbExecutor,
  shopId: string,
  seats: ReadonlyArray<{ bookingId: string; phone: string | null }>,
): Promise<Set<string>> {
  const numbered = seats.flatMap(({ bookingId, phone }) => {
    const to = smsRecipient(phone);
    return to ? [{ bookingId, to }] : [];
  });
  if (numbered.length === 0) return new Set();
  if (!shopCanText(await waiverTextProviders(db, shopId))) return new Set();
  const stopped = await optedOutPhones(
    db,
    numbered.map(({ to }) => to),
  );
  const failed = await seatsWhoseTextFailed(
    db,
    shopId,
    numbered.map(({ bookingId }) => bookingId),
  );
  return new Set(
    numbered
      .filter(({ to, bookingId }) => !stopped.has(to) && !failed.has(bookingId))
      .map(({ bookingId }) => bookingId),
  );
}

/** Seats whose newest `seat_text` the carrier reported failed. */
async function seatsWhoseTextFailed(
  db: DbExecutor,
  shopId: string,
  bookingIds: readonly string[],
): Promise<Set<string>> {
  const rows = await db
    .select({
      bookingId: notificationDeliveries.bookingId,
      providerStatus: notificationDeliveries.providerStatus,
    })
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.shopId, shopId),
        eq(notificationDeliveries.kind, "seat_text"),
        inArray(notificationDeliveries.bookingId, [...bookingIds]),
      ),
    )
    .orderBy(
      ...unshownOrder(asc(notificationDeliveries.attemptedAt), asc(notificationDeliveries.id)),
    );
  const latest = new Map<string, string | null>();
  for (const row of rows) latest.set(row.bookingId, row.providerStatus);
  return new Set([...latest].filter(([, status]) => status === "failed").map(([id]) => id));
}

/** Text the link over the shop's WhatsApp if connected, else SMS; never both. */
export async function textWaiverLink(
  db: DbExecutor,
  input: {
    shopId: string;
    phone: string | null;
    shopName: string;
    tripTitle?: string;
    locale: string;
    completionUrl: string;
    providers?: CourtesyProviders;
    /** The course-forms text rather than the release's (ADR 20261008-course-forms). */
    courseForms?: boolean;
  },
): Promise<{ delivery: WaiverDelivery; providerMessageId?: string }> {
  const to = smsRecipient(input.phone);
  if (!to) return { delivery: "no_phone" };
  const providers = input.providers ?? (await waiverTextProviders(db, input.shopId));
  const { delivery } = await sendCourtesyMessage(
    {
      to,
      shopName: input.shopName,
      body: waiverLinkText(input),
      locale: input.locale,
    },
    providers,
    { signal: notificationProviderSignal() },
  );
  if (delivery.status === "sent") {
    return { delivery: "sent", providerMessageId: delivery.providerMessageId };
  }
  return { delivery: delivery.status === "not_configured" ? "unconfigured" : "failed" };
}

/** A copied link records `sent`: the columns answer "does the diver have a live link", and null would read as failed. */
export function recordedDeliveryStatus(delivery: WaiverDelivery): NotificationDeliveryStatus {
  if (delivery === "sent" || delivery === "link_only") return "sent";
  if (delivery === "unconfigured") return "not_configured";
  return "failed";
}

/** A seat's counter queue: its shop, its departure and the seat its party is led from. */
export type SeatCounter = { shopSlug: string; tripId: string; leadBookingId: string };

export type IssueAndDeliverWaiverResult =
  | {
      ok: true;
      bookingId: string;
      diverName: string;
      /** The link to hand over when not `sent`; null for a seat, whose thread link never comes back to staff. */
      token: string | null;
      /** The student's forms page path when the release is signed and the course forms are not (ADR 20261008-course-forms). */
      path?: string;
      delivery: WaiverDelivery;
      /** A text can reach this seat; false for a minor whose address the lead typed. */
      textable?: boolean;
      /** Where an untextable seat signs: its departure's counter queue, under its party lead. */
      counter?: SeatCounter;
    }
  | {
      ok: false;
      bookingId: string;
      /** Best-effort name for the notice; null only when the booking is gone. */
      diverName: string | null;
      reason: "already_completed" | "error";
    };

export type PersonWaiverResult =
  | (Omit<Extract<IssueAndDeliverWaiverResult, { ok: true }>, "bookingId" | "token"> & {
      bookingId: null;
      /** Copy link's counter link only; the week-long release link never comes back to staff. */
      token: string | null;
    })
  | (Omit<Extract<IssueAndDeliverWaiverResult, { ok: false }>, "bookingId"> & { bookingId: null });

/** Which channel to hand the link over on, plus test seams for the text one. */
export type WaiverDeliveryOptions = {
  /** Defaults to `email`. */
  channel?: WaiverSendChannel;
  /** Injected text senders, so a test never needs AWS or Meta credentials. */
  textProviders?: CourtesyProviders;
  /** Provider seam for booking-bound confirmation and waiver emails. */
  provider?: NotificationProvider;
  /** The instant to issue against, so a caller's "is this URL stale?" and the issue agree. Defaults to the clock. */
  now?: Date;
  /** The staffer asking; Copy link on a seatless release refuses without one, since the URL signs as the diver. */
  actorPersonId?: string | null;
  /** The desk confirmed a guardian is at the counter to co-sign a minor's seatless release. */
  guardianPresent?: boolean;
  /** Identity read before a booking-bound send; stale assignments are refused. */
  expectedPersonId?: string;
  expectedTripId?: string;
};

/** What an email send came to, in the words a waiver send reports. */
export function emailDelivery(
  delivery: Awaited<ReturnType<typeof sendAndRecordNotification>>,
): WaiverDelivery {
  const result = deliveryAsStored(delivery);
  if (result.status === "sent") return "sent";
  if (result.status === "not_configured") return "unconfigured";
  return result.errorCode === "invalid_test_recipient" ? "test_recipient" : "failed";
}
