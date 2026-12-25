import { after } from "next/server";
import { FlashParams } from "@/components/FlashParams";
import { PageBodyHydrated } from "@/components/PageBodyHydrated";
import { reportRenderQueries } from "@/lib/platform/observability/query-timing";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { BackOnOffer } from "./_components/BackOnOffer";
import { departureStateOf } from "./_components/departure-states";
import { EditTrip } from "./_components/phases/EditTrip";
import { PhaseHeading } from "./_components/phases/PhaseHeading";
import { phasePanel } from "./_components/phases/phase-panel";
import { TripCancellation } from "./_components/TripCancellation";
import { TripDeskConnectivity } from "./_components/TripDeskConnectivity";
import { TripGuestList } from "./_components/TripGuestList";
import { TripHeader } from "./_components/TripHeader";
import { TripNoticeBanner } from "./_components/TripNoticeBanner";
import { TripPhaseStrip } from "./_components/TripPhaseStrip";
import { TripRosterContent } from "./_components/TripRosterContent";
import { type TripPageSearchParams, tripFlashParams } from "./_components/trip-search-params";
import { type DeparturePage, readDeparturePage } from "./_lib/read-departure-page";

function noticedSeat({
  notice,
  bid,
  mayOverrideCertBlock,
}: {
  notice: string | undefined;
  bid: string | undefined;
  mayOverrideCertBlock: boolean;
}) {
  return {
    undoBookingId:
      notice?.startsWith("booking-removed") && notice !== "booking-removed-refunded"
        ? bid
        : undefined,
    // Keep refused booking operations open at their source row.
    keepOpenBookingId: notice?.startsWith("booking-removed") ? undefined : bid,
    // The one paper-release refusal with a way through, scoped to
    // the seat it named, so a roster of minors does not all sprout the confirmation.
    namesakeRefusedBookingId: notice === "waiver-guardian-name" ? bid : undefined,
    participantTypeCertBookingId:
      notice === "participant-type-cert" && mayOverrideCertBlock ? bid : undefined,
  };
}

function guestListOf(page: DeparturePage, asked: TripPageSearchParams) {
  const { shop, shopSlug, tripId, tripPath, locale, t, manifest, staffGates } = page;
  const { slots, frame, desk, addBand, tripNotice } = page;
  const { overview, guests } = manifest;
  const { noteId, confirmName, confirmEmail, confirmPhone, notice, bid } = asked;
  return (
    <TripGuestList
      deskOpen={Boolean(desk)}
      overview={overview}
      showMinimum={overview.pulseNeeded && !page.sailed}
      coursePulse={manifest.coursePulse}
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
            record: frame.lookBack ? undefined : page.record,
            inWaterCrew: overview.crew.inWaterCrew,
            addBand,
            acceptsDivers: page.acceptsDivers,
            guests,
            shopSlug,
            shopName: shop.name,
            locale,
            timezone: shop.timezone,
            shopRentalItems: shop.rentalItems,
            offersHotelPickup: shop.offersHotelPickup,
            tripNotice,
            pageNotice: page.rosterPageNotice,
            noteDeleted: noteId ? { noteId } : undefined,
            confirmName,
            confirmEmail,
            confirmPhone,
            paymentMarkRetry: page.paymentMarkRetry,
            partyPreview: page.partyPreview,
            ...noticedSeat({ notice, bid, mayOverrideCertBlock: staffGates.mayOverrideCertBlock }),
            mayWriteOffPayment: manifest.can.refund,
            currency: shop.currency,
            ...staffGates,
            actions: page.rosterActions,
          }}
        />
      }
    />
  );
}

async function editTripOf(
  page: DeparturePage,
  details: NonNullable<DeparturePage["details"]>,
  { held, form, tell }: TripPageSearchParams,
) {
  const { db, shop, shopSlug, tripId, locale, t, manifest } = page;
  const { overview } = manifest;
  return (
    <EditTrip
      doneHref={page.tripPath}
      context={{
        overview,
        liveBoatClashes: overview.cancelled ? [] : overview.boatClashes,
        shop,
        shopSlug,
        tripId,
        locale,
        t,
        tripNotice: page.tripNotice,
        shopBoats: details.boats,
        shopLenses: details.lenses,
        automatedForecast: page.automatedForecast,
        tideLines: page.tideLines,
        held: held ? { id: held, section: form } : undefined,
        tell,
        refundsHeld: !manifest.can.refund,
        detailsEditable: page.detailsEditable,
      }}
      readRows={await page.readRows}
      db={db}
      personId={page.session.user.personId}
      guests={manifest.guests}
      mayDiscount={page.staffGates.mayDiscount}
      mayChangeDeparture={page.mayChangeDeparture}
      lifecycleStatus={page.lifecycleStatus}
    />
  );
}

/**
 * **The Trip page as The Clock** (ADR 20261117-trip-page-clock): the header, the five-phase strip,
 * one sentence, then one phase's panel, picked by `?phase=` or, absent it, the phase the trip is in
 * now; `?view=edit` is Edit trip.
 */
export async function ManageTripPageBody(
  props: StaffPageBodyProps<{ shopSlug: string; id: string }, TripPageSearchParams>,
) {
  const { searchParams: asked } = props;
  const state = await departureStateOf(props.params.shopSlug, props.params.id, asked);
  if (state) return state;
  reportRenderQueries("/shop/[shopSlug]/trips/[id]", after);
  const page = await readDeparturePage(props);
  const { session, db, shop, shopSlug, tripId, locale, t, manifest, staffGates } = page;
  const { frame, slots, desk, details, acceptsDivers, notBack, showDetails, rollCall } = page;
  const { overview, guests } = manifest;
  const { trip, cancelled, canConfigure, blowoutCalled } = overview;
  const phase = {
    record: { context: { db, shop, session }, tripId, locale, t },
    ...{ sentence: frame.sentence, cancelled },
  };
  return (
    <>
      <FlashParams params={tripFlashParams({ held: asked.held, form: asked.form })} />
      <div className="space-y-6 sm:space-y-10">
        <TripHeader
          {...{ trip, shopSlug, tripId, t, facts: frame.facts }}
          rollCall={rollCall}
          addGuest={acceptsDivers && frame.capacity > trip.booked}
          reportIncident={manifest.can.reportIncident}
        />
        <PhaseHeading
          {...{ frame, showDetails, cancelled, guests, tripPath: page.tripPath, meta: slots.facts }}
          fill={
            acceptsDivers && !page.addBand.open && { mayOffer: staffGates.mayInviteFromWaitlist }
          }
          record={phase.record}
          notBack={notBack}
          rollCallHero={rollCall === "hero"}
          strip={
            <TripPhaseStrip
              {...{ shopSlug, tripId }}
              current={frame.current}
              shown={frame.shown}
              whens={frame.strip}
              t={t}
            />
          }
        />
        {desk ? <TripDeskConnectivity active t={t} /> : null}
        <TripNoticeBanner notice={page.rootPageNotice} locale={locale} />

        <TripCancellation
          {...{
            canConfigure,
            blowoutCalled,
            lifecycleStatus: page.lifecycleStatus,
            shopSlug,
            tripId,
            t,
          }}
          {...{ cancelledAt: trip.cancelledAt, scheduledFor: frame.sentence.sub, locale }}
          timeZone={shop.timezone}
        />
        {canConfigure && trip.backOnUntoldAt ? (
          <BackOnOffer {...{ db, tripId, locale, t }} shopId={shop.id} timeZone={shop.timezone} />
        ) : null}

        {details
          ? await editTripOf(page, details, asked)
          : phasePanel({
              shown: frame.shown,
              guests: showDetails ? null : guestListOf(page, asked),
              roster: guests,
              quiet: slots.panel,
              deskOpen: Boolean(desk),
              buddies: { open: asked.buddies === "open", error: asked.buddyError },
              rollCallHero: rollCall === "hero",
              ...phase,
            })}
      </div>
      <PageBodyHydrated />
    </>
  );
}
