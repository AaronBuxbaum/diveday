import type { JuniorFacts } from "@/components/PartyMemberChoices";
import { checkoutMode } from "@/db/money/stripe-accounts";
import type { DiverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { shopDayOf } from "@/lib/day/shop-day";
import { checkoutSeatTerms } from "@/lib/money/deposits";
import { toShopCurrency } from "@/lib/money/money";
import { parsePassThroughFee } from "@/lib/money/pass-through-fee";
import { taxLineFor } from "@/lib/money/tax";
import { firstNameOf } from "@/lib/people/person-name";
import { publicGroupRequestPath } from "@/lib/public-site/public-routes";
import { perDiverBookingPriceCents } from "@/lib/training/courses";
import { spotsRemaining } from "@/lib/trips/trips";
import { bookingFormTrip, type readTripPage } from "../_lib/page-reads";
import { offerHandoff } from "../actions";
import { BookingFinePrint } from "./BookingFinePrint";
import { BookSpotSection, type BookSpotSectionContext } from "./BookSpotSection";
import { bookingCourseFees } from "./course-fees";
import { EmbedBookedNotice } from "./EmbedBookedNotice";
import type { fullTripAlternatives } from "./other-boats";
import { TripFullSection } from "./TripFullSection";
import { ConditionsHoldSection, TripSailedNotice } from "./TripStateNotices";
import { ERROR_MESSAGE_KEYS, isErrorCode, type Shop, type Trip } from "./types";
import { WaitlistConfirmation } from "./WaitlistConfirmation";

/** Prefill a date request for a group larger than the seats still available. */
function groupRequestFor(shop: Shop, trip: Trip, remaining: number) {
  if (!shop.dateRequestsEnabled) return undefined;
  return publicGroupRequestPath(shop.slug, {
    title: trip.title,
    date: shopDayOf(trip.startsAt, shop.timezone),
    count: remaining + 1,
  });
}

/** What the page has read and worked out for one departure and one reader. */
export type TripBookingView = {
  shop: Shop;
  trip: Trip;
  page: Pick<
    Awaited<ReturnType<typeof readTripPage>>,
    "confirmed" | "waitlistConfirmation" | "payment" | "mailState" | "paymentUrl" | "readinessLink"
  >;
  booker: Pick<BookSpotSectionContext, "tripCredit"> & {
    knownDiverPanel: BookSpotSectionContext["knownDiver"];
    requirementSentence: string | null;
  };
  isEmbed: boolean;
  locale: DiverLocale;
  t: DiverTranslator;
  inPast: boolean;
  full: boolean;
  bookingToken: string | undefined;
  pay: string | undefined;
  error: string | undefined;
  partySize: number;
  alternatives: ReturnType<typeof fullTripAlternatives>;
  junior: JuniorFacts | undefined;
};

/** The one thing that stands where a booking goes: a confirmation, a state that sells nothing, or the form. */
export function TripBookingSlot({ view }: { view: TripBookingView }) {
  const { shop, trip, booker, isEmbed, locale, t, inPast, full, bookingToken, error } = view;
  const { confirmed, waitlistConfirmation, payment, mailState, paymentUrl, readinessLink } =
    view.page;
  const shopSlug = shop.slug;
  const errorMessage = error && isErrorCode(error) ? t(ERROR_MESSAGE_KEYS[error]) : undefined;
  const tripRef = { shopSlug, tripId: trip.id, embed: isEmbed };
  if (confirmed && bookingToken) {
    return (
      <EmbedBookedNotice
        shop={shop}
        shopSlug={shopSlug}
        locale={locale}
        trip={trip}
        confirmed={confirmed}
        readinessLink={readinessLink}
        mailState={mailState}
        payNotice={view.pay}
        paymentUrl={paymentUrl}
      />
    );
  }
  if (waitlistConfirmation) {
    return (
      <WaitlistConfirmation
        firstName={firstNameOf(waitlistConfirmation.person?.fullName, "")}
        shopSlug={shopSlug}
        embed={isEmbed}
      />
    );
  }
  if (inPast) {
    return <TripSailedNotice shopSlug={shopSlug} embed={isEmbed} />;
  }
  if (trip.conditionsHold) {
    return <ConditionsHoldSection />;
  }
  if (full) {
    return (
      <TripFullSection
        shopSlug={shopSlug}
        trip={bookingFormTrip(trip)}
        tripRef={tripRef}
        requestedPartySize={view.partySize}
        withAnchor={false}
        errorMessage={errorMessage}
        alternatives={view.alternatives}
        offerWaitlist={shop.waitlistEnabled}
        requirement={booker.requirementSentence}
        terms={<BookingFinePrint shop={shop} trip={trip} locale={locale} />}
      />
    );
  }
  return (
    <BookSpotSection
      context={{
        trip: bookingFormTrip(trip),
        withAnchor: false,
        tripRef,
        remaining: spotsRemaining(trip),
        requestedPartySize: view.partySize,
        groupRequestHref: groupRequestFor(shop, trip, spotsRemaining(trip)),
        errorMessage,
        payAtBooking: payment.payAtBooking && checkoutMode(payment.stripeAccount),
        offerCodeField: payment.offerCodeField,
        perDiverPriceCents: perDiverBookingPriceCents(trip, trip.course),
        // Every list price on this page is in the shop's own currency — a Cozumel
        // shop quotes pesos. Amounts a diver has already *paid* keep the currency
        // stored on their payment row instead (docs ADR 20260731-shop-currency).
        currency: toShopCurrency(shop.currency),
        locale,
        timeZone: shop.timezone,
        rentalItems: shop.rentalItems,
        rentalPricing: shop.rentalPricing,
        passThroughFee: parsePassThroughFee(shop.passThroughFee),
        taxLine: taxLineFor(shop),
        deskPayment: shop.deskPayment,
        // The money lines the form's one block states, resolved here so the deposit
        // and course-fee arithmetic (src/lib/money/deposits.ts, src/lib/training/courses.ts)
        // never ships to the browser — the same reason `TripTerms` is a server component.
        ...bookingCourseFees(trip),
        ...checkoutSeatTerms(trip, trip.course),
        balanceDueAt: trip.startsAt,
        terms: <BookingFinePrint shop={shop} trip={trip} locale={locale} />,
        junior: view.junior,
        knownDiver: booker.knownDiverPanel,
        tripCredit: booker.tripCredit,
        requirement: booker.requirementSentence,
        offerHandoff: offerHandoff.bind(null, tripRef),
      }}
    />
  );
}
