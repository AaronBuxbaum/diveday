import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { signOutDiverAction } from "@/app/actions/diver-sign-out";
import { FlashParams } from "@/components/FlashParams";
import { JsonLd } from "@/components/JsonLd";
import { PhoneFootBar } from "@/components/PhoneFootBar";
import { ScrollToHash } from "@/components/ScrollToHash";
import { TripChangeLedger } from "@/components/TripChangeLedger";
import { auth } from "@/db/accounts/auth";
import { getDb } from "@/db/client";
import type { KnownDiver } from "@/features/bookings/booking-handoff";
import { connectionForRoute } from "@/features/platform/render-connection";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { assignedPublicStaffProfiles } from "@/features/public-site/public-staff-profiles";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import { requestLocale, requestReaderUnits } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import { uuidParam } from "@/lib/platform/uuid";
import { publicTripPath } from "@/lib/public-site/public-routes";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { boatToName, conditionsChangedSinceBooking } from "@/lib/sites/diver-planning";
import { nowDate } from "@/lib/time/clock";
import { perDiverBookingPriceCents } from "@/lib/training/courses";
import { minimumSeatsState } from "@/lib/trips/minimum-seats";
import { isFull, schedulePartySize } from "@/lib/trips/trips";
import { unionRequirements } from "@/lib/waivers/requirement";
import { BookingSentLanding } from "./_components/BookingSentLanding";
import { CancelledTripLanding } from "./_components/CancelledTripLanding";
import { ConditionsChangedNotice } from "./_components/ConditionsChangedNotice";
import { ConditionsLine } from "./_components/ConditionsLine";
import { crewLanguagesSentence } from "./_components/crew-languages";
import { FirstBoatAfterwards } from "./_components/FirstBoatAfterwards";
import { knownDiverPanelFor } from "./_components/known-diver-lines";
import { fullTripAlternatives, worthALookList } from "./_components/other-boats";
import { TripAlternatives } from "./_components/TripAlternatives";
import { TripBookingFacts } from "./_components/TripBookingFacts";
import { TripBookingSlot, type TripBookingView } from "./_components/TripBookingSlot";
import { TripContactLine } from "./_components/TripContactLine";
import { type DayProfileFacts, dayCoverPhoto, dayProfileFacts } from "./_components/TripDayPlan";
import { TripItinerary, TripSupportingDetails } from "./_components/TripDaySections";
import { TripBoatPhoto, TripHero } from "./_components/TripHero";
import { TripPaperSheet } from "./_components/TripPaperSheet";
import { pitchOpensOnDoor } from "./_components/TripPitch";
import type { DiveBriefing, Trip } from "./_components/types";
import { dayBriefings } from "./_lib/day-briefings";
import { departureJsonLd } from "./_lib/departure-json-ld";
import { fullFootLabel } from "./_lib/foot-bar-label";
import { readTripPage } from "./_lib/page-reads";
import { publicChangeEvents } from "./_lib/public-change-events";
import { publicForecast } from "./_lib/public-forecast";
import { requirementSentenceFor } from "./_lib/requirement-sentence";
import { readSignedInBooker } from "./_lib/signed-in-diver";

// The booking form and its sibling notices are Client Components, so the shop's locale and messages
// have to cross the boundary explicitly — see src/i18n/settings.ts for why the locale isn't in the
// URL. The namespace list is the union of every Client Component this subtree can render
// (TripActions, BookingSections' several outcome sections + the BookingPartyFields it shares with
// the wait list, RentalFitForm reached through BookingConfirmation) — see each's
// `useTranslations(...)` call.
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
  // An unparseable id names no row.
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
  // The units this visitor thinks in, after the shop's.
  const readerUnits = await requestReaderUnits(locale);
  const t = diverTranslator(locale);
  if (sent === "1") return <BookingSentLanding t={t} />;
  const session = auth();
  const now = nowDate();
  const page = await readTripPage(db, shop, {
    tripId,
    isEmbed,
    bookingToken,
    interestId,
    handoffToken,
    payDue: pay === "due",
    session,
    now,
  });
  const { trip, tripDives, knownDiver, confirmed, waitlistConfirmation, briefing } = page;
  if (!trip || trip.isRehearsal) notFound();
  // A cancelled trip gets its own soft landing rather than the same bare `notFound()` as a typo'd
  // URL — a diver who followed a saved or shared link into a since-cancelled departure gets told
  // what happened and a way back, not a dead end.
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
  const diveBriefings = dayBriefings(tripDives, briefing.extras, t);
  // **What this trip asks of anybody**, read for every visitor rather than only for a diver who
  // already holds a seat.
  const combinedRequirement = trip.course
    ? null
    : unionRequirements(page.requirement, page.siteRequirement);
  const skip = isEmbed || confirmed || waitlistConfirmation;
  const facts = { knownDiver, handoffToken, skip, shop, trip, now, t, locale };
  const booker = await bookerPanel(db, facts, combinedRequirement);

  const inPast = trip.startsAt.getTime() <= now.getTime();
  const full = isFull(trip);
  const where = { shopSlug, isEmbed, locale, timeZone: shop.timezone };
  const view = {
    shop,
    trip,
    page,
    booker,
    isEmbed,
    locale,
    t,
    inPast,
    full,
    bookingToken,
    pay,
    error,
    partySize: isEmbed ? 1 : schedulePartySize(requestedPartySize),
    alternatives: full ? fullTripAlternatives(trip, page.board, where) : [],
    junior: juniorFacts(trip, diveBriefings, readerUnits.depth ?? shop.depthUnit),
    now,
    readerUnits,
    diveBriefings,
    bearer: Boolean(bookingToken || interestId || handoffParam),
  };
  const profiles = await assignedPublicStaffProfiles(db, shop.id, [trip], shop.timezone);
  return (
    <TripPageBody
      view={view}
      profiles={profiles}
      boatPhoto={
        isEmbed ? null : <TripBoatPhoto db={db} shopId={shop.id} boatId={boatToName(trip)} t={t} />
      }
    />
  );
}

type TripPage = Awaited<ReturnType<typeof readTripPage>>;

type TripView = TripBookingView & {
  page: TripPage;
  now: Date;
  readerUnits: Awaited<ReturnType<typeof requestReaderUnits>>;
  diveBriefings: DiveBriefing[];
  /** The URL carries a booking, wait-list or handoff link. */
  bearer: boolean;
};

type LogEntry = { startsAt: Date; isCourse: boolean } | undefined;

function TripConditions({ view, paper }: { view: TripView; paper: boolean }) {
  const { shop, trip, locale, readerUnits } = view;
  // Public conditions off drops only the automated outlook (`publicForecast`).
  const { crewPrediction, automatedForecast } = publicForecast(shop, trip);
  return (
    <ConditionsLine
      shop={shop}
      trip={trip}
      crewPrediction={crewPrediction}
      automatedForecast={automatedForecast}
      crewLanguages={crewLanguagesSentence(view.page.crewLanguages, locale)}
      locale={locale}
      readerUnits={readerUnits}
      paper={paper}
    />
  );
}

// The dock-day rhythm's full run stays on the thread the diver reaches after booking (ADR
// 20260827-the-divers-thread, decision 2); "The day" carries its two ends in one line.
function TripDay({
  view,
  profile,
  logEntry,
  boatPhoto,
}: {
  view: TripView;
  profile: DayProfileFacts;
  logEntry: LogEntry;
  boatPhoto: ReactNode;
}) {
  const { shop, isEmbed, locale, diveBriefings, inPast } = view;
  const { briefing, publicCrew, confirmed } = view.page;
  return (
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
      {boatPhoto}
    </TripItinerary>
  );
}

/**
 * **The bound** (ADR 20260904-reef-all-the-way-down, decision 1). The
 * route, the rest of the field guide, the shop's
 * site prose and the crew used to run down the page as five more
 * beats — 5,782px at 390 before a diver was offered a seat. They are
 * all still here, in this order, behind `TripPitch`'s one door. A
 * feature that wants to sell harder opens that door; it does not add
 * a section.
 */
function TripFurtherReading({
  view,
  profiles,
  logEntry,
  conditionsLine,
}: {
  view: TripView;
  profiles: Awaited<ReturnType<typeof assignedPublicStaffProfiles>>;
  logEntry: LogEntry;
  conditionsLine: ReactNode;
}) {
  const { shop, trip, isEmbed, locale, diveBriefings } = view;
  const { briefing, publicCrew, changeEvents, confirmed } = view.page;
  return (
    <>
      <TripSupportingDetails
        profiles={profiles}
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
    </>
  );
}

function TripPageBody({
  view,
  profiles,
  boatPhoto,
}: {
  view: TripView;
  profiles: Awaited<ReturnType<typeof assignedPublicStaffProfiles>>;
  boatPhoto: ReactNode;
}) {
  const { shop, trip, booker, isEmbed, locale, t, now, inPast, full, readerUnits, diveBriefings } =
    view;
  const { meetingDays, confirmed, waitlistConfirmation, board, reviewAggregate, run } = view.page;
  const shopSlug = shop.slug;
  const logEntry = inPast ? undefined : { startsAt: trip.startsAt, isCourse: !!trip.course };

  // Where this departure stands against the head count it needs, if it named one.
  const minimumSeats = inPast ? ({ kind: "none" } as const) : minimumSeatsState(trip, trip.booked);
  const where = { shopSlug, isEmbed, locale, timeZone: shop.timezone };
  const offersAnotherBoat = !inPast && !trip.conditionsHold && !confirmed && !waitlistConfirmation;
  const worthALookRows =
    full || !offersAnotherBoat ? [] : worthALookList(trip, board, { ...where, now });
  // One `Event` for this departure, on the canonical standalone page only — the embed points its
  // canonical here, so emitting the same graph at both URLs would be the duplication the canonical
  // exists to resolve (docs ADR 20260729-booking-page-structured-data).
  const structuredData = isEmbed
    ? null
    : departureJsonLd(shop, trip, perDiverBookingPriceCents(trip, trip.course), reviewAggregate);

  const conditionsLine = <TripConditions view={view} paper={false} />;
  const profile = dayProfileFacts(shop, trip, meetingDays.length, readerUnits.depth);
  const dayPlan = (
    <TripDay view={view} profile={profile} logEntry={logEntry} boatPhoto={boatPhoto} />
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
        <TripPaperSheet
          shop={shop}
          trip={trip}
          meetingDays={meetingDays}
          locale={locale}
          t={t}
          now={now}
          status={inPast ? "sailed" : full ? "full" : null}
          minimumSeats={minimumSeats}
          conditionsLine={<TripConditions view={view} paper />}
          requirementSentence={booker.requirementSentence}
          briefings={diveBriefings}
          profile={profile}
          bearer={view.bearer}
        />
        {structuredData ? <JsonLd data={structuredData} /> : null}
        <FlashParams params={["error", "pay"]} />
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
          <div
            id={confirmed || waitlistConfirmation ? undefined : "book"}
            className="mt-10 scroll-mt-4 space-y-10 lg:mt-0 lg:col-start-2 lg:row-span-7 lg:row-start-1"
          >
            <ScrollToHash onlyHash="book" />
            {confirmed ? null : conditionsLine}
            <TripBookingSlot view={view} />
            <TripContactLine shop={shop} t={t} />
          </div>
          <div className="mt-10 space-y-10 lg:contents lg:space-y-0">
            {isEmbed ? dayPlan : null}
            <TripFurtherReading
              view={view}
              profiles={profiles}
              logEntry={logEntry}
              conditionsLine={conditionsLine}
            />
            <TripAlternatives alternatives={worthALookRows} locale={locale} />
            <FirstBoatAfterwards {...{ shop, trip, locale, isEmbed, now, t }} />
          </div>
        </div>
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
 * Who the booking form starts from: a handoff's diver, else the signed-in diver's own record with
 * their trip credit offer and a sign-out (ADR 20261125-diver-sign-in), and the trip's requirement
 * worded against them.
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
