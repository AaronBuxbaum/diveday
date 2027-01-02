import { and, eq, inArray } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  countGearItemsByKind,
  gearItemKindsById,
  latestServiceClocks,
  listAvailableGearUnits,
  listGearAssignmentsOnTrips,
  listTripGearAssignments,
  openServiceConcerns,
  type TripGearAssignment,
} from "@/db/gear/gear";
import { listTripUnitsToCheckIn } from "@/db/gear/gear-returns";
import { listTripPrepDivers, listTripPrepDiversByTrip } from "@/db/gear/rental-fit";
import { mayStartTripIncidentReport } from "@/db/safety/incident-report-reads";
import { trips } from "@/db/schema";
import { meetingWindowsByTrip } from "@/db/trips/trip-meeting-windows";
import {
  getTripCrewAssignments,
  getTripCrewAssignmentsByTrip,
  getTripWithBooked,
  listStaff,
} from "@/db/trips/trips";
import { getBoatById } from "@/features/crew-and-boats/boats";
import { counterRentalsHeldDuring } from "@/features/gear/gear-counter-rentals";
import { proposalKey, proposeRentalUnits } from "@/features/gear/gear-proposals";
import { latestTripStage, readDepartureStage } from "@/features/trips/trip-stages";
import { rentsKind } from "@/lib/bookings/participant-types";
import { divesOnTrip } from "@/lib/crew-and-boats/crew-roles";
import {
  type GearAssignmentNeed,
  type GearServiceState,
  gearAssignmentNeeds,
  gearKindIsOnePerDiver,
  gearServiceState,
  tripReservationWindow,
} from "@/lib/gear/gear";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  buildDivePrepChecklist,
  buildHotelPickupList,
  type HotelPickupRun,
  nitroxTanksApproved,
  rentalFitLine,
  staffFitPieces,
} from "@/lib/trips/dive-prep";
import { type LunchSummary, lunchSummary } from "@/lib/trips/lunch-aboard";

export type TripPrepShop = {
  id: string;
  timezone: string;
  rentalItems: string[];
};

export type TripPrep = {
  trip: NonNullable<Awaited<ReturnType<typeof getTripWithBooked>>>;
  checklist: ReturnType<typeof buildDivePrepChecklist>;
  hotelPickups: HotelPickupRun[];
  /** Zero means the shop has no gear register at all, and none of it renders. */
  gearFleetTotal: number;
  /** Units free for this departure's whole window, bucketed by kind. */
  freeByKind: Map<string, Awaited<ReturnType<typeof listAvailableGearUnits>>>;
  /**
   * The cart this departure is loading: how much is on it, for how many
   * divers, and the two exceptions worth saying out loud.
   *
   * **Null when the shop has no gear register**, so the load-out cannot render
   * a cart for a shop that hands nothing over — the same opt-in-by-presence
   * rule `gearFleetTotal` states (ADR 20260815-minimal-gear-register).
   */
  loadOut: {
    units: number;
    divers: number;
    /**
     * Assigned units that need care before they go, each counted once: pulled
     * out of service since it was assigned, a lapsed service clock, or a
     * service concern from the last return nobody has answered since.
     */
    serviceFlagged: number;
  } | null;
  /** One row per diver who either holds a unit or wants one this shop tags. */
  assignmentRows: {
    diver: Awaited<ReturnType<typeof listTripPrepDivers>>[number];
    /**
     * The units this diver holds, each with what the picker said about its
     * care, so an assigned line keeps saying it once the pick is made.
     */
    assigned: (TripGearAssignment & { serviceState: GearServiceState; serviceConcern: boolean })[];
    wanted: GearAssignmentNeed[];
    /**
     * The diver's fit is flagged **Needs staff fit**, with the flag's note:
     * every piece in `wanted` is then a person's call, and the row says why.
     * Null for every other fit.
     */
    needsStaffFit: { note: string | null } | null;
    /** Every unit on this row has left the counter — the whole set is out. */
    handedOver: boolean;
    /**
     * Units this diver holds on a counter rental over this departure's
     * window: said on the row so nobody packs them a second regulator.
     * Informs only; none of the counts above move for it.
     */
    counterHeld: { label: string; until: string }[];
  }[];
  /**
   * The unit offered for each wanted piece the register can answer on its
   * own, keyed by `proposalKey(bookingId, kind)`. A proposal, never a reservation: nothing is held
   * until a staffer
   * confirms it. Empty on a cancelled departure, which reserves nothing.
   */
  proposals: Map<string, Awaited<ReturnType<typeof listAvailableGearUnits>>[number]>;
  /**
   * "Lunch for 14", with each person's lunch note, on a departure that
   * serves lunch aboard. Absent or null otherwise.
   */
  lunch?: LunchSummary | null;
};

function prepChecklist(
  shop: Pick<TripPrepShop, "rentalItems">,
  departure: {
    plannedDives: number;
    divers: Awaited<ReturnType<typeof listTripPrepDivers>>;
    staff: Awaited<ReturnType<typeof listStaff>>;
    crew: Awaited<ReturnType<typeof getTripCrewAssignments>>;
    heldGearKinds: (bookingId: string) => TripGearAssignment["kind"][];
  },
) {
  const { divers, staff, crew, heldGearKinds } = departure;
  // Only the crew who actually dive the trip need their own tank — a captain
  // or deckhand assigned for the boat stays dry and is not part of the plan.
  // The job rostered on *this* trip decides it, so a divemaster driving the
  // boat today gets no tank; with no job rostered, the standing
  // roles do (`divesOnTrip`, src/lib/crew-and-boats/crew-roles.ts).
  const tripRoleByPerson = new Map(crew.map((entry) => [entry.personId, entry.tripRole]));
  const divingCrew = staff
    .filter(
      (entry) =>
        tripRoleByPerson.has(entry.person.id) &&
        divesOnTrip({
          tripRole: tripRoleByPerson.get(entry.person.id),
          shopRoles: entry.roles,
        }),
    )
    .map((entry) => entry.person.fullName);

  return buildDivePrepChecklist({
    divers: divers.map((diver) => ({ ...diver, heldGearKinds: heldGearKinds(diver.bookingId) })),
    plannedDives: departure.plannedDives,
    divingCrew,
    // The shop's own catalog, so "this diver is missing a size" is only ever
    // said about gear this shop still hands over (src/lib/gear/rentals.ts).
    offeredKinds: shop.rentalItems,
  });
}

export async function listPrepChecklists(
  db: AppDb,
  shop: Pick<TripPrepShop, "id" | "rentalItems">,
  tripIds: string[],
): Promise<Map<string, TripPrep["checklist"]>> {
  const [departures, diversByTrip, staff, crewByTrip, assignmentsByBooking] = await Promise.all([
    db
      .select({ id: trips.id, plannedDives: trips.plannedDives })
      .from(trips)
      .where(and(eq(trips.shopId, shop.id), inArray(trips.id, tripIds))),
    listTripPrepDiversByTrip(db, shop.id, tripIds),
    listStaff(db, shop.id),
    getTripCrewAssignmentsByTrip(db, shop.id, tripIds),
    listGearAssignmentsOnTrips(db, shop.id, tripIds),
  ]);
  const heldGearKinds = (bookingId: string) =>
    (assignmentsByBooking.get(bookingId) ?? []).map((assignment) => assignment.kind);
  return new Map(
    departures.map(({ id, plannedDives }) => [
      id,
      prepChecklist(shop, {
        plannedDives,
        divers: diversByTrip.get(id) ?? [],
        staff,
        crew: crewByTrip.get(id) ?? [],
        heldGearKinds,
      }),
    ]),
  );
}

type RentedPieces = Extract<ReturnType<typeof rentalFitLine>, { state: "rents" }>["items"];
type PrepDiver = TripPrep["assignmentRows"][number]["diver"];

function wantedPieces(
  diver: PrepDiver,
  {
    items,
    flaggedForFit,
    inDrysuit,
    fleetByKind,
    held,
  }: {
    items: ReturnType<typeof staffFitPieces> | RentedPieces;
    flaggedForFit: boolean;
    inDrysuit: boolean;
    fleetByKind: ReadonlyMap<string, number>;
    held: readonly TripGearAssignment[];
  },
): GearAssignmentNeed[] {
  return (
    items
      // A piece the catalog no longer offers still gets a picker.
      // Filtering it out is the obvious reading and the wrong one:
      // `assignGearUnit` is the only door that creates a
      // booking-held reservation, so a shop that unticks drysuits
      // while six in-service suits hang on its wall could no longer
      // reserve one at all — the suit goes out on paper and the
      // register says "On the wall" while it is in a diver's car,
      // which breaks overdue and never-picked-up. The `notOffered`
      // marker on the line is the signal; closing the door is not.
      .flatMap((item) =>
        gearAssignmentNeeds(item).map((need) =>
          // A drysuit diver's fins carry a shoe size that is a
          // starting point, never the pull (`rentalFitLine`), and
          // their gloves are wet or dry, still to settle. Neither
          // is DiveDay's to propose, and nothing on a flagged
          // diver's row is.
          flaggedForFit ||
          ("drysuitFinFit" in item && item.drysuitFinFit) ||
          (need.kind === "gloves" && inDrysuit)
            ? { ...need, sizeIsAStart: true as const }
            : need,
        ),
      )
      .filter(
        (item) =>
          // A rider takes nothing; a snorkeler only surface kit
          // (ADR 20261007-participant-types). Units already held
          // stay on the row whatever the type, so nothing is lost.
          rentsKind(diver.participantType, item.kind) &&
          item.kind !== "weights" &&
          (fleetByKind.get(item.kind) ?? 0) > 0 &&
          !held.some((assignment) => assignment.kind === item.kind),
      )
  );
}

function assignmentRow(
  diver: PrepDiver,
  {
    rentalItems,
    todayLocal,
    fleetByKind,
    held,
    serviceClocks,
    concerns,
    counterHeld,
  }: {
    rentalItems: TripPrepShop["rentalItems"];
    todayLocal: string;
    fleetByKind: ReadonlyMap<string, number>;
    held: readonly TripGearAssignment[];
    serviceClocks: Awaited<ReturnType<typeof latestServiceClocks>>;
    concerns: Awaited<ReturnType<typeof openServiceConcerns>>;
    counterHeld: { label: string; until: string }[];
  },
): TripPrep["assignmentRows"][number] {
  // The shop's own catalog, the same one the checklist above reads: a kind
  // the shop dropped must not send the picker hunting for a unit nobody is
  // handing over (`rentalFitLine`, src/lib/trips/dive-prep.ts).
  const line = rentalFitLine(
    diver.fit,
    rentalItems,
    undefined,
    held.map((assignment) => assignment.kind),
  );
  const inDrysuit = line.state === "rents" && line.items.some((item) => item.kind === "drysuit");
  const assigned = held.map((assignment) => ({
    ...assignment,
    serviceState: gearServiceState(serviceClocks.get(assignment.gearItemId) ?? [], todayLocal),
    serviceConcern: concerns.has(assignment.gearItemId),
  }));
  // Weights stay off: lead is bulk stock, never a tagged unit to be short
  // of (glossary, "Needs staff fit"). Kinds the fleet doesn't track at all
  // stay off too — no point offering a wetsuit picker to a shop that only
  // tags its regulators.
  // A diver flagged for a staff fit still gets a picker for every piece
  // their fit asks for, each one a person's call, so the unit is reserved
  // through the register while nothing is proposed for it (the glossary's
  // "Gear proposal" rules out proposing for a flagged
  // diver). Dropping the row instead sent their regulator out on paper.
  const flaggedForFit = line.state === "needs_staff_fit";
  const wanted =
    line.state === "rents" || flaggedForFit
      ? wantedPieces(diver, {
          items: flaggedForFit ? staffFitPieces(diver.fit, rentalItems) : line.items,
          flaggedForFit,
          inDrysuit,
          fleetByKind,
          held,
        })
      : [];
  return {
    diver,
    assigned,
    wanted,
    needsStaffFit: line.state === "needs_staff_fit" ? { note: line.note } : null,
    handedOver:
      assigned.length > 0 && assigned.every((assignment) => assignment.checkedOutAt !== null),
    counterHeld,
  };
}

export async function getTripPrep(
  db: AppDb,
  shop: TripPrepShop,
  tripId: string,
  now: Date = nowDate(),
): Promise<TripPrep | null> {
  const trip = await getTripWithBooked(db, shop.id, tripId);
  if (!trip) return null;

  const gearWindow = tripReservationWindow(trip, shop.timezone);
  const todayLocal = calendarDateInTimezone(now, shop.timezone);
  const [divers, staff, crew, fleetByKind, assignmentsByBooking, freeUnits] = await Promise.all([
    listTripPrepDivers(db, shop.id, tripId),
    listStaff(db, shop.id),
    getTripCrewAssignments(db, shop.id, tripId),
    countGearItemsByKind(db, shop.id),
    listTripGearAssignments(db, shop.id, tripId),
    // Care read on the window's last day, the day the unit would be packed
    // for, as the write's own screen reads it.
    listAvailableGearUnits(db, shop.id, {
      ...gearWindow,
      todayLocal,
      serviceAsOf: gearWindow.until,
    }),
  ]);

  // The register kinds each booking holds a live reservation for: a piece it
  // already holds is not marked as one the shop no longer rents.
  // The rule is the domain's (`rentalFitLine`); this only hands it the facts.
  const heldGearKinds = (bookingId: string) =>
    (assignmentsByBooking.get(bookingId) ?? []).map((assignment) => assignment.kind);

  const checklist = prepChecklist(shop, {
    plannedDives: trip.plannedDives,
    divers,
    staff,
    crew,
    heldGearKinds,
  });

  // Listed whether or not the shop still offers hotel pickups (the Features
  // page): a diver already promised one is still collected.
  const hotelPickups = buildHotelPickupList(divers);

  // The gear register's half of the page (ADR 20260815-minimal-gear-register).
  // Opt-in by presence: a shop with no units on the register sees none of it.
  const gearFleetTotal = [...fleetByKind.values()].reduce((sum, value) => sum + value, 0);
  const freeByKind = new Map<string, typeof freeUnits>();
  for (const unit of freeUnits) {
    const bucket = freeByKind.get(unit.kind) ?? [];
    bucket.push(unit);
    freeByKind.set(unit.kind, bucket);
  }

  // What each held unit's care says, read once for every unit on this
  // departure: the same clock and concern reads the picker's options carry
  // (`listAvailableGearUnits`), so a unit labeled in the picker stays labeled
  // once it is assigned (second dive-domain review of the proposals).
  const heldUnits = [...assignmentsByBooking.values()].flat();
  const [serviceClocks, concerns, counterHeld] = await Promise.all([
    latestServiceClocks(
      db,
      shop.id,
      heldUnits.map((assignment) => assignment.gearItemId),
    ),
    openServiceConcerns(
      db,
      shop.id,
      heldUnits.map((assignment) => ({ id: assignment.gearItemId, kind: assignment.kind })),
    ),
    // A held seat's matched record may be somebody else's, so its counter
    // rentals are not said on the seat's row.
    counterRentalsHeldDuring(
      db,
      shop.id,
      divers.filter((diver) => !diver.identityHeld).map((diver) => diver.personId),
      gearWindow,
    ),
  ]);

  const assignmentRows = divers
    .map((diver) =>
      assignmentRow(diver, {
        rentalItems: shop.rentalItems,
        todayLocal,
        fleetByKind,
        held: assignmentsByBooking.get(diver.bookingId) ?? [],
        serviceClocks,
        concerns,
        counterHeld: counterHeld.get(diver.personId) ?? [],
      }),
    )
    .filter((row) => row.assigned.length > 0 || row.wanted.length > 0);

  // The cart, derived from the rows rather than counted a second time: a
  // number the page and the rows could disagree about is worse than no number.
  const assignedUnits = assignmentRows.flatMap((row) => row.assigned);
  const loadOut =
    gearFleetTotal > 0
      ? {
          units: assignedUnits.length,
          divers: assignmentRows.length,
          serviceFlagged: assignedUnits.filter(
            (assignment) =>
              assignment.status === "needs_service" ||
              assignment.serviceState.state === "overdue" ||
              assignment.serviceConcern,
          ).length,
        }
      : null;

  const proposals =
    trip.status === "cancelled"
      ? new Map<string, never>()
      : proposeRentalUnits(
          assignmentRows.map((row) => ({
            bookingId: row.diver.bookingId,
            wanted: row.wanted,
            // A request with no verified card breathes air (domain review A1).
            wantsNitrox: nitroxTanksApproved(row.diver),
          })),
          freeByKind,
          { wetsuitThicknessMm: trip.wetsuitThicknessMm },
        );

  return {
    trip,
    checklist,
    hotelPickups,
    gearFleetTotal,
    freeByKind,
    loadOut,
    assignmentRows,
    proposals,
    lunch: lunchSummary({
      lunchAboard: trip.lunchAboard,
      cancelled: trip.status === "cancelled",
      seats: divers.map((diver) => ({
        fullName: diver.fullName,
        dietaryNote: diver.dietaryNote ?? null,
      })),
      crewAboard: crew.length,
    }),
  };
}

export type GearPick = { bookingId: string; gearItemId: string };

/**
 * **The picks this departure still wants, read fresh before anything is
 * reserved** (dive-domain review of the Gear tab's proposals).
 *
 * A Gear tab left open is a list of what the boat wanted when it loaded. A
 * pick from it is kept only when its booking is still on this departure and
 * still wants a unit of that kind: not when the diver already holds one (a
 * colleague assigned BCD #7 from another tab, and this tab still proposes
 * BCD #4), and not for a kind the diver never asked for. Within one request
 * the first pick for a booking's kind is the one kept.
 *
 * A **proposed** pick (`options.proposed`) is also re-read for care: one
 * whose unit, still free, now has a lapsed service clock or an open service
 * concern is refused and counted in `needsCare` as well as `refused`. A
 * proposal was offered because neither was true when the page loaded, so a
 * staffer confirming it never knowingly chose a labeled unit. A hand pick
 * from the picker saw the label in the option and may still choose it: the
 * dock decides (H-20260724-initial-gear-policy-sizing).
 *
 * This is the cheap first pass, for the stale tab. The same two questions are
 * asked again inside the write (`reserveGearUnit`'s `screen`, under the
 * booking's row lock), which is what stops two tablets that pass this screen
 * at the same instant from giving one diver two units of a kind.
 *
 * Availability is still not checked here: the exclusion constraint inside
 * `reserveGearUnit` stays the only thing that can say a unit is free. A
 * proposed unit no longer in the free list is left for that write to refuse,
 * so its row says why in that write's own words.
 */
export async function screenGearPicks<P extends GearPick>(
  db: AppDb,
  shop: TripPrepShop,
  tripId: string,
  picks: readonly P[],
  options: { proposed: boolean },
): Promise<{
  kept: P[];
  refused: number;
  needsCare: number;
  /** Picks for a held seat: nothing is assigned until the desk confirms who it is. */
  held: number;
  /** Picks of a kind the diver already holds one of. */
  alreadyHeld: number;
}> {
  const [prep, kinds] = await Promise.all([
    getTripPrep(db, shop, tripId),
    gearItemKindsById(
      db,
      shop.id,
      picks.map((pick) => pick.gearItemId),
    ),
  ]);
  if (!prep) return { kept: [], refused: picks.length, needsCare: 0, held: 0, alreadyHeld: 0 };
  const wants = new Map(
    prep.assignmentRows.map((row) => [
      row.diver.bookingId,
      new Set<string>(row.wanted.map((need) => need.kind)),
    ]),
  );
  // The same reading the page's proposals came from (`listAvailableGearUnits`
  // inside `getTripPrep`), taken now rather than when the tab loaded.
  const freeUnits = new Map(
    [...prep.freeByKind.values()].flat().map((unit) => [unit.id, unit] as const),
  );
  const heldSeats = new Set(prep.checklist.heldSeats.map((seat) => seat.bookingId));
  const holding = new Map(
    prep.assignmentRows.map((row) => [
      row.diver.bookingId,
      new Set<string>(row.assigned.map((assignment) => assignment.kind)),
    ]),
  );
  const kept: P[] = [];
  let needsCare = 0;
  let held = 0;
  let alreadyHeld = 0;
  for (const pick of picks) {
    if (heldSeats.has(pick.bookingId)) {
      held += 1;
      continue;
    }
    const kind = kinds.get(pick.gearItemId);
    const wanted = wants.get(pick.bookingId);
    if (kind && holding.get(pick.bookingId)?.has(kind) && gearKindIsOnePerDiver(kind)) {
      alreadyHeld += 1;
      continue;
    }
    if (!kind || !wanted?.has(kind)) continue;
    if (options.proposed) {
      const unit = freeUnits.get(pick.gearItemId);
      if (unit && (unit.serviceState.state === "overdue" || unit.serviceConcern)) {
        needsCare += 1;
        continue;
      }
      // **A stale tab's proposal is asked again** (domain review F3): only the
      // unit the day's rules propose now (thickness, the nitrox set) is
      // confirmed. Anything else is refused and the row proposes afresh.
      if (prep.proposals.get(proposalKey(pick.bookingId, kind))?.id !== pick.gearItemId) continue;
    }
    wanted.delete(kind);
    kept.push(pick);
  }
  return { kept, refused: picks.length - kept.length, needsCare, held, alreadyHeld };
}

/**
 * **The prep tab in one call**: the packing list, then the
 * crew's word for the header chip and whether the boat has left the dock (the
 * clock alone cannot mark a departure home while someone is missing), and,
 * once home, every unit still out on this boat.
 * `null` when there is no such departure in this shop.
 */
export async function getTripPrepPage(
  db: AppDb,
  shop: TripPrepShop,
  tripId: string,
  now: Date,
  /** The reader, for the header's "Report an incident"; a printed packet has none. */
  personId?: string,
) {
  const [prep, stageReading, mayReportIncident] = await Promise.all([
    getTripPrep(db, shop, tripId),
    latestTripStage(db, shop.id, tripId),
    personId ? mayStartTripIncidentReport(db, { shopId: shop.id, tripId, personId }) : false,
  ]);
  if (!prep) return null;
  const { trip } = prep;
  const meetingWindows = (await meetingWindowsByTrip(db, shop.id, [tripId])).get(tripId);
  const {
    shown: shownStage,
    sailed,
    finished,
  } = await readDepartureStage(db, shop.id, tripId, {
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    now,
    timeZone: shop.timezone,
    stage: stageReading,
    cancelled: trip.status === "cancelled",
    meetingWindows,
  });
  const [backFromBoat, boat] = await Promise.all([
    finished ? listTripUnitsToCheckIn(db, shop.id, tripId) : [],
    trip.boatId ? getBoatById(db, shop.id, trip.boatId) : null,
  ]);
  // The raw tap, the meeting days and the boat ride along for the page's header and phase
  // strip (`clockPhaseOf`).
  return {
    prep,
    shownStage,
    sailed,
    finished,
    backFromBoat,
    stageReading,
    meetingWindows,
    boat,
    mayReportIncident,
  };
}

/**
 * **One diver's rental slip** off the packing list: the departure, the diver's
 * row on it and the units assigned to their seat. Tenancy is the session's
 * shop, never the slug: a trip of another shop, a booking of another trip, or
 * a seat with nothing assigned (released in another tab) is `null`.
 */
export async function getRentalTicket(
  db: AppDb,
  { shopId, tripId, bookingId }: { shopId: string; tripId: string; bookingId: string },
) {
  const trip = await getTripWithBooked(db, shopId, tripId);
  if (!trip) return null;
  const divers = await listTripPrepDivers(db, shopId, tripId);
  const diver = divers.find((row) => row.bookingId === bookingId);
  if (!diver) return null;
  const assignments = (await listTripGearAssignments(db, shopId, tripId)).get(bookingId) ?? [];
  if (assignments.length === 0) return null;
  return { trip, diver, assignments };
}
