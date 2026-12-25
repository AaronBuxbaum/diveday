// file-length-ok: over the limit when the rule was set
import { and, asc, eq, getViewSelectedFields, inArray } from "drizzle-orm";
import { mintCapability } from "@/db/accounts/capabilities";
import {
  withErasureCoordinatedBookingSend,
  withErasureCoordinatedPersonSend,
} from "@/db/boarding/erasure-coordinated-send";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { bookingAddress, bookingRecipient } from "@/db/bookings/booking-address";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import {
  retryBookingConfirmation,
  sendAndRecordNotification,
  sendClaimedSeatConfirmation,
} from "@/db/messages/notifications";
import { optedOutPhones, stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import { recordDiverActivity } from "@/db/platform/operations";
import { isTransactionExecutor, unshownOrder } from "@/db/platform/query-helpers";
import {
  bookings,
  capabilities,
  includingDeleted,
  includingRemoved,
  notificationDeliveries,
  people,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { getCourseFormsForBooking } from "@/db/training/course-forms";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  courseFormsLinkPath,
  readinessWaiverLinkPath,
  seatAddressIsLeadTyped,
} from "@/lib/bookings/booking-capabilities";
import {
  type CourtesyProviders,
  type NotificationProvider,
  notificationProviderSignal,
  publicAppUrl,
  recipientLocale,
  sendCourtesyMessage,
  smsProviderFromEnvironment,
  smsRecipient,
  waiverLinkText,
} from "@/lib/messages/notifications";
import { guardianSignatureRequired, signingDate } from "@/lib/people/guardian";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { endOfLocalDay } from "@/lib/time/zoned";
import { joinWaiverOwed } from "./join-waiver-owed";
import { personContactLeadTyped, seatMinorDeclared } from "./waiver-signing";
import {
  hasLivePersonWaiverRequest,
  openWaiverInThread,
  recordWaiverDelivery,
  staleWaiverRecordForToken,
} from "./waivers";
import { openPersonRelease } from "./waivers-requests";

/** The one place that issues a waiver link and delivers it (transactions in `openWaiverInThread`, `openPersonRelease`). */

/** How the shop asked for the link; `link` attempts no delivery (the staffer hands it over). */
export type WaiverSendChannel = "email" | "sms" | "link";

/** How the diver got (or did not get) the link; anything but `sent` shows staff the fallback. */
type WaiverDelivery =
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
async function canTextNumber(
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
async function textWaiverLink(
  db: DbExecutor,
  input: {
    shopId: string;
    phone: string | null;
    shopName: string;
    tripTitle?: string;
    locale: string;
    completionUrl: string;
    providers?: CourtesyProviders;
    signal?: AbortSignal;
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
    { signal: input.signal ?? notificationProviderSignal() },
  );
  if (delivery.status === "sent") {
    return { delivery: "sent", providerMessageId: delivery.providerMessageId };
  }
  return { delivery: delivery.status === "not_configured" ? "unconfigured" : "failed" };
}

/** A copied link records `sent`: the columns answer "does the diver have a live link", and null would read as failed. */
function recordedDeliveryStatus(delivery: WaiverDelivery): "sent" | "failed" | "not_configured" {
  if (delivery === "sent" || delivery === "link_only") return "sent";
  if (delivery === "unconfigured") return "not_configured";
  return "failed";
}

/** A seat's counter queue: its shop, its departure and the seat its party is led from. */
type SeatCounter = { shopSlug: string; tripId: string; leadBookingId: string };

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

/**
 * Release signed, course forms not (ADR 20261008-course-forms): hand over the forms-only link on the asked
 * channel. Null when none is owed, the seat is held, or no link can be carried.
 */
async function deliverCourseFormsLink(
  db: DbExecutor,
  ctx: {
    person: typeof peopleWithRemoved.$inferSelect;
    trip: typeof tripsWithDeleted.$inferSelect;
    shop: typeof shops.$inferSelect;
    seat: { contactTypedByLeadAt: Date | null; claimedAt: Date | null };
  },
  bookingId: string,
  options: WaiverDeliveryOptions,
  expectedTripId: string,
): Promise<IssueAndDeliverWaiverResult | null> {
  const shopId = ctx.shop.id;
  const forms = await getCourseFormsForBooking(db, shopId, bookingId);
  if (!forms || forms.outstanding.length === 0 || forms.enrollment.identityHeld) return null;
  // A lead-typed minor's address cannot prove a guardian: no mailed or texted forms link; a copied one stays.
  if (
    !ctx.trip.isRehearsal &&
    (options.channel ?? "email") !== "link" &&
    seatAddressIsLeadTyped(ctx.seat)
  ) {
    return {
      ok: true,
      bookingId,
      diverName: ctx.person.fullName,
      token: null,
      delivery: "guardian_needed",
      textable: false,
    };
  }
  // A forms-only link, never the readiness link, which would open the whole trip prep (security review).
  const issued = await issueBookingCapability(db, {
    shopId,
    bookingId,
    purpose: "course_forms",
    expectedPersonId: ctx.person.id,
    expectedTripId,
    now: options.now,
  });
  if (!issued) return null;
  const path = courseFormsLinkPath(issued.token);
  const origin = publicAppUrl();
  const url = origin ? new URL(path, `${origin}/`).toString() : null;
  // A rehearsal sends nothing (ADR 20261012-rehearsal-departures): the link is
  // still issued, for the staffer to hand over in person.
  const channel = ctx.trip.isRehearsal ? "link" : (options.channel ?? "email");
  const locale = recipientLocale(ctx.person.locale, ctx.shop.defaultLocale);
  let delivery: WaiverDelivery = "no_app_origin";
  if (!url) {
    delivery = "no_app_origin";
  } else if (channel === "link") {
    delivery = "link_only";
  } else if (channel === "sms") {
    delivery = (
      await textWaiverLink(db, {
        shopId,
        phone: ctx.person.phone,
        shopName: ctx.shop.name,
        tripTitle: ctx.trip.title,
        locale,
        completionUrl: url,
        providers: options.textProviders,
        courseForms: true,
        signal: notificationProviderSignal(),
      })
    ).delivery;
  } else if (!ctx.person.email) {
    delivery = "no_email";
  } else {
    const result = await sendAndRecordNotification(
      db,
      {
        kind: "readiness_link",
        purpose: "course_forms",
        bookingId,
        shopId,
        to: ctx.person.email,
        locale,
        diverName: ctx.person.fullName,
        shopName: ctx.shop.name,
        tripTitle: ctx.trip.title,
        readinessUrl: url,
        expiresAt: issued.expiresAt,
        timezone: ctx.shop.timezone,
      },
      { provider: options.provider, signal: notificationProviderSignal() },
    );
    delivery = emailDelivery(result);
  }
  return {
    ok: true,
    bookingId,
    diverName: ctx.person.fullName,
    token: issued.token,
    path,
    delivery,
  };
}

/** What an email send came to, in the words a waiver send reports. */
function emailDelivery(
  result: Awaited<ReturnType<typeof sendAndRecordNotification>>,
): WaiverDelivery {
  if (result.status === "sent") return "sent";
  if (result.status === "not_configured") return "unconfigured";
  return result.errorCode === "invalid_test_recipient" ? "test_recipient" : "failed";
}

/**
 * Send a seat's release as the holder's thread link `/ready/<token>/waiver` (ADR 20261105-waiver-folds-into-the-thread).
 * That capability pays and cancels, so it goes only to the contact on file and never back to the caller.
 * A minor's seat whose address the lead typed gets nothing (`seatAddressIsLeadTyped`). Null when refused.
 */
async function deliverThreadLink(
  tx: DbExecutor,
  input: {
    ctx: {
      person: typeof peopleWithRemoved.$inferSelect;
      trip: typeof tripsWithDeleted.$inferSelect;
      shop: typeof shops.$inferSelect;
      seat: {
        contactTypedByLeadAt: Date | null;
        claimedAt: Date | null;
      };
    };
    bookingId: string;
    waiverRecordId: string;
    expectedPersonId: string;
    expectedTripId: string;
    options: WaiverDeliveryOptions;
  },
): Promise<WaiverDelivery | null> {
  const { ctx, options } = input;
  const shopId = ctx.shop.id;
  // A rehearsal sends nothing (ADR 20261012-rehearsal-departures); a seat's link is never copied.
  const channel = ctx.trip.isRehearsal ? "link" : (options.channel ?? "email");
  if (channel === "link") return "thread_only";
  if (seatAddressIsLeadTyped(ctx.seat)) return "guardian_needed";
  const origin = publicAppUrl();
  const locale = recipientLocale(ctx.person.locale, ctx.shop.defaultLocale);
  const record = async (delivery: WaiverDelivery, providerMessageId?: string) => {
    await recordWaiverDelivery(tx, {
      shopId,
      waiverRecordId: input.waiverRecordId,
      channel,
      delivery: { status: recordedDeliveryStatus(delivery), providerMessageId },
      now: options.now,
    });
    return delivery;
  };
  if (!origin) return record("no_app_origin");
  if (channel === "sms" && !smsRecipient(ctx.person.phone)) return record("no_phone");
  const email = ctx.person.email;
  if (channel === "email" && !email) return record("no_email");
  const issued = await issueBookingCapability(tx, {
    shopId,
    bookingId: input.bookingId,
    purpose: "readiness",
    expectedPersonId: input.expectedPersonId,
    expectedTripId: input.expectedTripId,
    now: options.now,
    delivered: true,
  });
  if (!issued) return null;
  const url = new URL(readinessWaiverLinkPath(issued.token), `${origin}/`).toString();
  if (channel === "sms") {
    const texted = await textWaiverLink(tx, {
      shopId,
      phone: ctx.person.phone,
      shopName: ctx.shop.name,
      tripTitle: ctx.trip.title,
      locale,
      completionUrl: url,
      providers: options.textProviders,
      signal: notificationProviderSignal(),
    });
    return record(texted.delivery, texted.providerMessageId);
  }
  if (!email) return record("no_email");
  const mailed = await sendAndRecordNotification(
    tx,
    {
      kind: "waiver_request",
      waiverRecordId: input.waiverRecordId,
      bookingId: input.bookingId,
      shopId,
      to: email,
      locale,
      diverName: ctx.person.fullName,
      shopName: ctx.shop.name,
      tripTitle: ctx.trip.title,
      completionUrl: url,
      expiresAt: issued.expiresAt,
      timezone: ctx.shop.timezone,
    },
    { provider: options.provider, signal: notificationProviderSignal() },
  );
  return record(
    emailDelivery(mailed),
    mailed.status === "sent" ? mailed.providerMessageId : undefined,
  );
}

/** Hand a seat's release over (`openWaiverInThread`, `deliverThreadLink`), or its forms link once signed; best-effort. */
export async function issueAndDeliverWaiver(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  options: WaiverDeliveryOptions = {},
): Promise<IssueAndDeliverWaiverResult> {
  const [observed] = await db
    .select({ person: bookingRecipient(peopleWithRemoved), trip: tripsWithDeleted, shop: shops })
    .from(bookings)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, bookings.personId),
        eq(peopleWithRemoved.shopId, bookings.shopId),
      ),
    )
    .innerJoin(
      includingDeleted(tripsWithDeleted),
      and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, bookings.shopId)),
    )
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatNotCancelled))
    .limit(1);
  if (!observed || (options.expectedPersonId && observed.person.id !== options.expectedPersonId)) {
    return { ok: false, bookingId, diverName: null, reason: "error" };
  }

  const fenced = await withErasureCoordinatedBookingSend<IssueAndDeliverWaiverResult | null>(
    db,
    {
      shopId,
      bookingId,
      expectedPersonId: observed.person.id,
      expectedTripId: options.expectedTripId ?? observed.trip.id,
      expectedEmail: observed.person.email,
      expectedPhone: observed.person.phone,
    },
    async (tx) => {
      const [ctx] = await tx
        .select({
          person: bookingRecipient(peopleWithRemoved),
          trip: tripsWithDeleted,
          shop: shops,
          seat: {
            contactTypedByLeadAt: bookings.contactTypedByLeadAt,
            claimedAt: bookings.claimedAt,
            partyLeadBookingId: bookings.partyLeadBookingId,
          },
        })
        .from(bookings)
        .innerJoin(
          includingRemoved(peopleWithRemoved),
          and(
            eq(peopleWithRemoved.id, bookings.personId),
            eq(peopleWithRemoved.shopId, bookings.shopId),
          ),
        )
        .innerJoin(
          includingDeleted(tripsWithDeleted),
          and(
            eq(tripsWithDeleted.id, bookings.tripId),
            eq(tripsWithDeleted.shopId, bookings.shopId),
          ),
        )
        .innerJoin(shops, eq(shops.id, bookings.shopId))
        .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatNotCancelled))
        .limit(1);
      if (!ctx) return null;

      const expectedPersonId = options.expectedPersonId ?? observed.person.id;
      const expectedTripId = options.expectedTripId ?? observed.trip.id;
      // A live record is kept, so an earlier link and its draft survive this send.
      const opened = await openWaiverInThread(tx, {
        shopId,
        bookingId,
        expectedPersonId,
        expectedTripId,
        actorPersonId: options.actorPersonId ?? null,
        now: options.now,
      });
      if (!opened.ok && opened.reason === "already_completed") {
        // Signed: hand over the course's forms instead of reporting nothing.
        const forms = await deliverCourseFormsLink(tx, ctx, bookingId, options, observed.trip.id);
        if (forms) return forms;
      }
      if (!opened.ok) {
        return {
          ok: false,
          bookingId,
          diverName: ctx.person.fullName,
          reason: opened.reason === "already_completed" ? "already_completed" : "error",
        };
      }
      const delivered = await deliverThreadLink(tx, {
        ctx,
        bookingId,
        waiverRecordId: opened.recordId,
        expectedPersonId,
        expectedTripId,
        options,
      });
      if (!delivered) return null;
      const textable =
        delivered !== "guardian_needed" &&
        (await canTextNumber(tx, shopId, ctx.person.phone, options.textProviders));
      return {
        ok: true,
        bookingId,
        diverName: ctx.person.fullName,
        token: null,
        delivery: delivered,
        textable,
        // A seat no text can reach signs at the counter, on its party's queue.
        ...(textable
          ? {}
          : {
              counter: {
                shopSlug: ctx.shop.slug,
                tripId: ctx.trip.id,
                leadBookingId: ctx.seat.partyLeadBookingId ?? bookingId,
              },
            }),
      };
    },
  );
  return fenced ?? { ok: false, bookingId, diverName: null, reason: "error" };
}

/**
 * The same for a diver with no booking: one release kept open across sends. Copy link mints a counter link
 * (`waiver_link`, to the end of the shop's day); email and text mint a week-long `release_link` that never comes
 * back. A send never closes a link already out (ux-over-hardening); one reaching nobody withdraws only itself.
 */
// length-ok: over the limit when the rule was set
export async function issueAndDeliverPersonWaiver(
  db: AppDb,
  shopId: string,
  personId: string,
  options: WaiverDeliveryOptions = {},
): Promise<PersonWaiverResult> {
  const [observed] = await db
    .select({ person: getViewSelectedFields(people), shop: shops })
    .from(people)
    .innerJoin(shops, eq(shops.id, people.shopId))
    .where(and(eq(people.id, personId), eq(people.shopId, shopId)))
    .limit(1);
  if (!observed) return { ok: false, bookingId: null, diverName: null, reason: "error" };
  const fenced = await withErasureCoordinatedPersonSend(
    db,
    {
      shopId,
      personId,
      expectedEmail: observed.person.email,
      expectedPhone: observed.person.phone,
    },
    async (tx) => {
      const [ctx] = await tx
        .select({ person: getViewSelectedFields(people), shop: shops })
        .from(people)
        .innerJoin(shops, eq(shops.id, people.shopId))
        .where(and(eq(people.id, personId), eq(people.shopId, shopId)))
        .limit(1);
      if (!ctx) return null;
      const { actorPersonId = null, now, channel = "email" } = options;
      const outcome = await openPersonRelease(tx, { shopId, personId, actorPersonId, now });
      if (!outcome.ok) {
        return {
          ok: false as const,
          bookingId: null,
          diverName: ctx.person.fullName,
          reason:
            outcome.reason === "already_completed"
              ? ("already_completed" as const)
              : ("error" as const),
        };
      }
      const linkCopiedBy = channel === "link" ? actorPersonId : null;
      if (channel === "link" && !linkCopiedBy) {
        return {
          ok: false as const,
          bookingId: null,
          diverName: ctx.person.fullName,
          reason: "error" as const,
        };
      }
      // A minor's release, by the date of birth on file or "Under 18" on any
      // live seat: signed, it covers every seat they hold.
      const minor = guardianSignatureRequired(
        ctx.person.dateOfBirth,
        signingDate(options.now ?? nowDate(), ctx.shop.timezone),
        await seatMinorDeclared(
          tx,
          { shopId, personId, bookingId: null },
          options.now ?? nowDate(),
        ),
      );
      // Copy link asks the desk about a guardian before anything is minted.
      if (channel === "link" && minor && options.guardianPresent !== true) {
        return {
          ok: true as const,
          bookingId: null,
          diverName: ctx.person.fullName,
          token: null,
          delivery: "guardian_check" as const,
        };
      }
      // A minor whose contact the party's lead may have typed gets no mailed
      // link: that address cannot prove a guardian.
      if (channel !== "link" && minor && (await personContactLeadTyped(tx, shopId, personId))) {
        return {
          ok: true as const,
          bookingId: null,
          diverName: ctx.person.fullName,
          token: null,
          delivery: "guardian_needed" as const,
        };
      }
      const origin = publicAppUrl();
      // A counter link lasts to the end of the shop's day.
      const mint = (purpose: "waiver_link" | "release_link") =>
        mintCapability(tx, {
          purpose,
          shopId,
          subjectId: outcome.recordId,
          now: options.now,
          ...(purpose === "waiver_link"
            ? { expiresAt: endOfLocalDay(options.now ?? nowDate(), ctx.shop.timezone) }
            : {}),
        });
      const urlFor = (raw: string) => new URL(`/waivers/${raw}`, `${origin}/`).toString();
      let token: string | null = null;
      let delivery: WaiverDelivery;
      let providerMessageId: string | undefined;
      let minted: { id: string } | null = null;
      if (linkCopiedBy) {
        // Who took the counter link goes on the diver's trail in the same transaction: no trail line, no link.
        const link = await mint("waiver_link");
        const recorded = await recordDiverActivity(tx, {
          shopId,
          personId,
          actorPersonId: linkCopiedBy,
          code: "waiver_link_copied",
          waiverRecordId: outcome.recordId,
        });
        if (!recorded) throw new CopyLinkNotRecorded();
        if (minor) {
          // The desk's word, naming this very link: signing asks for it.
          const confirmed = await recordDiverActivity(tx, {
            shopId,
            personId,
            actorPersonId: linkCopiedBy,
            code: "waiver_counter_guardian_confirmed",
            waiverRecordId: outcome.recordId,
            linkId: link.id,
          });
          if (!confirmed) throw new CopyLinkNotRecorded();
        }
        token = link.token;
        delivery = origin ? "link_only" : "no_app_origin";
      } else if (!origin) {
        delivery = "no_app_origin";
      } else if (channel === "sms") {
        if (!smsRecipient(ctx.person.phone)) {
          delivery = "no_phone";
        } else {
          const link = await mint("release_link");
          minted = link;
          const result = await textWaiverLink(tx, {
            shopId,
            phone: ctx.person.phone,
            shopName: ctx.shop.name,
            locale: recipientLocale(ctx.person.locale, ctx.shop.defaultLocale),
            completionUrl: urlFor(link.token),
            providers: options.textProviders,
            signal: notificationProviderSignal(),
          });
          delivery = result.delivery;
          providerMessageId = result.providerMessageId;
        }
      } else if (!ctx.person.email) {
        delivery = "no_email";
      } else {
        const link = await mint("release_link");
        minted = link;
        if (!link.expiresAt) throw new Error("release_link minted without an expiry");
        const result = await sendAndRecordNotification(
          tx,
          {
            kind: "waiver_request",
            waiverRecordId: outcome.recordId,
            shopId,
            to: ctx.person.email,
            locale: recipientLocale(ctx.person.locale, ctx.shop.defaultLocale),
            diverName: ctx.person.fullName,
            shopName: ctx.shop.name,
            completionUrl: urlFor(link.token),
            expiresAt: link.expiresAt,
            timezone: ctx.shop.timezone,
          },
          { provider: options.provider, signal: notificationProviderSignal() },
        );
        providerMessageId = result.status === "sent" ? result.providerMessageId : undefined;
        delivery = emailDelivery(result);
      }
      // A minted link that reached nobody is withdrawn, or it would block the diver's own rescue.
      if (minted && delivery !== "sent") {
        await tx
          .update(capabilities)
          .set({ revokedAt: options.now ?? nowDate() })
          .where(eq(capabilities.id, minted.id));
      }
      await recordWaiverDelivery(tx, {
        shopId,
        waiverRecordId: outcome.recordId,
        channel,
        delivery: { status: recordedDeliveryStatus(delivery), providerMessageId },
        now: options.now,
      });
      return {
        ok: true as const,
        bookingId: null,
        diverName: ctx.person.fullName,
        token,
        delivery,
      };
    },
  );
  return (
    fenced ?? { ok: false, bookingId: null, diverName: observed.person.fullName, reason: "error" }
  );
}

class CopyLinkNotRecorded extends Error {}

/**
 * Send a waiver on join only when readiness says `waiver_not_sent` or `waiver_lapsed`. Idempotent: a retry
 * sees `waiver_pending`. A lead-typed minor's seat gets nothing (`deliverThreadLink`). Null when nothing sent.
 */
export async function issueWaiverOnJoin(
  db: AppDb,
  shopId: string,
  bookingId: string,
  identity: { expectedPersonId?: string; expectedTripId?: string } = {},
): Promise<IssueAndDeliverWaiverResult | null> {
  if (!(await joinWaiverOwed(db, shopId, bookingId))) return null;
  return issueAndDeliverWaiver(db, shopId, bookingId, identity);
}

/** The seat's release for the confirmation's Sign step; no link, since the confirmation's readiness link carries it. */
export type JoinSignStep = {
  waiverRecordId: string;
  personId: string;
  tripId: string;
};

/**
 * One booking, one email, one link: open the booker's release for the confirmation to carry. Null when none is
 * owed or no origin; the caller falls back to `issueWaiverOnJoin`.
 */
export async function openJoinSignStep(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  now: Date = nowDate(),
): Promise<JoinSignStep | null> {
  if (!publicAppUrl()) return null;
  const [observed] = await db
    .select({
      personId: bookings.personId,
      tripId: bookings.tripId,
      email: bookingAddress(peopleWithRemoved),
    })
    .from(bookings)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, bookings.personId),
        eq(peopleWithRemoved.shopId, bookings.shopId),
      ),
    )
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId), seatNotCancelled))
    .limit(1);
  if (!observed) return null;
  const open = async (tx: DbExecutor) => {
    if (!(await joinWaiverOwed(tx, shopId, bookingId))) return null;
    return openSignStep(tx, { shopId, bookingId, ...observed, now });
  };
  if (isTransactionExecutor(db)) return open(db);
  return withErasureCoordinatedBookingSend(
    db,
    {
      shopId,
      bookingId,
      expectedPersonId: observed.personId,
      expectedTripId: observed.tripId,
      expectedEmail: observed.email,
    },
    open,
  );
}

async function openSignStep(
  db: DbExecutor,
  input: { shopId: string; bookingId: string; personId: string; tripId: string; now?: Date },
): Promise<JoinSignStep | null> {
  const outcome = await openWaiverInThread(db, {
    shopId: input.shopId,
    bookingId: input.bookingId,
    expectedPersonId: input.personId,
    expectedTripId: input.tripId,
    actorPersonId: null,
    now: input.now,
  });
  if (!outcome.ok) return null;
  return { waiverRecordId: outcome.recordId, personId: input.personId, tripId: input.tripId };
}

/** After the confirmation: record the emailed step, or send the waiver alone on the same record. */
export async function settleJoinWaiverDelivery(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    step: JoinSignStep;
    confirmationSent: boolean;
    /** The confirmation's channel; email when both went. */
    channel?: "email" | "sms";
    /** The confirmation's provider id, so its bounce flips the waiver too (`applyProviderEmailEvent`). */
    confirmationProviderMessageId?: string;
    now?: Date;
  },
): Promise<IssueAndDeliverWaiverResult | null> {
  if (!input.confirmationSent) {
    return issueAndDeliverWaiver(db, input.shopId, input.bookingId, {
      now: input.now,
      expectedPersonId: input.step.personId,
      expectedTripId: input.step.tripId,
    });
  }
  const recordDelivery = async (tx: DbExecutor) => {
    const [record] = await tx
      .select({ id: waiverRecords.id })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.id, input.step.waiverRecordId),
          eq(waiverRecords.shopId, input.shopId),
          eq(waiverRecords.bookingId, input.bookingId),
          eq(waiverRecords.personId, input.step.personId),
        ),
      )
      .limit(1);
    if (!record) return;
    await recordWaiverDelivery(tx, {
      shopId: input.shopId,
      waiverRecordId: input.step.waiverRecordId,
      // mutation-ok: channel is "email", "sms" or undefined, never an empty string, so ?? and || agree
      channel: input.channel ?? "email",
      delivery: { status: "sent", providerMessageId: input.confirmationProviderMessageId },
      now: input.now,
    });
  };
  await withErasureCoordinatedBookingSend(
    db,
    {
      shopId: input.shopId,
      bookingId: input.bookingId,
      expectedPersonId: input.step.personId,
      expectedTripId: input.step.tripId,
    },
    recordDelivery,
  );
  return null;
}

/** The Sign step a re-sent confirmation carries, or null when none is owed, the seat is held, or no origin. */
async function signStepForResend(
  db: AppDb,
  shopId: string,
  bookingId: string,
): Promise<JoinSignStep | null> {
  if (!publicAppUrl()) return null;
  const readiness = await getBookingReadiness(db, shopId, bookingId);
  const owed = readiness?.blockers.some(
    (blocker) =>
      blocker.code === "waiver_not_sent" ||
      blocker.code === "waiver_lapsed" ||
      blocker.code === "waiver_runs_out" ||
      blocker.code === "waiver_pending",
  );
  if (!owed) return null;
  const [seat] = await db
    .select({
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      personId: bookings.personId,
      tripId: bookings.tripId,
    })
    .from(bookings)
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!seat || seat.identityUnconfirmedAt) return null;
  return openSignStep(db, { shopId, bookingId, personId: seat.personId, tripId: seat.tripId });
}

/** Re-send a confirmation with its waiver step; the waiver's delivery shares the message id so bounces reach both. */
export async function resendConfirmationWithWaiver(
  db: AppDb,
  shopId: string,
  bookingId: string,
  provider?: NotificationProvider,
) {
  const step = await signStepForResend(db, shopId, bookingId).catch((error: unknown) => {
    log("booking.resend_waiver_link_failed", "error", {
      bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return null;
  });
  const delivery = await retryBookingConfirmation(
    db,
    shopId,
    bookingId,
    provider,
    step ?? undefined,
  );
  if (step && delivery?.status === "sent" && delivery.carriedSignStep) {
    await settleJoinWaiverDelivery(db, {
      shopId,
      bookingId,
      step,
      confirmationSent: true,
      confirmationProviderMessageId: delivery.providerMessageId,
    });
  } else if (step && delivery?.status === "sent") {
    // The mail went without the Sign step (the seat moved under it): the
    // release goes on its own rather than being recorded as emailed.
    await settleJoinWaiverDelivery(db, { shopId, bookingId, step, confirmationSent: false });
  }
  return delivery;
}

/** A claimed seat's one email: the confirmation with its Sign step, or the thread link alone when it cannot carry it. */
export async function confirmClaimedSeat(
  db: AppDb,
  shopId: string,
  bookingId: string,
): Promise<void> {
  // The confirmation goes whatever the Sign step does: it is the claimant's
  // only link.
  const step = await signStepForResend(db, shopId, bookingId).catch((error: unknown) => {
    log("seat_claim.sign_step_failed", "error", {
      bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    return null;
  });
  let delivery: Awaited<ReturnType<typeof sendClaimedSeatConfirmation>> = null;
  try {
    delivery = await sendClaimedSeatConfirmation(db, shopId, bookingId, { signStep: step });
  } finally {
    if (!step) {
      await issueWaiverOnJoin(db, shopId, bookingId);
    } else {
      const sent = delivery?.status === "sent" && delivery.carriedSignStep ? delivery : null;
      await settleJoinWaiverDelivery(db, {
        shopId,
        bookingId,
        step,
        confirmationSent: sent !== null,
        confirmationProviderMessageId: sent?.providerMessageId,
      });
    }
  }
}

/** A dead-link rescue's outcome, as a code (ADR 20260731-domain-layer-copy-leaks). */
export type WaiverLinkRescue =
  | "sent"
  | "no_email"
  | "already_signed"
  | "current_link_live"
  | "unavailable"
  | "failed";

/**
 * A diver's rescue for a dead seatless release link: a fresh one mailed to the address on file, never to the
 * caller, and a bare outcome code back. A dead URL can only trigger a delivery to its owner. A live release link
 * (`hasLivePersonWaiverRequest`) answers `current_link_live` and sends nothing.
 */
// no-shop-ok: a link's secret token is the key, and the row it opens names its shop
export async function emailFreshWaiverLink(
  db: AppDb,
  token: string,
  now: Date = nowDate(),
): Promise<WaiverLinkRescue> {
  const stale = await staleWaiverRecordForToken(db, token, now);
  if (!stale) return "unavailable";
  const { shopId, personId } = stale;
  if (await hasLivePersonWaiverRequest(db, shopId, personId, now)) return "current_link_live";
  const asDiver = { now, actorPersonId: null };
  const outcome = await issueAndDeliverPersonWaiver(db, shopId, personId, asDiver);
  if (!outcome.ok) return outcome.reason === "already_completed" ? "already_signed" : "unavailable";
  if (outcome.delivery === "sent") return "sent";
  if (outcome.delivery === "no_email") return "no_email";
  // A minor whose contact a party's lead typed is sent nothing.
  if (outcome.delivery === "guardian_needed") return "unavailable";
  // Issued, but nothing left the building — an unconfigured provider, a
  // rejected recipient, a provider error. Never claim mail is on its way.
  return "failed";
}

type WaiverBatchFallbackLink = {
  name: string;
  /** Null for a seat: nothing to hand over, only the reason (`deliverThreadLink`). */
  token: string | null;
  /** The seat, when `token` is null, so its row can offer a text instead. */
  bookingId?: string;
  /** A text can reach the seat (`IssueAndDeliverWaiverResult`). */
  textable?: boolean;
  /** Where the seat signs when no text can reach it (`IssueAndDeliverWaiverResult`). */
  counter?: SeatCounter;
  /** Set when the link is not the release's own (`IssueAndDeliverWaiverResult.path`). */
  path?: string;
  reason: WaiverDelivery;
};

/** A batch's outcome: sent, to hand over and why, already signed, errored. */
export type WaiverBatchOutcome = {
  channel: WaiverSendChannel;
  sent: string[];
  links: WaiverBatchFallbackLink[];
  alreadyDone: string[];
  errors: string[];
};

/** Issue and deliver to each booking (and optionally one person), so held and immediate sends share code (ADR 20260906-before-you-ask). */
export async function deliverWaiverBatch(
  db: AppDb,
  shopId: string,
  input: {
    bookingIds: string[];
    personId?: string;
    channel: WaiverSendChannel;
    /** The staffer sending; Copy link on a release with no seat needs one. */
    actorPersonId: string | null;
    /** Copy link: the desk confirmed a parent or guardian is at the counter. */
    guardianPresent?: boolean;
  },
): Promise<WaiverBatchOutcome> {
  const outcome: WaiverBatchOutcome = {
    channel: input.channel,
    sent: [],
    links: [],
    alreadyDone: [],
    errors: [],
  };
  const targets: Array<
    { kind: "booking"; bookingId: string } | { kind: "person"; personId: string }
  > = [...new Set(input.bookingIds)].map((bookingId) => ({ kind: "booking", bookingId }));
  if (input.personId) targets.push({ kind: "person", personId: input.personId });
  for (const target of targets) {
    const sender = { channel: input.channel, actorPersonId: input.actorPersonId };
    const result =
      target.kind === "person"
        ? await issueAndDeliverPersonWaiver(db, shopId, target.personId, {
            ...sender,
            guardianPresent: input.guardianPresent,
          })
        : await issueAndDeliverWaiver(db, shopId, target.bookingId, sender);
    if (!result.ok) {
      (result.reason === "already_completed" ? outcome.alreadyDone : outcome.errors).push(
        result.diverName ?? "",
      );
      continue;
    }
    if (result.delivery === "sent") {
      outcome.sent.push(result.diverName);
    } else {
      outcome.links.push({
        name: result.diverName,
        token: result.token,
        ...(result.token === null && result.bookingId
          ? {
              bookingId: result.bookingId,
              textable: "textable" in result && result.textable === true,
              ...("counter" in result && result.counter ? { counter: result.counter } : {}),
            }
          : {}),
        ...(result.path ? { path: result.path } : {}),
        reason: result.delivery,
      });
    }
  }
  return outcome;
}

/** Releases owed by a confirmed held seat: `sent`, `ready` (hand over), `failed`, `not_needed`; the worst speaks for all. */
export type IdentityReleaseOutcome = "sent" | "ready" | "failed" | "not_needed";

export async function sendReleasesOnceIdentityKnown(
  db: AppDb,
  shopId: string,
  bookingIds: readonly string[],
): Promise<IdentityReleaseOutcome> {
  let outcome: IdentityReleaseOutcome = "not_needed";
  const rank: Record<IdentityReleaseOutcome, number> = {
    not_needed: 0,
    sent: 1,
    ready: 2,
    failed: 3,
  };
  // One at a time: each send reads and writes the seat's own readiness.
  for (const bookingId of bookingIds) {
    const result = await issueWaiverOnJoin(db, shopId, bookingId).catch(() => "failed" as const);
    const seat: IdentityReleaseOutcome =
      result === null
        ? "not_needed"
        : result === "failed"
          ? "failed"
          : !result.ok
            ? result.reason === "already_completed"
              ? "not_needed"
              : "failed"
            : result.delivery === "sent"
              ? "sent"
              : "ready";
    if (rank[seat] > rank[outcome]) outcome = seat;
  }
  return outcome;
}
