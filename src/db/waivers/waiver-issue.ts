import { and, eq } from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { bookingRecipient } from "@/db/bookings/booking-address";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb, DbExecutor } from "@/db/client";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { getCourseFormsForBooking } from "@/db/training/course-forms-enrollment";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  courseFormsLinkPath,
  readinessWaiverLinkPath,
  seatAddressIsLeadTyped,
} from "@/lib/bookings/booking-capabilities";
import {
  notificationProviderSignal,
  publicAppUrl,
  recipientLocale,
  smsRecipient,
} from "@/lib/messages/notifications";
import { firstRow, mustExist } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import {
  canTextNumber,
  emailDelivery,
  type IssueAndDeliverWaiverResult,
  recordedDeliveryStatus,
  type SeatCounter,
  textWaiverLink,
  type WaiverDelivery,
  type WaiverDeliveryOptions,
  type WaiverSendChannel,
} from "./waiver-delivery";
import { issueAndDeliverPersonWaiver } from "./waiver-person-send";
import {
  hasLivePersonWaiverRequest,
  openWaiverInThread,
  recordWaiverDelivery,
  staleWaiverRecordForToken,
} from "./waivers";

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
    });
    return record(texted.delivery, texted.providerMessageId);
  }
  const mailed = await sendAndRecordNotification(
    tx,
    {
      kind: "waiver_request",
      waiverRecordId: input.waiverRecordId,
      bookingId: input.bookingId,
      shopId,
      to: mustExist(email, "an address to mail the release to"),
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
      const ctx = firstRow(
        await tx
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
          .limit(1),
        "the row the send lock holds",
      );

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
