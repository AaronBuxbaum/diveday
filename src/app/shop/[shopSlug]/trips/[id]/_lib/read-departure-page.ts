import { notFound } from "next/navigation";
import { readTripPage } from "@/features/trips/trip-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import { finalHomeSaid, tripPhaseOf } from "@/lib/trips/trip-phase";
import { acceptsNewDivers } from "@/lib/trips/trips";
import type { StaffPageBodyProps } from "../../../_components/declare-staff-page";
import { callOffShown } from "../_components/call-off-shown";
import { departureConditionReads } from "../_components/departure-conditions";
import { detailsReadRows } from "../_components/details-rows";
import { phaseSlots } from "../_components/phases/phase-slots";
import { rollCallPlace, tripFrame } from "../_components/trip-frame";
import { showsEditTrip } from "../_components/trip-notice-views";
import { tripPageNotices } from "../_components/trip-page-asks";
import type { TripPageSearchParams } from "../_components/trip-search-params";
import { readBesideManifest } from "./read-beside-manifest";
import { readStaffGates } from "./staff-gates";

type TripPageProps = StaffPageBodyProps<{ shopSlug: string; id: string }, TripPageSearchParams>;

export type DeparturePage = Awaited<ReturnType<typeof readDeparturePage>>;

export async function readDeparturePage({
  surface: { session, db, shop },
  params: { shopSlug, id: tripId },
  searchParams: { notice, bid, diverq, form, confirmName, view, phase: askedPhase, ...rest },
}: TripPageProps) {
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
    guests,
    stage: stageReading,
    can: { retireMedicalRefusal: mayRetireRefusal },
  } = manifest;
  const { trip, cancelled, tripDiveList, scheduleDays } = overview;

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
    mayCertifyStudent: staffGates.mayCertifyStudent,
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

  return {
    ...{ session, db, shop, shopSlug, tripId, tripPath, locale, t },
    ...{ manifest, staffGates, tripNotice, lifecycleStatus, rootPageNotice, rosterPageNotice },
    ...{ showDetails, detailsEditable, mayChangeDeparture, acceptsDivers, readRows },
    ...{ details, sailed, desk, record, notBack: unaccounted.size, rosterActions },
    ...{ paymentMarkRetry, partyPreview, addBand, frame, automatedForecast, tideLines, slots },
    rollCall: rollCallPlace({
      ...{ door: frame.rollCallDoor, editing: showDetails, cancelled, shown: frame.shown },
    }),
  };
}
