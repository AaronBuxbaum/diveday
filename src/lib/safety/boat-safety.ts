/**
 * The boat as a machine with papers and an emergency kit: what the pre-departure check says about the
 * hull. Papers and kit inform and never gate (ADR 20260815-minimal-gear-register, ADR
 * 20260824-pre-departure-safety-check); the passenger certificate caps seats sold
 * (H-20261009-certificate-caps-seats, `boatSeatsRefusal`, `tripDetailsPatch`). A total-persons limit is
 * checked at boat save and the manifest but never sets the booking limit. Kit units are gear register
 * units assigned to a hull. Codes and numbers only (`src/i18n/boat-safety-labels.ts`).
 */

import {
  GEAR_SERVICE_DUE_SOON_DAYS,
  type GearItemKind,
  type GearItemStatus,
  type GearServiceClock,
  type GearServiceKind,
} from "@/lib/gear/gear";
import {
  type CalendarDate,
  calendarDateInTimezone,
  calendarDaysBetween,
} from "@/lib/time/calendar-date";

/** The register kinds that are a boat's own emergency kit; only these may be assigned aboard (`aboard_boat_id`). */
export const SAFETY_KIT_KINDS = [
  "o2_kit",
  "aed",
  "first_aid_kit",
  "flares",
] as const satisfies readonly GearItemKind[];

export type SafetyKitKind = (typeof SAFETY_KIT_KINDS)[number];

const SAFETY_KIT = new Set<GearItemKind>(SAFETY_KIT_KINDS);

export function isSafetyKitKind(kind: GearItemKind): kind is SafetyKitKind {
  return SAFETY_KIT.has(kind);
}

/** The date a departure's boat is judged on: its own local day, or null once that day is past. */
export function departureSafetyDate(
  startsAt: Date,
  now: Date,
  timeZone: string,
): CalendarDate | null {
  const onDate = calendarDateInTimezone(startsAt, timeZone);
  return onDate < calendarDateInTimezone(now, timeZone) ? null : onDate;
}

/** Kit the crew reach for first in an emergency (oxygen, AED, means to call help); raised on Today for today's departures. */
const LIFE_SAFETY_KIT_KINDS = [
  "o2_kit",
  "aed",
  "flares",
] as const satisfies readonly SafetyKitKind[];

export type LifeSafetyKitKind = (typeof LIFE_SAFETY_KIT_KINDS)[number];

const LIFE_SAFETY_KIT = new Set<GearItemKind>(LIFE_SAFETY_KIT_KINDS);

export function isLifeSafetyKitKind(kind: GearItemKind): kind is LifeSafetyKitKind {
  return LIFE_SAFETY_KIT.has(kind);
}

/** Kinds whose absence aboard is a notice, opt-in by presence on the register. */
export const MUST_CARRY_KIT_KINDS = ["o2_kit", "aed"] as const satisfies readonly SafetyKitKind[];

export type MustCarryKitKind = (typeof MUST_CARRY_KIT_KINDS)[number];

/** The kit check horizon: the register's own "due soon" window. */
export const BOAT_SAFETY_HORIZON_DAYS = GEAR_SERVICE_DUE_SOON_DAYS;

/** The boat's four paper clocks; `coi` is the certificate's expiry, apart from the annual inspection. */
export const BOAT_PAPERS = ["coi", "inspection", "registration", "insurance"] as const;
export type BoatPaper = (typeof BOAT_PAPERS)[number];

/** How far ahead each paper is said; past its date it reads danger (H-20261015-lapsed-boat-papers-loud) and still gates nothing. */
export const BOAT_PAPER_HORIZON_DAYS: Record<BoatPaper, number> = {
  coi: 90,
  inspection: 90,
  registration: 60,
  insurance: 60,
};

export type BoatPaperDates = {
  coiExpiresOn: CalendarDate | null;
  inspectionDueOn: CalendarDate | null;
  registrationExpiresOn: CalendarDate | null;
  insuranceExpiresOn: CalendarDate | null;
};

/** Certificate limits and paper dates verbatim, as the departure log keeps them; null is "not recorded". */
export type BoatPaperRecord = BoatPaperDates & {
  certifiedPassengers: number | null;
  certifiedTotalPersons: number | null;
};

/**
 * The pre-departure checklist at the boat snapshot's instant: line count and unchecked wordings, from the
 * append-only taps as of when made. `itemCount` 0 means no checklist then.
 */
export type BoatChecklistAnswer = {
  itemCount: number;
  unchecked: string[];
};

/** The radio identity as the emergency card printed it, kept at the departure checkpoint; null is "not recorded". */
export type BoatRadioRecord = {
  callSign: string | null;
  mmsi: string | null;
  workingChannel: string | null;
};

export const EMPTY_BOAT_RADIO_RECORD: BoatRadioRecord = {
  callSign: null,
  mmsi: null,
  workingChannel: null,
};

/** Whether a kept radio record holds any fact at all. */
export function boatRadioRecorded(radio: BoatRadioRecord | null | undefined): boolean {
  return Boolean(radio && (radio.callSign || radio.mmsi || radio.workingChannel));
}

/** The six certificate and paper fields a boat save can change, in the fleet row's order. */
const BOAT_PAPER_FIELDS = [
  "certifiedPassengers",
  "certifiedTotalPersons",
  "coiExpiresOn",
  "inspectionDueOn",
  "registrationExpiresOn",
  "insuranceExpiresOn",
] as const satisfies readonly (keyof BoatPaperRecord)[];

export type BoatPaperField = (typeof BOAT_PAPER_FIELDS)[number];

/** What a boat save changed on the certificate and papers, old and new as written; `before` null is a new boat. */
export function boatPaperChanges(
  before: BoatPaperRecord | null,
  after: BoatPaperRecord,
): { field: BoatPaperField; from: string; to: string }[] {
  const written = (value: number | string | null) => (value === null ? "none" : String(value));
  return BOAT_PAPER_FIELDS.flatMap((field) => {
    const from = before ? before[field] : null;
    const to = after[field];
    return from === to ? [] : [{ field, from: written(from), to: written(to) }];
  });
}

/** The notices a departure snapshot keeps: papers and kit, never head counts. */
export function boatSnapshotNotices(notices: readonly BoatSafetyNotice[]): BoatSafetyNotice[] {
  return notices.filter(
    (notice) => notice.code !== "over_certificate" && notice.code !== "over_total_persons",
  );
}

/** One unit of safety kit and its latest clock readings (`latestServiceClocks`). */
export type SafetyKitUnit = {
  id: string;
  label: string;
  kind: GearItemKind;
  status: GearItemStatus;
  clocks: readonly GearServiceClock[];
};

/** One thing worth saying before the boat leaves; `days` counts from today (left, or since once `expired`). */
export type BoatSafetyNotice =
  /** More people than the certificate allows; `counted` once boarding is recorded, else the booked list. */
  | { code: "over_certificate"; passengers: number; limit: number; counted: boolean }
  /** More persons than the total-persons limit, crew included; `counted` as above. */
  | { code: "over_total_persons"; persons: number; limit: number; counted: boolean }
  /** No in-service unit of a must-carry kind aboard, on a shop that keeps one. */
  | { code: "kit_missing"; kind: MustCarryKitKind }
  | {
      code: "paper";
      paper: BoatPaper;
      dueOn: CalendarDate;
      expired: boolean;
      days: number;
      /** Lapses by the departure's date while still good today: it ends before the boat sails. */
      beforeDeparture?: true;
    }
  | {
      code: "kit_clock";
      gearItemId: string;
      label: string;
      kind: GearItemKind;
      clock: GearServiceKind;
      dueOn: CalendarDate;
      expired: boolean;
      days: number;
    }
  | { code: "kit_off_service"; gearItemId: string; label: string; kind: GearItemKind };

/** A dated clock against today, or null past the horizon; the printed date is the last good day. */
function dated(dueOn: CalendarDate, onDate: CalendarDate, horizonDays: number) {
  const days = calendarDaysBetween(onDate, dueOn);
  if (days < 0) return { expired: true, days: -days };
  if (days <= horizonDays) return { expired: false, days };
  return null;
}

/** Every clock on every unit run out or due within the horizon, one notice per clock; a pulled unit is off the boat. */
export function safetyKitNotices(
  units: readonly SafetyKitUnit[],
  onDate: CalendarDate,
): BoatSafetyNotice[] {
  const notices: BoatSafetyNotice[] = [];
  for (const unit of units) {
    if (unit.status !== "in_service") {
      notices.push({
        code: "kit_off_service",
        gearItemId: unit.id,
        label: unit.label,
        kind: unit.kind,
      });
    }
    for (const clock of unit.clocks) {
      if (!clock.nextDueOn) continue;
      const reading = dated(clock.nextDueOn, onDate, BOAT_SAFETY_HORIZON_DAYS);
      if (!reading) continue;
      notices.push({
        code: "kit_clock",
        gearItemId: unit.id,
        label: unit.label,
        kind: unit.kind,
        clock: clock.kind,
        dueOn: clock.nextDueOn,
        ...reading,
      });
    }
  }
  return notices.sort(byUrgency);
}

const PAPER_DATES: Record<BoatPaper, keyof BoatPaperDates> = {
  coi: "coiExpiresOn",
  inspection: "inspectionDueOn",
  registration: "registrationExpiresOn",
  insurance: "insuranceExpiresOn",
};

/** Must-carry kinds this hull has none of in service aboard; opt-in via `kindsOnRegister`. */
export function kitMissingNotices(
  aboard: readonly Pick<SafetyKitUnit, "kind" | "status">[],
  kindsOnRegister: ReadonlySet<GearItemKind>,
): BoatSafetyNotice[] {
  return MUST_CARRY_KIT_KINDS.filter(
    (kind) =>
      kindsOnRegister.has(kind) &&
      !aboard.some((unit) => unit.kind === kind && unit.status === "in_service"),
  ).map((kind) => ({ code: "kit_missing", kind }));
}

/** A paper on `onDate`: hull insurance lapses on its expiry date; registration and inspection are good through theirs. */
function paperLapsed(paper: BoatPaper, dueOn: CalendarDate, onDate: CalendarDate) {
  const days = calendarDaysBetween(onDate, dueOn);
  if (paper === "insurance" && days === 0) return { expired: true, days: 0 };
  return dated(dueOn, onDate, BOAT_PAPER_HORIZON_DAYS[paper]);
}

/** Papers run out or due within each horizon, judged on `onDate`. */
export function boatPaperNotices(
  papers: BoatPaperDates,
  onDate: CalendarDate,
  today: CalendarDate = onDate,
): BoatSafetyNotice[] {
  const notices: BoatSafetyNotice[] = [];
  for (const paper of BOAT_PAPERS) {
    const dueOn = papers[PAPER_DATES[paper]];
    if (!dueOn) continue;
    const reading = paperLapsed(paper, dueOn, onDate);
    if (!reading) continue;
    const goodToday = !paperLapsed(paper, dueOn, today)?.expired;
    notices.push({
      code: "paper",
      paper,
      dueOn,
      ...reading,
      ...(reading.expired && goodToday ? { beforeDeparture: true as const } : {}),
    });
  }
  return notices.sort(byUrgency);
}

/** More booked than the certificate allows; a boat with no certificate recorded is never over. */
export function passengersAboveCertificate(
  passengers: number,
  certifiedPassengers: number | null,
): boolean {
  return certifiedPassengers !== null && passengers > certifiedPassengers;
}

/** Passengers the crew have counted aboard past the certificate, or null. A warning only; nothing refuses a person. */
export function passengersAboveCertificateAboard(
  aboard: number,
  certifiedPassengers: number | null | undefined,
): { aboard: number; limit: number } | null {
  if (certifiedPassengers == null) return null;
  return passengersAboveCertificate(aboard, certifiedPassengers)
    ? { aboard, limit: certifiedPassengers }
    : null;
}

/** Everyone counted aboard against total persons, or null with no total recorded. Informs only. */
export function personsAboveTotalPersonsAboard(
  aboard: number,
  certifiedTotalPersons: number | null | undefined,
): { aboard: number; limit: number } | null {
  if (certifiedTotalPersons == null) return null;
  return aboard > certifiedTotalPersons ? { aboard, limit: certifiedTotalPersons } : null;
}

/** The crew half of total persons: named for the boat, and boarded by the crew roll call. */
export function departureCrewCount(crew: readonly { rollCall?: { state: string } | null }[]): {
  assigned: number;
  boarded: number;
} {
  return {
    assigned: crew.length,
    boarded: crew.filter((member) => member.rollCall?.state === "boarded").length,
  };
}

/**
 * Why a boat's numbers may not be saved (H-20261009-certificate-caps-seats), or null:
 * `capacity_above_total_persons`, or `departures_above_certificate` (upcoming departures sell above it).
 * No certificate is never refused; a row already over keeps sailing but its next save must fix it.
 */
export type BoatSeatsRefusal =
  /** More passengers than persons on the certificate: a typo in one of the two boxes. */
  | { code: "passengers_above_total_persons"; passengers: number; limit: number }
  /** Total occupant capacity above the certificate's total-person limit. */
  | { code: "capacity_above_total_persons"; capacity: number; limit: number }
  | {
      code: "departures_above_certificate";
      departures: number;
      limit: number;
      /** The first few of them, soonest first, so the refusal can name them. */
      firstDates: string[];
    };

/** How many over-limit departures the refusal names by date. */
const NAMED_DEPARTURES = 3;

export function boatSeatsRefusal(input: {
  capacity: number;
  certifiedPassengers: number | null;
  /** Total persons, crew included; it never caps a booking. */
  certifiedTotalPersons?: number | null;
  /** The hull's upcoming live departures, soonest first. */
  upcomingDepartures?: readonly { capacity: number; on: string }[];
}): BoatSeatsRefusal | null {
  const limit = input.certifiedPassengers;
  const totalPersons = input.certifiedTotalPersons ?? null;
  if (totalPersons !== null && boatCapacityAboveTotalPersons(input.capacity, totalPersons)) {
    return { code: "capacity_above_total_persons", capacity: input.capacity, limit: totalPersons };
  }
  if (limit === null) return null;
  if (totalPersons !== null && limit > totalPersons) {
    return { code: "passengers_above_total_persons", passengers: limit, limit: totalPersons };
  }
  const over = (input.upcomingDepartures ?? []).filter((departure) =>
    passengersAboveCertificate(departure.capacity, limit),
  );
  return over.length > 0
    ? {
        code: "departures_above_certificate",
        departures: over.length,
        limit,
        firstDates: over.slice(0, NAMED_DEPARTURES).map((departure) => departure.on),
      }
    : null;
}

/** A hull's total-occupant capacity exceeds its optional total-person certificate. */
export function boatCapacityAboveTotalPersons(
  capacity: number,
  certifiedTotalPersons: number | null | undefined,
): boolean {
  return certifiedTotalPersons != null && capacity > certifiedTotalPersons;
}

/**
 * The passenger places a departure may sell (H-20261009-certificate-caps-seats): its `capacity`, capped
 * by the passenger certificate and by hull capacity less one per assigned crew. Read by the booking
 * transaction under the trip lock, so no older or copied row sells above a limit.
 */
export function sellableSeats(
  capacity: number,
  certifiedPassengers: number | null | undefined,
  boatCapacity?: number | null,
  assignedCrew = 0,
): number {
  const passengerLimit =
    certifiedPassengers == null ? capacity : Math.min(capacity, certifiedPassengers);
  if (boatCapacity == null) return passengerLimit;
  return Math.max(0, Math.min(passengerLimit, boatCapacity - assignedCrew));
}

/** A copied or rolled departure's seats, lowered to the boat's certificate, divers-only limit with it. */
export function seatsWithinCertificate(
  seats: { capacity: number; diverCapacity: number | null },
  certifiedPassengers: number | null | undefined,
): { capacity: number; diverCapacity: number | null } {
  const capacity = sellableSeats(seats.capacity, certifiedPassengers);
  const diverCapacity =
    seats.diverCapacity === null ? null : Math.min(seats.diverCapacity, capacity);
  return { capacity, diverCapacity };
}

/**
 * Everything the check says about this departure's boat, most urgent first. `onDate` is the
 * departure's local date, not today's.
 */
export function boatSafetyNotices(input: {
  boat: BoatPaperDates & {
    certifiedPassengers: number | null;
    certifiedTotalPersons: number | null;
  };
  /** The live safety-kit units assigned aboard this hull. */
  kit: readonly SafetyKitUnit[];
  /** Every kind the shop has at least one live unit of, aboard any hull or ashore. */
  kindsOnRegister: ReadonlySet<GearItemKind>;
  /** People on the list (crew excluded) and how many were recorded aboard at the departure checkpoint. */
  passengers: { booked: number; boarded: number };
  /** Unique physical totals when stable identities are available. */
  persons?: { booked: number; boarded: number };
  /** Crew named and recorded aboard; only against total persons. */
  crew: { assigned: number; boarded: number };
  onDate: CalendarDate;
  /** The shop's own date, when `onDate` is a later departure's (`boatPaperNotices`). */
  today?: CalendarDate;
}): BoatSafetyNotice[] {
  const notices: BoatSafetyNotice[] = [
    ...kitMissingNotices(input.kit, input.kindsOnRegister),
    ...boatPaperNotices(input.boat, input.onDate, input.today),
    ...safetyKitNotices(input.kit, input.onDate),
  ];
  const limit = input.boat.certifiedPassengers;
  if (limit !== null) {
    const { booked, boarded } = input.passengers;
    // The counted bodies take over once they exceed the limit, so the line does not vanish mid-boarding.
    if (passengersAboveCertificate(boarded, limit)) {
      notices.push({ code: "over_certificate", passengers: boarded, limit, counted: true });
    } else if (passengersAboveCertificate(booked, limit)) {
      notices.push({ code: "over_certificate", passengers: booked, limit, counted: false });
    }
  }
  const totalLimit = input.boat.certifiedTotalPersons;
  if (totalLimit !== null) {
    // The same switch with crew on both sides.
    const booked = input.persons?.booked ?? input.passengers.booked + input.crew.assigned;
    const boarded = input.persons?.boarded ?? input.passengers.boarded + input.crew.boarded;
    if (boarded > totalLimit) {
      notices.push({
        code: "over_total_persons",
        persons: boarded,
        limit: totalLimit,
        counted: true,
      });
    } else if (booked > totalLimit) {
      notices.push({
        code: "over_total_persons",
        persons: booked,
        limit: totalLimit,
        counted: false,
      });
    }
  }
  return notices.sort(byUrgency);
}

/** Papers whose lapse means the boat may carry nobody: certificate and inspection. Danger, informs only. */
function isLapsedCertification(notice: BoatSafetyNotice): boolean {
  return (
    notice.code === "paper" &&
    notice.expired &&
    (notice.paper === "coi" || notice.paper === "inspection")
  );
}

/** Today's notices on a departure sailing today: missing must-carry kit, lapsed or due oxygen/AED/flares, lapsed certificate or inspection. */
export function lifeSafetyNotices(notices: readonly BoatSafetyNotice[]): BoatSafetyNotice[] {
  return notices.filter(
    (notice) =>
      notice.code === "kit_missing" ||
      (notice.code === "kit_clock" && isLifeSafetyKitKind(notice.kind)) ||
      isLapsedCertification(notice),
  );
}

/** Only what has run out: the owner's errand row on Today; the certificate stays on its manifest. */
export function expiredBoatSafetyNotices(notices: readonly BoatSafetyNotice[]): BoatSafetyNotice[] {
  return notices.filter(
    (notice) => (notice.code === "paper" || notice.code === "kit_clock") && notice.expired,
  );
}

export type BoatSafetyTone = "danger" | "warning" | "neutral";

/** The worded section (`boatSafetySection`), shared by the live manifest and the offline copy. */
export type BoatSafetySection = {
  heading: string;
  lines: { text: string; tone: BoatSafetyTone }[];
};

/**
 * How loudly a notice is drawn: danger (missing must-carry kit, over a certificate limit, a lapsed paper,
 * H-20261015-lapsed-boat-papers-loud), warning (kit gone wrong), neutral. Tone only; the seat cap lives
 * in `sellableSeats`.
 */
export function boatSafetyNoticeTone(notice: BoatSafetyNotice): BoatSafetyTone {
  if (
    notice.code === "over_certificate" ||
    notice.code === "over_total_persons" ||
    notice.code === "kit_missing" ||
    isLapsedCertification(notice)
  ) {
    return "danger";
  }
  if (notice.code === "kit_off_service") return "warning";
  if (notice.code === "paper") return notice.expired ? "danger" : "neutral";
  return notice.expired ? "warning" : "neutral";
}

function rank(notice: BoatSafetyNotice): number {
  if (notice.code === "kit_missing") return 0;
  if (notice.code === "over_certificate" || notice.code === "over_total_persons") return 1;
  if (notice.code === "kit_off_service") return 3;
  return notice.expired ? 2 : 4;
}

function byUrgency(a: BoatSafetyNotice, b: BoatSafetyNotice): number {
  const byRank = rank(a) - rank(b);
  if (byRank !== 0) return byRank;
  if (
    (a.code === "paper" || a.code === "kit_clock") &&
    (b.code === "paper" || b.code === "kit_clock")
  ) {
    // Longest-expired first among the expired; soonest first among the rest.
    return a.expired ? b.days - a.days : a.days - b.days;
  }
  return 0;
}
