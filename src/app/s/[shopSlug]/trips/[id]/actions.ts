"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { getTripRequirements, getTripSiteRequirement } from "@/db/boarding/readiness";
import { createBookingParty, getBookingForTrip } from "@/db/bookings/bookings";
import { askForDeparture } from "@/db/bookings/interests";
import { getDb } from "@/db/client";
import { getRedeemableShopPromo } from "@/db/money/shop-promos";
import { busyOnLockWait } from "@/db/platform/lock-bounds";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { getTripWithBooked } from "@/db/trips/trips";
import { openJoinSignStep } from "@/db/waivers/waiver-issue";
import { offerBookingHandoffByEmail } from "@/features/bookings/booking-handoff";
import { getActiveTripPromoByCode } from "@/features/money/trip-promos";
import { parseForm, readForm } from "@/features/platform/form-parse";
import { defineTokenAnswer, go, leave, publicDoor } from "@/features/platform/token-action";
import { recordShopMilestone } from "@/features/reports/founder-metrics";
import { diverTranslator } from "@/i18n/messages";
import { tripRequirementList } from "@/i18n/readiness-labels";
import { requestFirstHandLocale, requestLocale } from "@/i18n/request";
import { parsePartyTypes } from "@/lib/bookings/participant-types";
import {
  declarationWithinPersonBudget,
  diveDeclarationInput,
  diveDeclarationSchema,
  toDiveDeclaration,
} from "@/lib/certifications/dive-declaration";
import { publicAppUrl } from "@/lib/messages/notifications";
import { diverEmailSchema } from "@/lib/people/person-fields";
import { trackEvent } from "@/lib/platform/analytics";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { publicTripPath } from "@/lib/public-site/public-routes";
import { partnerFromReferralCookie, REFERRAL_COOKIE } from "@/lib/public-site/referrals";
import { nowDate } from "@/lib/time/clock";
import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";
import { unionRequirements } from "@/lib/waivers/requirement";
import { ERROR_MESSAGE_KEYS, type ErrorCode } from "./_components/types";
import { afterCommit } from "./_lib/after-commit";
import { answerAlreadyHeld } from "./_lib/already-held";
import {
  bookingForm,
  bookingRefusalCode,
  bookSchema,
  consumeHandoffFromForm,
  creditBuddyReferral,
  returningDiverOptIn,
  startCheckoutUrl,
  tripPagePath,
  waitlistForm,
} from "./_lib/book-spot-form";
import { validateBookingParty } from "./_lib/booking-party-fields";
import { checkoutGearLines, persistCheckoutGear } from "./_lib/checkout-gear";
import { commitParty } from "./_lib/commit-party";
import { gearPlan } from "./_lib/gear-plan";
import { issueConfirmedBookingCapability } from "./_lib/issue-confirmed-booking-capability";
import { issueReturningDiverReceiptForBooking } from "./_lib/issue-returning-diver-receipt";
import { landing, withParam } from "./_lib/landing";
import { payAtBookingFor } from "./_lib/pay-at-booking";
import { recordLeadBookerLocale } from "./_lib/record-lead-booker-locale";
import { checkoutPromo, resolveCode } from "./_lib/resolve-code";
import { spendSignedInCredit } from "./_lib/signed-in-diver";
import { sendJoinMail } from "./send-join-mail";

/** Bound to each action so the public page can stay a pure renderer. */
export type TripRef = {
  shopSlug: string;
  tripId: string;
  /** The caller is the framed trip page (ADR 20260726-schedule-embed); every redirect lands back there. */
  embed?: boolean;
};

const tripRefSchema = z.object({
  shopSlug: z.string(),
  tripId: z.string(),
  embed: z.boolean().optional(),
});

/** The trip page's door: nothing to verify, the bound trip is looked up by each action. */
const tripDoor = publicDoor(tripRefSchema);

/**
 * What a failed booking submit hands back, so the form re-renders in place with everything still
 * typed. Success never returns: it redirects to the confirmation or Stripe.
 */
export type BookingFormState = {
  error?: string;
  fieldErrors?: Record<string, string>;
};

/**
 * Error messages are translated here because useActionState does not re-run a
 * Server Component render after validation fails.
 */
export const bookSpot = defineTokenAnswer({
  door: tripDoor,
  takes: "state",
  run: async (
    { shopSlug, tripId, embed },
    _input,
    { form: formData },
  ): Promise<BookingFormState> => {
    const locale = await requestLocale();
    const t = diverTranslator(locale);
    const ip = await clientIp();
    const {
      optedIn: rememberBooker,
      deviceToken,
      deviceGeneration,
    } = returningDiverOptIn(formData, embed);
    const fields = readForm(bookingForm, formData);
    const validation = validateBookingParty(fields, t);
    if (!validation.ok) return validation.state;
    const { partySize, validParty, phone, promoCodeInput } = validation;

    const dbi = await getDb();
    const shopNow = await getShopBySlug(dbi, shopSlug);
    if (!shopNow) return { error: t(ERROR_MESSAGE_KEYS.unavailable) };

    const tripForGear = await getTripWithBooked(dbi, shopNow.id, tripId);
    const code = await resolveCode(promoCodeInput, {
      tripPromo: (promo) =>
        getActiveTripPromoByCode(dbi, { shopId: shopNow.id, tripId, code: promo }),
      shopPromo: (promo) =>
        getRedeemableShopPromo(dbi, {
          shopId: shopNow.id,
          code: promo,
          kind: tripForGear?.courseId ? "course" : "trip",
        }),
    });
    if (!code.ok) {
      return {
        error: t("booking.errors.checkFields"),
        fieldErrors: { promoCode: t("booking.fieldErrors.promoInvalid") },
      };
    }

    // What each person is coming as (ADR 20261007-participant-types), checked against what this
    // departure sells rather than trusted from the form.
    const parsedTypes = parsePartyTypes(
      Array.from({ length: partySize }, (_, index) => fields[`participantType-${index}`]),
      tripForGear,
    );
    if (!parsedTypes.ok) {
      return {
        error: t("booking.errors.checkFields"),
        fieldErrors: {
          [`participantType-${parsedTypes.index}`]: t("booking.fieldErrors.participantTypeInvalid"),
        },
      };
    }
    const partyTypes = parsedTypes.types;
    // The page asks the same `payAtBookingFor`, so the boxes it draws are the boxes read here.
    const { payAtBooking } = await payAtBookingFor(dbi, { shop: shopNow, trip: tripForGear });
    const gear = gearPlan({
      shop: shopNow,
      trip: tripForGear,
      partySize,
      partyTypes,
      fields,
      payAtBooking,
      now: nowDate(),
    });

    if (!(await checkRateLimit(rateLimitKey("booking", ip), RATE_LIMITS.booking)).allowed) {
      return { error: t(ERROR_MESSAGE_KEYS.rate_limited) };
    }

    // The partner whose link brought this visitor, read from the edge's cookie rather than a form
    // field the page could set. One cookie covers all of `/s/`, so it is matched against this shop:
    // crediting another shop's partner would hand this shop a competitor's commercial fact.
    const referralSource = shopNow.partnerLinksEnabled
      ? partnerFromReferralCookie((await cookies()).get(REFERRAL_COOKIE)?.value, shopSlug)
      : null;

    const party = commitParty({
      shopId: shopNow.id,
      tripId,
      party: validParty,
      partyTypes,
      phone,
      referralSource,
      holdUntil: gear.holdUntil,
    });
    // A held boat refuses a waiter after five seconds: a crowd, worded "try again".
    const outcome = await createBookingParty(dbi, party.requests, party.options).catch(
      busyOnLockWait,
    );
    if (outcome === "busy") return { error: t(ERROR_MESSAGE_KEYS.busy) };
    if (!outcome.ok && outcome.reason === "already_booked") {
      // One neutral page for a repeat and a rolled-back party; the answer is email.
      answerAlreadyHeld(dbi, {
        shopId: shopNow.id,
        tripId,
        party: validParty,
        failedIndex: outcome.failedIndex ?? 0,
        leadLocale: (await requestFirstHandLocale()) ?? locale,
      });
      return leave(go(`${tripPagePath({ shopSlug, tripId, embed })}?sent=1`));
    }
    if (!outcome.ok) {
      // The form is anonymous and never proves the email is the submitter's, so a refusal
      // describes the trip, never the person behind the address: a minimum-age refusal would
      // let a few probes bracket a real child's age (H-20260724-minimum-age-gate-fail).
      await trackEvent({ name: "booking_blocked", source: "diver", reason: outcome.reason });

      // The trip's own cert gate names what the boat requires, the same words the page above the
      // form shows, because "isn't taking bookings" beside "4 spots left" is visibly false.
      if (outcome.reason === "trip_prerequisite") {
        const [tripRequirement, siteRequirement] = await Promise.all([
          getTripRequirements(dbi, shopNow.id, tripId),
          getTripSiteRequirement(dbi, shopNow.id, tripId),
        ]);
        const list = tripRequirementList(
          t,
          unionRequirements(tripRequirement, siteRequirement),
          locale,
        );
        if (list) {
          return {
            error: shopNow.contactEmail
              ? t("booking.errors.tripRequirementWithContact", {
                  list,
                  contact: shopNow.contactEmail,
                })
              : t("booking.errors.tripRequirement", { list }),
          };
        }
      }

      const refusal = bookingRefusalCode(outcome.reason);
      const message =
        refusal === "unavailable" && shopNow.contactEmail
          ? t("booking.errors.unavailableWithContact", { contact: shopNow.contactEmail })
          : t(ERROR_MESSAGE_KEYS[refusal]);
      return { error: message };
    }
    await trackEvent({ name: "booking_completed", source: "diver", partySize: validParty.length });
    // The shop's first booking through its own pages is an activation step (ADR
    // 20261007-founder-metrics); the confirmation never waits on it.
    after(() =>
      recordShopMilestone(dbi, { shopId: shopNow.id, milestone: "first_public_booking" }).catch(
        (error) => console.error("bookSpot: first_public_booking milestone failed", error),
      ),
    );
    // Every seat is credited to the diver whose link brought the party, as with partners.
    await Promise.all(
      outcome.bookings.map(({ bookingId }) =>
        creditBuddyReferral(dbi, { shopId: shopNow.id, shopSlug, bookingId }),
      ),
    );
    const primaryBookingId = outcome.bookings[0]?.bookingId;
    if (!primaryBookingId) {
      return leave(go(`${tripPagePath({ shopSlug, tripId, embed })}?error=unavailable`));
    }
    const [confirmedBooking, tripNow] = await Promise.all([
      getBookingForTrip(dbi, shopNow.id, tripId, primaryBookingId),
      getTripWithBooked(dbi, shopNow.id, tripId),
    ]);
    const expectedPersonId = outcome.bookings.find(
      ({ bookingId }) => bookingId === primaryBookingId,
    )?.personId;
    const redirectCapability = await issueConfirmedBookingCapability(dbi, {
      shopId: shopNow.id,
      bookingId: primaryBookingId,
      tripId,
      expectedPersonId,
      confirmedBooking,
      purpose: "readiness",
    });
    await afterCommit("receipt", () =>
      issueReturningDiverReceiptForBooking(dbi, {
        optedIn: rememberBooker,
        embed,
        shopId: shopNow.id,
        bookingId: primaryBookingId,
        tripId,
        confirmedBooking,
        redirectCapability,
        deviceToken,
        deviceGeneration,
      }),
    );
    await afterCommit("handoff", () => consumeHandoffFromForm(dbi, shopNow.id, fields.handoff));
    // A signed-in diver's own credit settles the seat (ADR 20261125-diver-sign-in); any refusal
    // books as the form always has.
    const form = {
      fields,
      seats: validParty.length,
      promoCodeInput,
      groupHold: gear.groupHold,
      gearSelections: gear.gearSelections,
    };
    const paidWithCredit =
      (await afterCommit("trip_credit", () =>
        spendSignedInCredit(dbi, {
          shop: shopNow,
          trip: tripNow,
          bookingId: primaryBookingId,
          form,
        }),
      )) ?? false;
    const ownLocale =
      (await afterCommit("locale", () => recordLeadBookerLocale(dbi, primaryBookingId))) ?? null;
    // The lead's release is opened before the response, so the page she lands on has its Sign
    // step; the email that carries it can wait.
    const leadSignStep = confirmedBooking?.person.email
      ? ((await afterCommit("join_sign_step", () =>
          openJoinSignStep(dbi, shopNow.id, primaryBookingId),
        )) ?? null)
      : null;
    // Sent after the response so the Book tap never waits on the email provider. The frame alone
    // waits: its confirmation says whether the mail went.
    const joinMail = () =>
      afterCommit("join_mail", () =>
        sendJoinMail(dbi, {
          leadSignStep,
          shop: shopNow,
          trip: tripNow,
          lead: confirmedBooking,
          primaryBookingId,
          bookings: outcome.bookings,
          ownLocale,
          money: { chargesOnline: payAtBooking && !paidWithCredit, partyTypes },
        }),
      );
    if (embed) await joinMail();
    else after(joinMail);

    if (gear.offersGearAtCheckout) {
      await persistCheckoutGear(dbi, {
        shopId: shopNow.id,
        bookings: outcome.bookings,
        selections: gear.gearSelections,
        rentsAtCheckout: gear.rentsAtCheckout,
        nitroxOffered: gear.nitroxOfferedAtCheckout,
      });
    }

    const confirmCapability = embed
      ? await issueConfirmedBookingCapability(dbi, {
          shopId: shopNow.id,
          bookingId: primaryBookingId,
          tripId,
          expectedPersonId,
          confirmedBooking,
          purpose: "confirm",
        })
      : null;
    const base = publicTripPath(shopSlug, tripId);
    const lands = landing({
      shopSlug,
      tripId,
      embed,
      readinessToken: redirectCapability?.token ?? null,
      confirmToken: confirmCapability?.token ?? null,
    });
    if (gear.groupHold || paidWithCredit) return leave(go(lands, { revalidate: [base] }));

    // The seats are committed, so a checkout that cannot start degrades to book-now-pay-later,
    // never to a lost booking.
    const gearLines = gear.offersGearAtCheckout
      ? checkoutGearLines({
          pricing: shopNow.rentalPricing,
          offeredKinds: gear.offeredGearItems.map((item) => item.kind),
          plannedDives: gear.plannedDives,
          bookings: outcome.bookings,
          selections: gear.gearSelections,
          describe: (nitroxOnly, name) =>
            validParty.length > 1
              ? t(nitroxOnly ? "checkoutLine.nitroxForDiver" : "checkoutLine.gearForDiver", {
                  name,
                })
              : t(nitroxOnly ? "checkoutLine.nitrox" : "checkoutLine.gear"),
        })
      : [];
    const started = await startCheckoutUrl(dbi, {
      shopId: shopNow.id,
      tripId,
      bookingIds: outcome.bookings.map((entry) => entry.bookingId),
      landing: lands,
      customerEmail: validParty[0]?.email ?? "",
      ...checkoutPromo(code),
      gearLines,
    });
    if (started.url) {
      revalidatePath(base);
      // Stripe's hosted page refuses to be framed, so the embed stays put and its confirmation
      // opens payment as a `target="_top"` door (ADR 20260901-diveday-reimagined).
      if (embed) return leave(go(withParam(lands, "pay=due")));
      return leave(go(started.url));
    }
    // The seats are booked either way; a code with nothing left to give is said where the diver
    // lands, so they can pay the full fare from there.
    if (started.promoUsedUp)
      return leave(go(withParam(lands, "pay=code-used-up"), { revalidate: [base] }));
    return leave(go(lands, { revalidate: [base] }));
  },
});

/**
 * Join a full departure's wait list. A refusal answers in place so what the diver typed stays;
 * only a join redirects.
 */
export const joinWaitlist = defineTokenAnswer({
  door: tripDoor,
  takes: "state",
  run: async (
    { shopSlug, tripId, embed },
    _input,
    { form: formData },
  ): Promise<BookingFormState> => {
    const t = diverTranslator(await requestLocale());
    const refused = (code: ErrorCode): BookingFormState => ({ error: t(ERROR_MESSAGE_KEYS[code]) });
    const ip = await clientIp();
    if (!(await checkRateLimit(rateLimitKey("waitlist", ip), RATE_LIMITS.waitlistJoin)).allowed) {
      return refused("rate_limited");
    }
    const joiner = parseForm(waitlistForm, formData);
    // Measured as the booking form measures them, so a mistake points at its own box.
    const lead = validateBookingParty(
      {
        partySize: "1",
        phone: "",
        promoCode: "",
        "fullName-0": joiner.ok ? (joiner.data["fullName-0"] ?? null) : null,
        "email-0": joiner.ok ? (joiner.data["email-0"] ?? null) : null,
      },
      t,
    );
    if (!lead.ok) return lead.state;
    const parsed = bookSchema.safeParse({
      fullName: joiner.ok ? joiner.data["fullName-0"] : undefined,
      email: joiner.ok ? joiner.data["email-0"] : undefined,
    });
    if (!parsed.success) return refused("invalid");
    // A join is never refused over the optional "what can you dive?" pair; a bad one is dropped.
    const declaration = diveDeclarationSchema.safeParse(diveDeclarationInput(formData));
    const partySize = z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_PUBLIC_PARTY_SIZE)
      .safeParse(joiner.ok ? joiner.data.partySize : undefined);
    if (!partySize.success) return refused("invalid");
    const dbi = await getDb();
    const shopNow = await getShopBySlug(dbi, shopSlug);
    if (!shopNow) return refused("unavailable");
    const outcome = await askForDeparture(dbi, {
      shopId: shopNow.id,
      tripId,
      fullName: parsed.data.fullName,
      email: parsed.data.email,
      // No phone: none was given under the SMS consent's words (H-20260724-channel-sends-booking-waiver).
      partySize: partySize.data,
      // Bounded per subject address; an exhausted budget drops the claim, not the join.
      declaration: await declarationWithinPersonBudget(
        declaration.success ? toDiveDeclaration(declaration.data) : undefined,
        { shopId: shopNow.id, email: parsed.data.email },
      ),
    });
    if (outcome.ok || outcome.reason === "already_waitlisted") {
      await trackEvent({ name: "waitlist_joined", source: "diver" });
      return leave(
        go(`${tripPagePath({ shopSlug, tripId, embed })}?interest=${outcome.interestId}`, {
          revalidate: [publicTripPath(shopSlug, tripId)],
        }),
      );
    }
    return refused(
      outcome.reason === "trip_available"
        ? "available"
        : outcome.reason === "already_booked"
          ? "already"
          : "unavailable",
    );
  },
});

/**
 * **One link to an address typed cold** (ADR 20260906-before-you-ask,
 * H-20260906-diveday-fill-already-knows), sent from the lead-email blur. Returns nothing whatever
 * happened: the page must not learn whether the address is on file.
 */
export const offerHandoff = defineTokenAnswer({
  door: publicDoor(z.tuple([tripRefSchema, z.unknown()])),
  run: async ([{ shopSlug, tripId }, email]): Promise<void> => {
    const parsed = z
      .object({ email: diverEmailSchema, tripId: z.uuid() })
      .safeParse({ email, tripId });
    if (!parsed.success) return;
    // Reachable by anyone, so bounded per IP: otherwise a way to make a shop mail a person on demand.
    const ip = await clientIp();
    const limit = await checkRateLimit(
      rateLimitKey("booking-handoff-offer", ip),
      RATE_LIMITS.capabilityAction,
    );
    if (!limit.allowed) return;
    const origin = publicAppUrl();
    const locale = await requestLocale();
    // Off the request path, so a known address answers no slower than an unknown one.
    after(async () => {
      try {
        const db = await getDb();
        const shop = await getShopBySlug(db, shopSlug);
        if (!shop) return;
        await offerBookingHandoffByEmail(db, {
          shopId: shop.id,
          tripId: parsed.data.tripId,
          email: parsed.data.email,
          origin,
          requestLocale: locale,
        });
      } catch {
        // A link that fails to send is the cold form the diver already has.
      }
    });
  },
});
