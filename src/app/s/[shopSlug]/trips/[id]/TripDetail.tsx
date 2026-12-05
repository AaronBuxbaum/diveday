import { notFound } from "next/navigation";
import { signOutDiverAction } from "@/app/actions/diver-sign-out";
import { FlashParams } from "@/components/FlashParams";
import { JsonLd } from "@/components/JsonLd";
import { PhoneFootBar } from "@/components/PhoneFootBar";
import { ScrollToHash } from "@/components/ScrollToHash";
import { TripChangeLedger } from "@/components/TripChangeLedger";
import { getDb } from "@/db/client";
import { checkoutMode } from "@/db/money/stripe-accounts";
import type { KnownDiver } from "@/features/bookings/booking-handoff";
import { connectionForRoute } from "@/features/platform/render-connection";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { assignedPublicStaffProfiles } from "@/features/public-site/public-staff-profiles";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import { requestLocale, requestReaderUnits } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import { auth } from "@/lib/accounts/auth";
import { shopDayOf } from "@/lib/day/shop-day";
import { checkoutSeatTerms } from "@/lib/money/deposits";
import { toShopCurrency } from "@/lib/money/money";
import { parsePassThroughFee } from "@/lib/money/pass-through-fee";
import { uuidParam } from "@/lib/platform/uuid";
import { publicGroupRequestPath, publicTripPath } from "@/lib/public-site/public-routes";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { boatToName, conditionsChangedSinceBooking } from "@/lib/sites/diver-planning";
import { nowDate } from "@/lib/time/clock";
import { perDiverBookingPriceCents } from "@/lib/training/courses";
import { minimumSeatsState } from "@/lib/trips/minimum-seats";
import { isFull, schedulePartySize, spotsRemaining } from "@/lib/trips/trips";
import { unionRequirements } from "@/lib/waivers/requirement";
import { BookingFinePrint } from "./_components/BookingFinePrint";
import { BookingSentLanding } from "./_components/BookingSentLanding";
import { BookSpotSection } from "./_components/BookSpotSection";
import { CancelledTripLanding } from "./_components/CancelledTripLanding";
import { ConditionsChangedNotice } from "./_components/ConditionsChangedNotice";
import { ConditionsLine } from "./_components/ConditionsLine";
import { bookingCourseFees } from "./_components/course-fees";
import { crewLanguagesSentence } from "./_components/crew-languages";
import { EmbedBookedNotice } from "./_components/EmbedBookedNotice";
import { FirstBoatAfterwards } from "./_components/FirstBoatAfterwards";
import { knownDiverPanelFor } from "./_components/known-diver-lines";
import { fullTripAlternatives, worthALookList } from "./_components/other-boats";
import { TripAlternatives } from "./_components/TripAlternatives";
import { TripBookingFacts } from "./_components/TripBookingFacts";
import { TripContactLine } from "./_components/TripContactLine";
import { dayCoverPhoto, dayProfileFacts } from "./_components/TripDayPlan";
import { TripItinerary, TripSupportingDetails } from "./_components/TripDaySections";
import { TripFullSection } from "./_components/TripFullSection";
import { TripBoatPhoto, TripHero } from "./_components/TripHero";
import { TripPaperSheet } from "./_components/TripPaperSheet";
import { pitchOpensOnDoor } from "./_components/TripPitch";
import { ConditionsHoldSection, TripSailedNotice } from "./_components/TripStateNotices";
import { ERROR_MESSAGE_KEYS, isErrorCode, type Shop, type Trip } from "./_components/types";
import { WaitlistConfirmation } from "./_components/WaitlistConfirmation";
import { dayBriefings } from "./_lib/day-briefings";
import { departureJsonLd } from "./_lib/departure-json-ld";
import { fullFootLabel } from "./_lib/foot-bar-label";
import { bookingFormTrip, readTripPage } from "./_lib/page-reads";
import { publicChangeEvents } from "./_lib/public-change-events";
import { publicForecast } from "./_lib/public-forecast";
import { requirementSentenceFor } from "./_lib/requirement-sentence";
import { readSignedInBooker } from "./_lib/signed-in-diver";
import { offerHandoff } from "./actions";

// The booking form and its sibling notices are Client Components, so the
// shop's locale and messages have to cross the boundary explicitly — see
// src/i18n/settings.ts for why the locale isn't in the URL. The namespace
// list is the union of every Client Component this subtree can render
// (TripActions, BookingSections' several outcome sections + the
// BookingPartyFields it shares with the wait list, RentalFitForm reached
// through BookingConfirmation) — see each's `useTranslations(...)` call.
//
// `bookingGear` is BookingGearFields' own namespace; without it every
// string in the checkout gear picker rendered as its raw key.
// `course` carries the certification-level words `DiveDeclarationFields`
// renders in the wait-list form's optional "what can you dive?" select.
const TRIP_PAGE_NAMESPACES = [
  "booking",
  "bookingGear",
  "common",
  "course",
  "fallback",
  "findMyBooking",
  "participants",
  "party",
  "rental",
  "trip",
] as const;

/** A boat's depths for the junior rule beside a child's age; a course states its own. */
function juniorFacts(
  trip: Trip,
  briefings: readonly { diveSite?: { maxDepthMeters: number | null } | null }[],
  depthUnit: DepthUnit,
) {
  if (trip.course) return undefined;
  const depths = briefings.flatMap(({ diveSite }) =>
    diveSite?.maxDepthMeters ? [diveSite.maxDepthMeters] : [],
  );
  return { deepestSiteMeters: depths.length > 0 ? Math.max(...depths) : null, depthUnit };
}

/** Prefill a date request for a group larger than the seats still available. */
function groupRequestFor(shop: Shop, trip: Trip, remaining: number) {
  if (!shop.dateRequestsEnabled) return undefined;
  return publicGroupRequestPath(shop.slug, {
    title: trip.title,
    date: shopDayOf(trip.startsAt, shop.timezone),
    count: remaining + 1,
  });
}

/** Also the framed page, `embed/trip/[id]`, which sets `isEmbed`: never the query (ADR 20260726-schedule-embed). */
export async function TripDetailPage({
  params,
  searchParams,
  isEmbed = false,
}: {
  params: Promise<{ shopSlug: string; id: string }>;
  searchParams: Promise<{
    booking?: string;
    partySize?: string | string[];
    interest?: string;
    error?: string;
    /** Stripe's cancel return, embed only — see `EmbedBookedNotice`. */
    pay?: string;
    /** A diver's own handoff (ADR 20260906-before-you-ask, decision 3). */
    handoff?: string | string[];
    sent?: string;
  }>;
  /** True only from `embed/trip/[id]`: the compact surface, with no chrome back to a schedule. */
  isEmbed?: boolean;
}) {
  await connectionForRoute(isEmbed ? "/s/[shopSlug]/embed/trip/[id]" : "/s/[shopSlug]/trips/[id]");
  const { shopSlug, id: tripId } = await params;
  // An unparseable id names no row. Guarded here rather than in the query
  // helper: comparing junk against a `uuid` column raises in Postgres, so
  // without this the page 500s where its own notFound() belongs.
  if (!uuidParam(tripId)) notFound();
  const {
    booking: bookingToken,
    partySize: requestedPartySize,
    interest: interestId,
    error,
    pay,
    handoff: handoffParam,
    sent,
  } = await searchParams;
  // One string or nothing: a repeated `?handoff=` arrives as an array, and an
  // array must read as no handoff rather than reach the hasher.
  const handoffToken = typeof handoffParam === "string" ? handoffParam : null;
  const db = await getDb();
  const shop = await shopBySlugCached(shopSlug);
  if (!shop) notFound();
  // What this visitor's device asked for, falling back to the shop's own
  // default — DiveDay never asks (docs ADR 20260729-diver-copy-localization).
  const locale = await requestLocale(shop.defaultLocale);
  // The units this visitor thinks in, after the shop's (fifth-loop ideas, item 22).
  const readerUnits = await requestReaderUnits(locale);
  // Every list price on this page is in the shop's own currency — a Cozumel
  // shop quotes pesos. Amounts a diver has already *paid* keep the currency
  // stored on their payment row instead (docs ADR 20260731-shop-currency).
  const shopCurrency = toShopCurrency(shop.currency);
  const t = diverTranslator(locale);
  if (sent === "1") return <BookingSentLanding t={t} />;
  const session = auth();
  const now = nowDate();
  const {
    trip,
    tripDives,
    meetingDays,
    crewLanguages,
    publicCrew,
    changeEvents,
    knownDiver,
    confirmed,
    waitlistConfirmation,
    briefing,
    requirement,
    siteRequirement,
    payment,
    mailState,
    paymentUrl,
    board,
    reviewAggregate,
    run,
    readinessLink,
  } = await readTripPage(db, shop, {
    tripId,
    isEmbed,
    bookingToken,
    interestId,
    handoffToken,
    payDue: pay === "due",
    session,
    now,
  });
  if (!trip || trip.isRehearsal) notFound();
  // A cancelled trip gets its own soft landing (task 13) rather than the same
  // bare `notFound()` as a typo'd URL — a diver who followed a saved or
  // shared link into a since-cancelled departure gets told what happened and
  // a way back, not a dead end. Nothing past this point (booking, forecast,
  // dive briefings) applies to a cancelled departure, so it renders before
  // any of that is fetched.
  if (trip.status === "cancelled") {
    return (
      <CancelledTripLanding
        locale={locale}
        timeZone={shop.timezone}
        isEmbed={isEmbed}
        shopSlug={shopSlug}
        contactEmail={shop.contactEmail}
        staffPreviewBar={null}
        t={t}
      />
    );
  }
  // Public conditions off drops only the automated outlook (`publicForecast`).
  const { crewPrediction, automatedForecast } = publicForecast(shop, trip);
  const diveBriefings = dayBriefings(tripDives, briefing.extras, t);
  // The dock-day rhythm's full run stays on the thread the diver reaches after
  // booking (ADR 20260827-the-divers-thread, decision 2); "The day" carries its
  // two ends in one line (fifth-loop ideas, item 19).
  const perDiverPriceCents = perDiverBookingPriceCents(trip, trip.course);
  const { stripeAccount, payAtBooking, offerCodeField } = payment;
  // The money lines the form's one block states, resolved here so the deposit
  // and course-fee arithmetic (src/lib/money/deposits.ts, src/lib/training/courses.ts) never
  // ships to the browser — the same reason `TripTerms` is a server component.
  const { courseFeeCents, eLearningFeeCents } = bookingCourseFees(trip);
  // **What this trip asks of anybody**, read for every visitor rather than only
  // for a diver who already holds a seat. `requirement` used to be fetched
  // inside the `confirmed` branch below and passed only into
  // `BookingConfirmation` — so a trip's cert gate was first stated *after* the
  // seat was bought, and a diver who could not clear it read "4 spots left",
  // paid, and found out at the dock (DOM-M6). A trip's requirement is a
  // property of the trip: it discloses nothing about any person, so it belongs
  // above the form.
  // Course sessions are left out on purpose: a course states its own admission
  // rule on its own page, and its itinerary's gate is deliberately *not* a
  // booking gate (src/lib/bookings/trip-admission.ts) — repeating the site's demand here
  // would read as a bar on the very students the course exists to create.
  const combinedRequirement = trip.course ? null : unionRequirements(requirement, siteRequirement);
  const skip = isEmbed || confirmed || waitlistConfirmation;
  const facts = { knownDiver, handoffToken, skip, shop, trip, now, t, locale };
  const booker = await bookerPanel(db, facts, combinedRequirement);

  const inPast = trip.startsAt.getTime() <= now.getTime();
  const logEntry = inPast ? undefined : { startsAt: trip.startsAt, isCourse: !!trip.course };

  // Where this departure stands against the head count it needs, if it named
  // one. A departure that already sailed has nothing conditional left to
  // promise; a cancelled one returned far above this line, at the `status`
  // check that renders `CancelledTripNotice` instead of the booking page.
  const minimumSeats = inPast ? ({ kind: "none" } as const) : minimumSeatsState(trip, trip.booked);
  const full = isFull(trip);
  const where = { shopSlug, isEmbed, locale, timeZone: shop.timezone };
  const offersAnotherBoat = !inPast && !trip.conditionsHold && !confirmed && !waitlistConfirmation;
  const alternatives = full ? fullTripAlternatives(trip, board, where) : [];
  const worthALookRows =
    full || !offersAnotherBoat ? [] : worthALookList(trip, board, { ...where, now });
  const errorMessage = error && isErrorCode(error) ? t(ERROR_MESSAGE_KEYS[error]) : undefined;
  const tripRef = { shopSlug, tripId, embed: isEmbed };

  // One `Event` for this departure, on the canonical standalone page only —
  // the embed points its canonical here, so emitting the same graph at both
  // URLs would be the duplication the canonical exists to resolve (docs ADR
  // 20260729-booking-page-structured-data). The shop's rating rides along as
  // the organizer's `aggregateRating`.
  const structuredData = isEmbed
    ? null
    : departureJsonLd(shop, trip, perDiverPriceCents, reviewAggregate);

  const conditions = (paper: boolean) => (
    <ConditionsLine
      shop={shop}
      trip={trip}
      crewPrediction={crewPrediction}
      automatedForecast={automatedForecast}
      crewLanguages={crewLanguagesSentence(crewLanguages, locale)}
      locale={locale}
      readerUnits={readerUnits}
      paper={paper}
    />
  );
  const conditionsLine = conditions(false);
  const profile = dayProfileFacts(shop, trip, meetingDays.length, readerUnits.depth);
  const dayPlan = (
    <TripItinerary
      embed={isEmbed}
      briefings={diveBriefings}
      nextOpensOnRule={isEmbed && pitchOpensOnDoor(diveBriefings, publicCrew, !!logEntry)}
      sightings={briefing.seen}
      siteReviews={briefing.siteReviews}
      shop={shop}
      locale={locale}
      profile={profile}
      showIncludedGear={!!confirmed || inPast}
    >
      {!isEmbed ? <TripBoatPhoto db={db} shopId={shop.id} boatId={boatToName(trip)} t={t} /> : null}
    </TripItinerary>
  );

  return (
    <DiverIntlProvider locale={locale} timeZone={shop.timezone} namespaces={TRIP_PAGE_NAMESPACES}>
      <main
        className={
          isEmbed
            ? "w-full flex-1 px-3 py-4"
            : "mx-auto w-full max-w-xl flex-1 px-4 py-8 sm:px-6 sm:py-10 lg:max-w-5xl"
        }
      >
        {/* On paper the page is this sheet alone, framed or not (#2745). */}
        <TripPaperSheet
          shop={shop}
          trip={trip}
          meetingDays={meetingDays}
          locale={locale}
          t={t}
          now={now}
          status={inPast ? "sailed" : full ? "full" : null}
          minimumSeats={minimumSeats}
          conditionsLine={conditions(true)}
          requirementSentence={booker.requirementSentence}
          briefings={diveBriefings}
          profile={profile}
          bearer={Boolean(bookingToken || interestId || handoffParam)}
        />
        {structuredData ? <JsonLd data={structuredData} /> : null}
        <FlashParams params={["error", "pay"]} />
        {/* **Two columns from `lg` up.** At 1280 the column was 528px wide and
            the form stood 1,500px down, the last thing a diver reached. From
            `lg` the form and the contact line take a 25rem right-hand column
            level with the title, and the hero and the reading run down the
            left at the 528px they always had, so nothing in them (the pitch's
            tiles, their `sizes`) changes width. The section stack below joins
            this grid as `contents`; its last row is `1fr`, so a form taller
            than the reading stretches that row rather than the gaps between
            sections. A phone reads the compact itinerary before the booking fields;
            supporting wildlife and site prose stay below (public audit P2, #3140). */}
        <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_25rem] lg:grid-rows-[auto_repeat(5,auto)_1fr] lg:gap-x-12 lg:gap-y-10">
          <TripHero
            shop={shop}
            trip={trip}
            meetingDays={meetingDays}
            locale={locale}
            isEmbed={isEmbed}
            shopSlug={shopSlug}
            coverPhoto={dayCoverPhoto(diveBriefings)}
            minimumSeats={minimumSeats}
            run={run}
            t={t}
          />
          {!isEmbed ? dayPlan : null}
          {!confirmed && !inPast ? (
            <TripBookingFacts shop={shop} trip={trip} locale={locale} />
          ) : null}
          {/* The selected departure’s next action, after the compact day plan. */}
          <div
            id={confirmed || waitlistConfirmation ? undefined : "book"}
            className="mt-10 scroll-mt-4 space-y-10 lg:mt-0 lg:col-start-2 lg:row-span-7 lg:row-start-1"
          >
            <ScrollToHash onlyHash="book" />
            {confirmed ? null : conditionsLine}
            {confirmed && bookingToken ? (
              <EmbedBookedNotice
                shop={shop}
                shopSlug={shopSlug}
                locale={locale}
                trip={trip}
                confirmed={confirmed}
                readinessLink={readinessLink}
                mailState={mailState}
                payNotice={pay}
                paymentUrl={paymentUrl}
              />
            ) : waitlistConfirmation ? (
              <WaitlistConfirmation
                firstName={(waitlistConfirmation.person?.fullName ?? "").split(" ")[0]}
                shopSlug={shopSlug}
                embed={isEmbed}
              />
            ) : inPast ? (
              <TripSailedNotice shopSlug={shopSlug} embed={isEmbed} />
            ) : trip.conditionsHold ? (
              <ConditionsHoldSection />
            ) : full ? (
              <TripFullSection
                shopSlug={shopSlug}
                trip={bookingFormTrip(trip)}
                tripRef={tripRef}
                requestedPartySize={isEmbed ? 1 : schedulePartySize(requestedPartySize)}
                withAnchor={false}
                errorMessage={errorMessage}
                alternatives={alternatives}
                offerWaitlist={shop.waitlistEnabled}
                requirement={booker.requirementSentence}
                terms={<BookingFinePrint shop={shop} trip={trip} locale={locale} />}
              />
            ) : (
              <BookSpotSection
                context={{
                  trip: bookingFormTrip(trip),
                  withAnchor: false,
                  tripRef,
                  remaining: spotsRemaining(trip),
                  requestedPartySize: isEmbed ? 1 : schedulePartySize(requestedPartySize),
                  groupRequestHref: groupRequestFor(shop, trip, spotsRemaining(trip)),
                  errorMessage,
                  payAtBooking: payAtBooking && checkoutMode(stripeAccount),
                  offerCodeField,
                  perDiverPriceCents,
                  currency: shopCurrency,
                  locale,
                  timeZone: shop.timezone,
                  rentalItems: shop.rentalItems,
                  rentalPricing: shop.rentalPricing,
                  passThroughFee: parsePassThroughFee(shop.passThroughFee),
                  taxEnabled: shop.taxEnabled,
                  deskPayment: shop.deskPayment,
                  courseFeeCents,
                  eLearningFeeCents,
                  ...checkoutSeatTerms(trip, trip.course),
                  balanceDueAt: trip.startsAt,
                  terms: <BookingFinePrint shop={shop} trip={trip} locale={locale} />,
                  junior: juniorFacts(trip, diveBriefings, readerUnits.depth ?? shop.depthUnit),
                  knownDiver: booker.knownDiverPanel,
                  tripCredit: booker.tripCredit,
                  requirement: booker.requirementSentence,
                  offerHandoff: offerHandoff.bind(null, tripRef),
                }}
              />
            )}
            <TripContactLine shop={shop} t={t} />
          </div>
          <div className="mt-10 space-y-10 lg:contents lg:space-y-0">
            {isEmbed ? dayPlan : null}
            {/* **The bound** (ADR 20260904-reef-all-the-way-down, decision 1). The
                route, the rest of the field guide, the shop's
                site prose and the crew used to run down the page as five more
                beats — 5,782px at 390 before a diver was offered a seat. They are
                all still here, in this order, behind `TripPitch`'s one door. A
                feature that wants to sell harder opens that door; it does not add
                a section, and `page.composition.test.ts` is what says so. */}
            {/* The pitch and the conditions line, one block of the stack. Under
                the pitch's door the line sits flush, so its rule is the door's
                close rather than a second rule a gap below it; with no door the
                two stand a section apart. An empty block takes no room: its
                margins collapse through it. */}
            <TripSupportingDetails
              profiles={await assignedPublicStaffProfiles(db, shop.id, [trip], shop.timezone)}
              briefings={diveBriefings}
              crew={publicCrew}
              locale={locale}
              timeZone={shop.timezone}
              logEntry={logEntry}
              embed={isEmbed}
              shop={shop}
              sightings={briefing.seen}
              siteReviews={briefing.siteReviews}
            />
            {confirmed ? conditionsLine : null}
            <TripChangeLedger
              events={publicChangeEvents(changeEvents, Boolean(confirmed), trip.startsAt)}
              locale={locale}
              timeZone={shop.timezone}
              revealArrivalDetails={false}
            />
            {confirmed &&
            conditionsChangedSinceBooking(
              trip.conditionsUpdatedAt,
              confirmed.booking.conditionsBriefedAt,
            ) ? (
              <ConditionsChangedNotice locale={locale} />
            ) : null}
            <TripAlternatives alternatives={worthALookRows} locale={locale} />
            <FirstBoatAfterwards {...{ shop, trip, locale, isEmbed, now, t }} />
          </div>
        </div>
        {/* Full keeps the same sticky CTA rather than hiding it — a diver who
            scrolls to a full boat still has one obvious next step (the wait
            list), not a dead-ended thumb (task 12). Both destinations share
            the `#book` anchor: `BookSpotSection` and `TripFullSection`'s
            wait-list form each carry it. */}
        {offersAnotherBoat ? (
          <PhoneFootBar href="#book">
            {t(full ? fullFootLabel(shop) : trip.course ? "booking.enroll" : "booking.bookVerb")}
          </PhoneFootBar>
        ) : null}
      </main>
    </DiverIntlProvider>
  );
}

/**
 * Who the booking form starts from: a handoff's diver, else the signed-in
 * diver's own record with their trip credit offer and a sign-out (ADR
 * 20261125-diver-sign-in), and the trip's requirement worded against them. A
 * handoff, when there is one, already said who.
 */
async function bookerPanel(
  db: Parameters<typeof readSignedInBooker>[0],
  input: {
    knownDiver: KnownDiver | null;
    handoffToken: string | null;
    skip: unknown;
    shop: Parameters<typeof readSignedInBooker>[1]["shop"] & { slug: string; timezone: string };
    trip: Parameters<typeof readSignedInBooker>[1]["trip"] & { id: string };
    now: Date;
    t: DiverTranslator;
    locale: DiverLocale;
  },
  requirement: Parameters<typeof requirementSentenceFor>[0],
) {
  const { knownDiver, t } = input;
  const signedIn =
    knownDiver || input.skip
      ? null
      : await readSignedInBooker(db, { shop: input.shop, trip: input.trip, now: input.now });
  const panelDiver = knownDiver ?? (signedIn ? { ...signedIn.known, bookingId: "" } : null);
  const knownDiverPanel = knownDiverPanelFor(panelDiver, t, {
    handoff: knownDiver ? input.handoffToken : null,
    blankHref: `${publicTripPath(input.shop.slug, input.trip.id)}#book`,
    locale: input.locale,
    timeZone: input.shop.timezone,
  });
  return {
    knownDiverPanel:
      knownDiverPanel && signedIn
        ? { ...knownDiverPanel, signOut: signOutDiverAction.bind(null, input.shop.slug) }
        : knownDiverPanel,
    tripCredit: signedIn?.tripCredit ?? null,
    requirementSentence: requirementSentenceFor(
      requirement,
      t,
      input.locale,
      knownDiver ?? signedIn?.known ?? null,
    ),
  };
}
