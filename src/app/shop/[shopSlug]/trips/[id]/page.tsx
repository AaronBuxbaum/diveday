import { notFound } from "next/navigation";
import { after } from "next/server";
import { FlashParams } from "@/components/FlashParams";
import { PageBodyHydrated } from "@/components/PageBodyHydrated";
import { requireShopSurface } from "@/features/accounts/session";
import { readTripPage } from "@/features/trips/trip-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { reportRenderQueries } from "@/lib/platform/observability/query-timing";
import { shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import { finalHomeSaid, tripPhaseOf } from "@/lib/trips/trip-phase";
import { acceptsNewDivers } from "@/lib/trips/trips";
import { callOffShown } from "./_components/call-off-shown";
import { departureConditionReads } from "./_components/departure-conditions";
import { departureStateOf } from "./_components/departure-states";
import { detailsReadRows } from "./_components/details-rows";
import { BuddyTeamsCard } from "./_components/phases/BuddyTeamsCard";
import { CheckInPhase } from "./_components/phases/CheckInPhase";
import { EditTrip } from "./_components/phases/EditTrip";
import { FillingPhase } from "./_components/phases/FillingPhase";
import { PhaseHeading } from "./_components/phases/PhaseHeading";
import { phaseSlots } from "./_components/phases/phase-slots";
import { ReadyPhase } from "./_components/phases/ReadyPhase";
import { WaterPhase } from "./_components/phases/WaterPhase";
import { WrappedPhase } from "./_components/phases/WrappedPhase";
import { TripCancellation } from "./_components/TripCancellation";
import { TripDeskConnectivity } from "./_components/TripDeskConnectivity";
import { TripGuestList } from "./_components/TripGuestList";
import { TripHeader } from "./_components/TripHeader";
import { TripNoticeBanner } from "./_components/TripNoticeBanner";
import { TripPhaseStrip } from "./_components/TripPhaseStrip";
import { TripRosterContent } from "./_components/TripRosterContent";
import { rollCallPlace, tripFrame } from "./_components/trip-frame";
import { showsEditTrip } from "./_components/trip-notice-views";
import { tripPageNotices } from "./_components/trip-page-asks";
import { type TripPageSearchParams, tripFlashParams } from "./_components/trip-search-params";
import { readBesideManifest } from "./_lib/read-beside-manifest";
import { readStaffGates } from "./_lib/staff-gates";

// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous (issue 1446) that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.
export const instant = true;

export { departureMetadata as generateMetadata } from "./_components/departure-states";

/**
 * **The Trip page as The Clock** (ADR 20261117-trip-page-clock): the header,
 * the five-phase strip, one sentence, then one phase's panel, picked by
 * `?phase=` or, absent it, the phase the trip is in now; `?view=edit` is Edit
 * trip. Preserves the trip identity from 20260919-one-idea.
 */
export default async function ManageTripPage({
  params,
  searchParams,
}: {
  params: Promise<{ shopSlug: string; id: string }>;
  searchParams: Promise<TripPageSearchParams>;
}) {
  const [
    { shopSlug, id: tripId },
    {
      notice,
      bid,
      diverq,
      form,
      noteId,
      confirmName,
      confirmEmail,
      confirmPhone,
      view,
      phase: askedPhase,
      held,
      tell,
      buddies,
      buddyError,
      ...rest
    },
  ] = await Promise.all([params, searchParams]);
  // An unparseable UUID must not reach Postgres.
  if (!uuidParam(tripId)) notFound();
  const state = await departureStateOf(shopSlug, tripId, { ...rest, notice });
  if (state) return state;
  const { session, db, shop } = await requireShopSurface(shopSlug);
  reportRenderQueries("/shop/[shopSlug]/trips/[id]", after);
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const now = nowDate();
  const reading = readTripPage(db, shop, tripId, {
    session,
    filters: { diverQuery: diverq, confirmName },
  });
  const [manifest, staffGates] = await Promise.all([
    reading.manifest,
    readStaffGates(db, shop.id, session.user.personId),
  ]);
  if (!manifest) notFound();
  const {
    overview,
    coursePulse,
    guests,
    stage: stageReading,
    can: { refund: mayWriteOffPayment, retireMedicalRefusal: mayRetireRefusal },
  } = manifest;
  const {
    trip,
    cancelled,
    pulseNeeded,
    tripDiveList,
    scheduleDays,
    canConfigure,
    blowoutCalled,
    boatClashes,
  } = overview;
  // One hull, one departure at a time (H-20260916-may-one-hull-carry, issue #1780). A called-off
  // departure holds no hull, and `boatClashes` answers nothing for one anyway.

  const { tripNotice, lifecycleStatus, rootPageNotice, rosterPageNotice } = tripPageNotices({
    // `count`, `gate` and the yard day `on` ride in `rest`.
    ...rest,
    notice,
    form,
    tripId,
    locale,
    bid,
    roster: guests.roster,
    t,
  });

  const showDetails = showsEditTrip(view, rest.add, tripNotice);
  const lifecycle = {
    ...trip,
    now,
    timeZone: shop.timezone,
    stage: stageReading,
    cancelled: false,
    meetingWindows: scheduleDays,
  };
  // A cancelled departure's plan is closed with it (`tripDetailsAreEditable`).
  const detailsEditable = !cancelled && tripPhaseOf(lifecycle) !== "back";
  const mayChangeDeparture = callOffShown({
    ...{ cancelled, homeSaid: finalHomeSaid(lifecycle), startsAt: trip.startsAt, now },
  });
  const acceptsDivers = acceptsNewDivers(trip, now);
  const readRows = detailsReadRows({ db, shop, overview, t, locale, shown: showDetails });
  // **Every read after the manifest, at once** (desk-ops-05; `readBesideManifest`).
  const [
    details,
    { sailed, desk, record, unaccounted },
    rosterActions,
    { paymentMarkRetry, partyPreview },
    boat,
    addBand,
  ] = await readBesideManifest({
    ...{ db, shop, shopSlug, tripId, trip, overview, reading, now, locale, t },
    ...{ showDetails, stageReading, cancelled, scheduleDays, mayRetireRefusal },
    ...{ notice, bid, diverq, rest },
  });

  const frame = tripFrame({
    clock: { ...lifecycle, cancelled },
    trip,
    shop,
    roster: guests.roster,
    readiness: guests.byBooking.readiness,
    notBack: unaccounted.size,
    askedPhase,
    boatName: boat?.name,
    locale,
    t,
  });
  const tripPath = shopPath(shopSlug, "trips", tripId);
  const { automatedForecast, tideLines } = departureConditionReads({
    showDetails: showDetails || frame.shown === "ready" || frame.shown === "checkin",
    trip,
    tripDiveList,
    scheduleDayCount: scheduleDays.length,
    shop,
    locale,
    t,
  });

  const slots = phaseSlots({
    ...{ frame, overview, shop, shopSlug, tripId, now, locale, t },
    gearToPack: reading.gearToPack,
    water: { automatedForecast, tideLines },
    mayCallOff: mayChangeDeparture,
  });

  const guestList = showDetails ? null : (
    <TripGuestList
      deskOpen={Boolean(desk)}
      overview={overview}
      showMinimum={pulseNeeded && !sailed}
      coursePulse={coursePulse}
      shopSlug={shopSlug}
      tripId={tripId}
      locale={locale}
      timeZone={shop.timezone}
      t={t}
      roster={
        <TripRosterContent
          context={{
            phase: slots.phase,
            tripFixes: slots.fixes,
            afterReady: slots.afterReady,
            soldElsewhere: frame.soldElsewhere,
            addGuestHref: `${tripPath}?phase=${frame.shown}&add=1#add-a-booking`,
            arrival: desk?.arrival,
            // The rebooking record belongs to Wrapped up, not to a look back at an earlier phase.
            record: frame.lookBack ? undefined : record,
            inWaterCrew: overview.crew.inWaterCrew,
            addBand,
            acceptsDivers,
            guests,
            shopSlug,
            shopName: shop.name,
            locale,
            timezone: shop.timezone,
            shopRentalItems: shop.rentalItems,
            offersHotelPickup: shop.offersHotelPickup,
            tripNotice,
            pageNotice: rosterPageNotice,
            noteDeleted: noteId ? { noteId } : undefined,
            confirmName,
            confirmEmail,
            confirmPhone,
            undoBookingId:
              notice?.startsWith("booking-removed") && notice !== "booking-removed-refunded"
                ? bid
                : undefined,
            // Keep refused booking operations open at their source row.
            keepOpenBookingId: notice?.startsWith("booking-removed") ? undefined : bid,
            paymentMarkRetry,
            partyPreview,
            // The one paper-release refusal with a way through (issue #1573), scoped to
            // the seat it named, so a roster of minors does not all sprout the confirmation.
            namesakeRefusedBookingId: notice === "waiver-guardian-name" ? bid : undefined,
            participantTypeCertBookingId:
              notice === "participant-type-cert" && staffGates.mayOverrideCertBlock
                ? bid
                : undefined,
            mayWriteOffPayment,
            currency: shop.currency,
            ...staffGates,
            actions: rosterActions,
          }}
        />
      }
    />
  );
  const phase = {
    record: { context: { db, shop, session }, tripId, locale, t },
    ...{ sentence: frame.sentence, cancelled },
  };
  const rollCall = rollCallPlace({
    ...{ door: frame.rollCallDoor, editing: showDetails, cancelled, shown: frame.shown },
  });
  const buddyArgs = { tripId, locale, t, buddyError, context: { db, shop, session } };
  return (
    <>
      <FlashParams params={tripFlashParams({ held, form })} />
      <div className="space-y-6 sm:space-y-10">
        <TripHeader
          {...{ trip, shopSlug, tripId, locale, t, facts: frame.facts, timeZone: shop.timezone }}
          rollCall={rollCall}
          addGuest={acceptsDivers && frame.capacity > trip.booked}
          reportIncident={manifest.can.reportIncident}
        />
        <PhaseHeading
          {...{ frame, showDetails, cancelled, guests, tripPath, meta: slots.facts }}
          fill={acceptsDivers && !addBand.open && { mayOffer: staffGates.mayInviteFromWaitlist }}
          record={phase.record}
          notBack={unaccounted.size}
          rollCallHero={rollCall === "hero"}
          strip={
            <TripPhaseStrip
              {...{ shopSlug, tripId }}
              current={frame.current}
              shown={frame.shown}
              copy={frame.strip}
            />
          }
        />
        {desk ? <TripDeskConnectivity active t={t} /> : null}
        <TripNoticeBanner notice={rootPageNotice} locale={locale} />

        <TripCancellation
          {...{ cancelled, canConfigure, blowoutCalled, lifecycleStatus, shopSlug, tripId, t }}
          {...{ cancelledAt: trip.cancelledAt, scheduledFor: frame.sentence.sub, locale }}
          timeZone={shop.timezone}
        />

        {details ? (
          <EditTrip
            doneHref={tripPath}
            context={{
              overview,
              liveBoatClashes: cancelled ? [] : boatClashes,
              shop,
              shopSlug,
              tripId,
              locale,
              t,
              tripNotice,
              shopBoats: details.boats,
              shopLenses: details.lenses,
              automatedForecast,
              tideLines,
              held: held ? { id: held, section: form } : undefined,
              tell,
              refundsHeld: !mayWriteOffPayment,
              detailsEditable,
            }}
            readRows={await readRows}
            db={db}
            personId={session.user.personId}
            guests={guests}
            mayDiscount={staffGates.mayDiscount}
            mayChangeDeparture={mayChangeDeparture}
            lifecycleStatus={lifecycleStatus}
          />
        ) : frame.shown === "filling" ? (
          <FillingPhase guests={guestList} />
        ) : frame.shown === "ready" ? (
          <ReadyPhase
            {...{ ...phase, guests: guestList, deskOpen: Boolean(desk) }}
            prep={slots.panel}
            buddies={<BuddyTeamsCard {...buddyArgs} surface="ready" open={buddies === "open"} />}
          />
        ) : frame.shown === "checkin" ? (
          <CheckInPhase
            record={phase.record}
            guests={guestList}
            quiet={slots.panel}
            buddies={<BuddyTeamsCard {...buddyArgs} surface="checkin" open={buddies === "open"} />}
          />
        ) : frame.shown === "water" ? (
          <WaterPhase guests={guestList} {...phase} door={rollCall === "hero"} />
        ) : (
          <WrappedPhase guests={guestList} roster={guests} {...phase} />
        )}
      </div>
      <PageBodyHydrated />
    </>
  );
}
