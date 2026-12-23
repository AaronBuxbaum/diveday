// i18n-exempt-file: test fixture; only the roster's tests import it, and its names are seeded data.
import { fireEvent, render } from "@testing-library/react";
import type { AboardHold } from "@/db/boarding/aboard-at-sea";
import type { SameNameHeldSeat } from "@/db/bookings/bookings";
import type { SameNamePerson } from "@/features/people/identity-repoint";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { DIVER_LOCALES } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { signingDate } from "@/lib/people/guardian";
import { nowDate } from "@/lib/time/clock";
import { PAPER_WAIVER_IDLE } from "@/lib/waivers/paper-waiver-form";
import type { FixListPhase, TripFix } from "./guest-fix-rows";
import type { RosterRowContext } from "./RosterRow";
import { type RosterArrival, RosterSection } from "./RosterSection";
import { type RosterRecord, type SeatMove, waiverControls } from "./roster-model";
import { type RosterSeat, rosterSeat } from "./roster-seat";
import type {
  NitroxByBooking,
  ReadinessByBooking,
  RentalFitByBooking,
  RosterEntry,
  WaiverByBooking,
} from "./types";

/**
 * **One departure's roster, drawn the way the guests ledger draws it** — the
 * fixtures every roster test file renders through, so a seat's parts are
 * each tested in their own file against the same section.
 */

export const noop = () => {};
/** The paper-waiver door is a `useActionState` reducer. */
const noRefusal = async () => PAPER_WAIVER_IDLE;

export function entry(
  id: string,
  fullName: string,
  over: {
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    dateOfBirth?: string;
    reEntryAsk?: "deck_word" | "easy_first_dive" | "refresher_course";
    identityBookedAs?: string;
    participantType?: "diver" | "snorkeler" | "rider";
    checkedIn?: boolean;
  } = {},
): RosterEntry {
  return {
    checkedIn: over.checkedIn ?? false,
    booking: {
      id,
      status: "booked",
      diveIntent: null,
      reEntryAsk: over.reEntryAsk ?? null,
      lastDivedBand: null,
      hotelPickupLocation: null,
      pickupTime: null,
      identityBookedAs: over.identityBookedAs ?? null,
      participantType: over.participantType ?? "diver",
    } as unknown as RosterEntry["booking"],
    person: {
      id: `p-${id}`,
      fullName,
      email: `${id}@example.com`,
      dateOfBirth: over.dateOfBirth ?? null,
      emergencyContactName: over.emergencyContactName ?? "Ada Contact",
      emergencyContactPhone: over.emergencyContactPhone ?? "+1 555 0100",
    } as unknown as RosterEntry["person"],
  };
}

export const signedWaiver = {
  waiver: {
    id: "w-1",
    status: "completed",
    completedAt: new Date("2026-08-20T15:00:00Z"),
    signatureMethod: "digital",
    expiresAt: new Date("2027-08-20T15:00:00Z"),
    medicalAnswers: null,
  },
} as unknown as WaiverByBooking extends Map<string, infer V> ? V : never;

export const signedRelease = {
  waiver: signedWaiver.waiver,
  bookingWaiver: signedWaiver.waiver,
};

export function readinessRow(status: "ready" | "blocked", blockers: unknown[] = []) {
  return {
    ...(status === "ready" ? signedRelease : {}),
    readiness: { status, blockers },
    paymentStatus: "paid",
    paymentProvider: null,
    advisories: [],
  } as unknown as ReadinessByBooking extends Map<string, infer V> ? V : never;
}

/** A blocked seat whose site also runs deeper than its card, which a boat can share. */
export function deepRow() {
  return {
    ...readinessRow("blocked", [{ code: "certification_missing", params: undefined }]),
    advisories: [
      {
        code: "depth_exceeds_ceiling",
        params: {
          limitDepth: 18,
          siteDepth: 30,
          unit: "meters",
          basis: "certification",
          level: "open_water",
        },
      },
    ],
  } as unknown as ReadinessByBooking extends Map<string, infer V> ? V : never;
}

/** What `renderRoster` draws, and `seatFacts` reads, built from one set of options. */
export type RosterFixtureOptions = {
  /** Tests of a guest workflow open its real folio; index tests pass null. */
  selectedBookingId?: string | null;
  roster: RosterEntry[];
  readiness: ReadinessByBooking;
  waivers: WaiverByBooking;
  rentalFit?: RentalFitByBooking;
  /** The clock phase the list is drawn for; Check-in when the desk is open, else after. */
  phase?: FixListPhase;
  /** Where "Add a guest" goes, when the trip takes one. */
  addGuestHref?: string | null;
  /** When each booking's next pre-trip reminder goes out. */
  reminders?: Map<string, Date>;
  tripFixes?: TripFix[];
  /** Getting ready's settled line under "everyone is ready". */
  afterReady?: import("react").ReactNode;
  paymentsConnected?: boolean;
  canManageOrders?: boolean;
  requiresPayment?: boolean;
  arrival?: RosterArrival;
  record?: RosterRecord;
  sameNameHeldSeats?: ReadonlyMap<string, ReadonlyArray<SameNameHeldSeat>>;
  sameNamePeople?: ReadonlyMap<string, ReadonlyArray<SameNamePerson>>;
  dependentCharters?: ReadonlyMap<string, ReadonlyArray<{ title: string; startsAt: Date }>>;
  heldSeatLastDiveDay?: ReadonlyMap<string, Date | null>;
  packageDivesByBooking?: ReadonlyMap<string, number>;
  splitAsksDateOfBirth?: boolean;
  /** Present means this is a course session's roster, with a Certify control. */
  certifyDefaultLevel?: "open_water" | "advanced_open_water" | null;
  /** "Move to another departure", when the page offers it. */
  moveSeat?: SeatMove;
  /** Seats marked aboard a boat that has left, whose Remove refuses (H-20261015-aboard-diver-removal-at). */
  aboardAtSea?: ReadonlyMap<string, AboardHold>;
  /** The departure is marked as past no-decompression limits. */
  exceedsNoDecoLimits?: boolean;
  divingCrew?: boolean;
};

function rosterProps({
  roster,
  readiness,
  waivers,
  rentalFit,
  phase,
  addGuestHref = null,
  reminders,
  tripFixes,
  afterReady,
  paymentsConnected = false,
  canManageOrders = true,
  requiresPayment = false,
  arrival,
  record,
  sameNameHeldSeats,
  sameNamePeople,
  dependentCharters,
  heldSeatLastDiveDay,
  packageDivesByBooking,
  splitAsksDateOfBirth,
  certifyDefaultLevel,
  moveSeat,
  aboardAtSea,
  exceedsNoDecoLimits,
  divingCrew,
}: RosterFixtureOptions) {
  return {
    trip: {
      shopSlug: "blue-mantis",
      shopTimezone: "America/New_York",
      // The source locale: these tests read the English bundle.
      locale: DIVER_LOCALES[0],
      tripId: "trip-1",
      booked: roster.length,
      capacity: 12,
      tripDate: "2026-08-28",
      requiresPayment,
      paymentsConnected,
      cancellationDeadline: null,
      mayWriteOffPayment: false,
      canManageOrders,
      splitAsksDateOfBirth,
      certifyDefaultLevel,
      exceedsNoDecoLimits,
      divingCrew,
    },
    rows: {
      roster,
      readinessByBooking: readiness,
      waiverByBooking: waivers,
      textableBookings: new Set<string>(),
      helpRequestByBooking: new Map(),
      openOrderByBooking: new Map(),
      nextReminderAtByBooking: reminders ?? new Map(),
      rentalFitByBooking: rentalFit ?? (new Map() as RentalFitByBooking),
      nitroxByBooking: new Map() as NitroxByBooking,
      notesByBooking: new Map(),
      sameNameHeldSeats,
      sameNamePeople,
      dependentCharters,
      heldSeatLastDiveDay,
      packageDivesByBooking,
      aboardAtSea,
    },
    actions: {
      markRosterWaiverInPersonAction: noRefusal,
      markPaymentAction: noop,
      previewPartyPaymentAction: noop,
      markPartyPaidAction: noop,
      removeBookingAction: noop,
      confirmIdentityAction: noop,
      splitIdentityAction: noop,
      repointIdentityAction: noop,
      addNoteAction: noop,
      deleteNoteAction: noop,
      saveEmergencyContactAction: noop,
      certifyDiverAction: certifyDefaultLevel === undefined ? undefined : noop,
      moveSeat,
    },
    slots: {
      phase: phase ?? (arrival ? "checkin" : "listed"),
      addGuestHref,
      tripFixes,
      afterReady,
      arrival,
      record,
    },
  };
}

export function renderRoster(options: RosterFixtureOptions) {
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  const rendered = render(
    <StaffIntlProvider
      locale={DIVER_LOCALES[0]}
      timeZone="America/New_York"
      namespaces={[
        "trips.roster",
        "words.dismiss",
        "shared.forgiving",
        "divers.certifications.agencyCheck.noAccess",
        "divers.certifications.agencyCheck.extensionReloaded",
      ]}
    >
      <RosterSection {...rosterProps(options)} />
    </StaffIntlProvider>,
  );
  if (!options.record && options.selectedBookingId !== null) {
    const id = options.selectedBookingId ?? options.roster[0]?.booking.id;
    const button = id ? rendered.container.querySelector(`[data-guest-open="${id}"]`) : null;
    // Opening a guest in place; one in a folded group unfolds with it.
    if (button) fireEvent.click(button);
    else if (id) {
      for (const fold of rendered.container.querySelectorAll(
        "button[data-fix-fold][aria-expanded='false']",
      ))
        fireEvent.click(fold);
      const unfolded = rendered.container.querySelector(`[data-guest-open="${id}"]`);
      if (unfolded) fireEvent.click(unfolded);
    }
  }
  return rendered;
}

/**
 * **One seat's own facts, the first link of `RosterRow`'s builder chain and nothing after it**,
 * read through the same context `RosterSection` hands every row.
 */
export function seatFacts(
  rosterEntry: RosterEntry,
  options: Omit<RosterFixtureOptions, "roster"> & { settled?: boolean },
): RosterSeat {
  const { trip, rows, actions, slots } = rosterProps({ ...options, roster: [rosterEntry] });
  const t = staffTranslator(trip.locale);
  const context: RosterRowContext = {
    t,
    trip,
    rows,
    actions,
    arrival: slots.arrival,
    record: Boolean(slots.record),
    sharedAdvisoryTexts: new Set(),
    waiverControls: waiverControls(t),
    refundEligible: false,
    signedToday: signingDate(nowDate(), trip.shopTimezone),
    offersCreateOrder: trip.paymentsConnected && trip.canManageOrders,
  };
  return rosterSeat(rosterEntry, options.settled ?? false, context);
}

export const blocked = entry("a", "Asha Osei");
export const ready = entry("b", "Rene Marsh");
export const fixtures = {
  roster: [blocked, ready],
  readiness: new Map([
    ["a", readinessRow("blocked", [{ code: "certification_missing", params: undefined }])],
    ["b", readinessRow("ready")],
  ]) as ReadinessByBooking,
  waivers: new Map([
    ["a", signedWaiver],
    ["b", signedWaiver],
  ]) as WaiverByBooking,
};

/** Open the opened guest's More menu (`GuestMoreMenu`), beside Close. */
export function openGuestMenu(): HTMLElement {
  const trigger = document.querySelector<HTMLElement>("[data-guest-more] button[aria-expanded]");
  if (!trigger) throw new Error("No guest is open, so there is no More menu");
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  return document.querySelector("[data-guest-more] [data-more-menu-panel]") as HTMLElement;
}

/** Choose one of the menu's rows by its name: a row that asks a question opens its sheet. */
export function chooseGuestAction(name: string): void {
  const row = [...openGuestMenu().querySelectorAll<HTMLElement>("button, a")].find(
    (entry) => entry.textContent === name,
  );
  if (!row) throw new Error(`The guest's More menu has no "${name}"`);
  fireEvent.click(row);
}
