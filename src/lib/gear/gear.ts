/**
 * The gear register (ADR 20260815-minimal-gear-register): units, their service clocks, and reservations
 * joining a unit to a booking. Opt-in by presence. Availability truth is the database's
 * `gear_reservations_no_overlap` constraint; these rules only word and rank rows.
 */

import {
  type CalendarDate,
  calendarDateInTimezone,
  calendarDaysBetween,
  shiftCalendarDateMonths,
} from "@/lib/time/calendar-date";
import type { RentalItemKind } from "@/lib/trips/dive-prep";

/** What a tracked unit is: the prep list's rental kinds plus register-only categories that never become fit options. */
export const GEAR_ITEM_KINDS = [
  "bcd",
  "regulator",
  "wetsuit",
  "boots",
  "mask",
  "fins",
  "weights",
  "dive_computer",
  "gopro",
  "tank",
  "drysuit",
  "hood",
  "gloves",
  "torch",
  "dpv",
  "smb",
  "reel",
  "camera",
  "nitrox_analyzer",
  "o2_kit",
  "aed",
  "first_aid_kit",
  "flares",
  "other",
] as const;

export type GearItemKind = (typeof GEAR_ITEM_KINDS)[number];

/**
 * On the wall or off it for bench work; finished units are soft-deleted (ADR 20260820-every-delete-is-soft).
 * The list drives exhaustive maps (`gearStatusLabels`).
 */
export const GEAR_ITEM_STATUSES = ["in_service", "needs_service"] as const;

export type GearItemStatus = (typeof GEAR_ITEM_STATUSES)[number];

/**
 * The clocks a unit can run: manufacturer service, a tank's hydro and visual, nitrox O2-clean, an AED's
 * pads and battery, a consumable's printed `expiry`, and a clockless dated note.
 */
export const GEAR_SERVICE_KINDS = [
  "service",
  "hydro_test",
  "visual_inspection",
  "o2_clean",
  "aed_pads",
  "aed_battery",
  "expiry",
  "note",
] as const;

export type GearServiceKind = (typeof GEAR_SERVICE_KINDS)[number];

/** A wetsuit's thickness bounds in whole millimetres, repeated by the CHECKs on `gear_items` and `trips`. */
export const WETSUIT_THICKNESS_MM = { min: 1, max: 10 } as const;

/** A posted thickness narrowed to whole millimetres in range, or null. */
export function parseWetsuitThicknessMm(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const mm = Number(value.trim());
  return Number.isInteger(mm) && mm >= WETSUIT_THICKNESS_MM.min && mm <= WETSUIT_THICKNESS_MM.max
    ? mm
    : null;
}

/** Fleet display order: the shared kinds in the prep list's `KIND_ORDER`, register-only after, `other` last. */
export const GEAR_KIND_ORDER = [
  "bcd",
  "regulator",
  "wetsuit",
  "boots",
  "mask",
  "fins",
  "weights",
  "dive_computer",
  "gopro",
  "tank",
  "drysuit",
  "hood",
  "gloves",
  "torch",
  "dpv",
  "smb",
  "reel",
  "camera",
  "nitrox_analyzer",
  "o2_kit",
  "aed",
  "first_aid_kit",
  "flares",
  "other",
] as const satisfies readonly GearItemKind[];

/** A kind missing from the array above; `never` while complete, so a new kind fails `tsc` here, not silently last. */
type GearKindWithNoFleetPosition = Exclude<GearItemKind, (typeof GEAR_KIND_ORDER)[number]>;

/** `Record<never, never>` is `{}`; a missing kind makes `{}` a type error naming it. */
const _everyGearKindHasAFleetPosition: Record<GearKindWithNoFleetPosition, never> = {};

const GEAR_KIND_RANK = new Map<GearItemKind, number>(
  GEAR_KIND_ORDER.map((kind, index) => [kind, index]),
);

export function gearKindRank(kind: GearItemKind): number {
  return GEAR_KIND_RANK.get(kind) ?? GEAR_KIND_ORDER.length;
}

/** Conventional renewal months per clock, suggested never enforced; printed-expiry clocks have none. */
export const GEAR_SERVICE_INTERVAL_MONTHS: Record<GearServiceKind, number | null> = {
  service: 12,
  hydro_test: 60,
  visual_inspection: 12,
  o2_clean: 12,
  // The three printed dates: the date is on the packet, and a suggestion would
  // only be a second, wrong number beside it.
  aed_pads: null,
  aed_battery: null,
  expiry: null,
  note: null,
};

/** Which clocks the service form offers per kind: tanks compliance only, life support service, soft goods notes. */
export const GEAR_SERVICE_KINDS_FOR: Record<GearItemKind, readonly GearServiceKind[]> = {
  bcd: ["service", "note"],
  regulator: ["service", "note"],
  wetsuit: ["note"],
  boots: ["note"],
  mask: ["note"],
  fins: ["note"],
  weights: ["note"],
  dive_computer: ["service", "note"],
  gopro: ["note"],
  tank: ["visual_inspection", "hydro_test", "o2_clean", "note"],
  drysuit: ["note"],
  hood: ["note"],
  gloves: ["note"],
  torch: ["service", "note"],
  dpv: ["service", "note"],
  smb: ["note"],
  reel: ["note"],
  camera: ["note"],
  nitrox_analyzer: ["service", "note"],
  // The cylinder's two compliance clocks as on any tank, and the regulator's
  // service. The O2 kit is the boat's first safety-kit kind (roadmap N-08).
  o2_kit: ["service", "hydro_test", "visual_inspection", "note"],
  aed: ["aed_pads", "aed_battery", "visual_inspection", "note"],
  first_aid_kit: ["expiry", "visual_inspection", "note"],
  flares: ["expiry", "note"],
  other: ["service", "note"],
};

/** A physical register demand derived from one rental-fit piece. */
export type GearAssignmentNeed = {
  kind: GearItemKind;
  size: string | null;
  /** A drysuit diver's fins and gloves: the stated size is a starting point; nothing proposes a unit on it. */
  sizeIsAStart?: true;
};

/** Each requested piece reserves only its matching physical unit. */
export function gearAssignmentNeeds(
  piece: Pick<{ kind: RentalItemKind; size: string | null }, "kind" | "size">,
): GearAssignmentNeed[] {
  return [{ kind: piece.kind, size: piece.size }];
}

/** Every rental-fit piece, so fit kinds are derived rather than listed twice. */
const RENTAL_FIT_PIECES: Record<RentalItemKind, true> = {
  bcd: true,
  regulator: true,
  wetsuit: true,
  boots: true,
  mask: true,
  fins: true,
  weights: true,
  dive_computer: true,
  gopro: true,
  drysuit: true,
  hood: true,
  gloves: true,
  torch: true,
  smb: true,
};

const ONE_PER_DIVER_KINDS: ReadonlySet<GearItemKind> = new Set(
  (Object.keys(RENTAL_FIT_PIECES) as RentalItemKind[]).flatMap((kind) =>
    gearAssignmentNeeds({ kind, size: null }).map((need) => need.kind),
  ),
);

/** Whether a diver takes at most one of this kind: fit kinds only; tanks and register-only kinds are unlimited. */
export function gearKindIsOnePerDiver(kind: GearItemKind): boolean {
  return ONE_PER_DIVER_KINDS.has(kind);
}

const LIFE_SUPPORT_KINDS: ReadonlySet<GearItemKind> = new Set([
  "bcd",
  "regulator",
  "dive_computer",
]);

/**
 * Units a diver breathes or ascends by: a hand pick with a lapsed clock or open concern asks "assign
 * anyway". Distinct from `PULL_STARTS_TICKED_KINDS` on purpose.
 */
export function gearKindIsLifeSupport(kind: GearItemKind): boolean {
  return LIFE_SUPPORT_KINDS.has(kind);
}

const PULL_STARTS_TICKED_KINDS: ReadonlySet<GearItemKind> = new Set(["regulator", "bcd", "tank"]);

/**
 * Whether "Pull for service" starts ticked for a problem unit: regulator, BCD, cylinder. Distinct from
 * `LIFE_SUPPORT_KINDS`: a doubtful computer may be re-lent knowingly; a bad cylinder comes off the rack.
 */
export function pullStartsTicked(kind: GearItemKind): boolean {
  return PULL_STARTS_TICKED_KINDS.has(kind);
}

/**
 * One clock's latest reading, with a dive interval for dual-clocked units ("whichever comes first").
 * `divesSince` is a floor from recorded reservations, never a fact: shown as "at least", gates nothing.
 */
export type GearServiceClock = {
  kind: GearServiceKind;
  servicedOn: CalendarDate;
  nextDueOn: CalendarDate | null;
  /** The dive interval for this clock, when the shop recorded one with it. */
  nextDueDives?: number | null;
  /** Dives recorded against this unit since `servicedOn`. A floor — see above. */
  divesSince?: number | null;
};

/** "Due soon" window: catches the next service run. */
export const GEAR_SERVICE_DUE_SOON_DAYS = 30;

/** The dive-clock twin of {@link GEAR_SERVICE_DUE_SOON_DAYS}. */
export const GEAR_SERVICE_DUE_SOON_DIVES = 10;

/** Progress through the dive interval, so a surface says which clock ran out. */
type GearServiceDives = { since: number; due: number };

export type GearServiceState =
  | { state: "no_clock" }
  | { state: "ok"; kind: GearServiceKind; nextDueOn: CalendarDate; dives?: GearServiceDives }
  | {
      state: "due_soon";
      kind: GearServiceKind;
      nextDueOn: CalendarDate;
      daysLeft: number;
      dives?: GearServiceDives;
    }
  | {
      state: "overdue";
      kind: GearServiceKind;
      nextDueOn: CalendarDate;
      daysOverdue: number;
      dives?: GearServiceDives;
    };

/** A unit's most urgent clock as a state; earliest `nextDueOn` wins. Informs, never gates. */
export function gearServiceState(
  clocks: readonly GearServiceClock[],
  todayLocal: CalendarDate,
): GearServiceState {
  let worst: GearServiceState | null = null;
  for (const clock of clocks) {
    const state = clockState(clock, todayLocal);
    if (!state) continue;
    if (!worst || outranks(state, worst)) worst = state;
  }
  return worst ?? { state: "no_clock" };
}

/** A tank's oxygen cleaning on a day: `current`, `lapsed`, or `never`. */
export type O2CleanStanding = "current" | "lapsed" | "never";

/** A tank's O2 cleaning on `onDate` (due date, or within `GEAR_SERVICE_INTERVAL_MONTHS.o2_clean`); informs the EANx warning only. */
export function o2CleanStanding(
  clocks: readonly GearServiceClock[],
  onDate: CalendarDate,
): O2CleanStanding {
  const clock = clocks.find((candidate) => candidate.kind === "o2_clean");
  if (!clock) return "never";
  const dueOn =
    clock.nextDueOn ??
    shiftCalendarDateMonths(clock.servicedOn, GEAR_SERVICE_INTERVAL_MONTHS.o2_clean ?? 12);
  return calendarDaysBetween(onDate, dueOn) >= 0 ? "current" : "lapsed";
}

/** One clock's own verdict, taking whichever of its two intervals bites first. */
function clockState(clock: GearServiceClock, todayLocal: CalendarDate): GearServiceState | null {
  if (!clock.nextDueOn) return null;
  const base = { kind: clock.kind, nextDueOn: clock.nextDueOn };
  const days = calendarDaysBetween(todayLocal, clock.nextDueOn);
  const byDate: GearServiceState =
    days < 0
      ? { state: "overdue", ...base, daysOverdue: -days }
      : days <= GEAR_SERVICE_DUE_SOON_DAYS
        ? { state: "due_soon", ...base, daysLeft: days }
        : { state: "ok", ...base };

  // The dive clock only escalates: "whichever comes first", not "instead of".
  const due = clock.nextDueDives;
  const since = clock.divesSince;
  if (!due || since === null || since === undefined) return byDate;
  const dives: GearServiceDives = { since, due };
  const byDives: GearServiceState =
    since >= due
      ? { state: "overdue", ...base, daysOverdue: Math.max(0, -days), dives }
      : since >= due - GEAR_SERVICE_DUE_SOON_DIVES
        ? { state: "due_soon", ...base, daysLeft: Math.max(0, days), dives }
        : byDate;
  // When both clocks land on the same verdict the dive one carries the numbers,
  // because it is the one the reader cannot work out from a calendar.
  return outranks(byDives, byDate) || byDives.state === byDate.state ? byDives : byDate;
}

const URGENCY = { no_clock: 0, ok: 1, due_soon: 2, overdue: 3 } as const;

/** True when `a` is the more urgent of the two, earliest deadline breaking a tie. */
function outranks(a: GearServiceState, b: GearServiceState): boolean {
  if (URGENCY[a.state] !== URGENCY[b.state]) return URGENCY[a.state] > URGENCY[b.state];
  if (a.state === "no_clock" || b.state === "no_clock") return false;
  return a.nextDueOn < b.nextDueOn;
}

/**
 * The unit is due for service: pulled, or a clock run out or due soon. One predicate so the row's
 * sentence and the Service-due list agree. The 30-day window lives in {@link gearServiceState}.
 * Informs, never gates (ADR 20260815-minimal-gear-register).
 */
export function gearServiceIsDue(
  item: { status: GearItemStatus },
  serviceState: GearServiceState,
): boolean {
  if (item.status !== "in_service") return true;
  return serviceState.state === "due_soon" || serviceState.state === "overdue";
}

/**
 * A unit the software never chooses for anyone: a run-out clock or an open service concern
 * (`serviceConcernStillOpen`). Proposals skip it and the counter refuses it as life support.
 */
export function gearServiceKeepsUnitBack(unit: {
  serviceState: { state: string };
  serviceConcern?: boolean;
}): boolean {
  return unit.serviceState.state === "overdue" || Boolean(unit.serviceConcern);
}

/** The inclusive shop-local date range a reservation covers. */
export type ReservationWindow = { from: CalendarDate; until: CalendarDate };

/** The shop-local days a trip's rental gear is spoken for. */
export function tripReservationWindow(
  trip: { startsAt: Date; endsAt: Date },
  timeZone: string,
): ReservationWindow {
  const from = calendarDateInTimezone(trip.startsAt, timeZone);
  const until = calendarDateInTimezone(trip.endsAt, timeZone);
  return { from, until: until >= from ? until : from };
}

/**
 * A reservation's phase, derived and in shop-local days. A lapsed window splits on `checkedOutAt`:
 * `overdue` (out with a diver: call) vs `never_picked_up` (release it).
 */
export type GearReservationPhase =
  | "reserved"
  | "out"
  | "due_back_today"
  | "overdue"
  | "never_picked_up"
  | "returned";

export function reservationPhase(
  reservation: {
    checkedOutAt: Date | null;
    returnedAt: Date | null;
    reservedUntil: CalendarDate;
  },
  todayLocal: CalendarDate,
): GearReservationPhase {
  if (reservation.returnedAt) return "returned";
  if (reservation.reservedUntil < todayLocal) {
    return reservation.checkedOutAt ? "overdue" : "never_picked_up";
  }
  if (reservation.reservedUntil === todayLocal) return "due_back_today";
  return reservation.checkedOutAt ? "out" : "reserved";
}

/** The register's three groups (ADR 20260827-the-shops-shelves): Out, Overdue, On the wall. */
export type GearRegisterGroupName = "out" | "overdue" | "onWall";

/**
 * Which group a unit is filed under ({@link pickDisplayReservation}); every phase maps to exactly one
 * (`gear.test.ts`). A lapsed window is Overdue whether or not it left; uncollected sits in Out once begun.
 */
export function gearRegisterGroup(
  reservation: {
    reservedFrom: CalendarDate;
    reservedUntil: CalendarDate;
    checkedOutAt: Date | null;
    returnedAt: Date | null;
  } | null,
  todayLocal: CalendarDate,
): GearRegisterGroupName {
  if (!reservation) return "onWall";
  switch (reservationPhase(reservation, todayLocal)) {
    case "overdue":
    case "never_picked_up":
      return "overdue";
    case "out":
    case "due_back_today":
      return "out";
    case "reserved":
      // `reserved` covers both "spoken for next Saturday" and "the window is
      // open and nobody has collected it" — only the start date separates them.
      return reservation.reservedFrom <= todayLocal ? "out" : "onWall";
    case "returned":
      return "onWall";
  }
}

/** Which open reservation the row talks about: overdue, then covering today, then nearest upcoming. */
export function pickDisplayReservation<
  T extends { reservedFrom: CalendarDate; reservedUntil: CalendarDate; returnedAt: Date | null },
>(reservations: readonly T[], todayLocal: CalendarDate): T | null {
  const open = reservations.filter((reservation) => !reservation.returnedAt);
  if (open.length === 0) return null;
  const overdue = open
    .filter((reservation) => reservation.reservedUntil < todayLocal)
    .sort((a, b) => a.reservedUntil.localeCompare(b.reservedUntil));
  if (overdue[0]) return overdue[0];
  const sorted = [...open].sort((a, b) => a.reservedFrom.localeCompare(b.reservedFrom));
  const current = sorted.find(
    (reservation) =>
      reservation.reservedFrom <= todayLocal && reservation.reservedUntil >= todayLocal,
  );
  return current ?? sorted[0] ?? null;
}

/** Candidate units for a kind and size: exact size, unsized, rest; alphabetical. Ranking only (H-20260724-initial-gear-policy-sizing). */
export function rankUnitsForSize<T extends { label: string; size: string | null }>(
  units: readonly T[],
  wantedSize: string | null,
): T[] {
  const wanted = wantedSize?.trim().toLowerCase() ?? null;
  const band = (unit: T): number => {
    if (!wanted) return unit.size ? 1 : 0;
    const size = unit.size?.trim().toLowerCase() ?? null;
    if (size === wanted) return 0;
    if (!size) return 1;
    return 2;
  };
  return [...units].sort((a, b) => band(a) - band(b) || a.label.localeCompare(b.label));
}

/** The same ordering split into exact-size and other free units; `exact` is empty when no size was asked. */
export function groupUnitsForSize<T extends { label: string; size: string | null }>(
  units: readonly T[],
  wantedSize: string | null,
): { exact: T[]; rest: T[] } {
  const wanted = wantedSize?.trim().toLowerCase() ?? null;
  const ranked = rankUnitsForSize(units, wantedSize);
  if (!wanted) return { exact: [], rest: ranked };
  const exact: T[] = [];
  const rest: T[] = [];
  for (const unit of ranked) {
    (unit.size?.trim().toLowerCase() === wanted ? exact : rest).push(unit);
  }
  return { exact, rest };
}

/** How a rental set came home, "All good" first; shared by the pg enum, the schema and the buttons. */
export const GEAR_RETURN_OUTCOMES = ["all_good", "fit_adjusted", "service_concern"] as const;
export type GearReturnOutcome = (typeof GEAR_RETURN_OUTCOMES)[number];

/** The care that clears a service concern: `service` for serviced kinds, a tank's own checks, else a dated note. */
export function serviceConcernClearingKinds(kind: GearItemKind): readonly GearServiceKind[] {
  const offered = GEAR_SERVICE_KINDS_FOR[kind] ?? [];
  if (offered.includes("service")) return ["service"];
  const checks = offered.filter((offeredKind) => offeredKind !== "note");
  if (checks.length > 0) return checks;
  return ["note"];
}

/**
 * Whether a unit's last return still stands as a service concern: until the clearing care is written
 * after it (same day needs a later timestamp). Only the most recent return that said something counts.
 */
export function serviceConcernStillOpen(
  kind: GearItemKind,
  lastReturn: { outcome: string | null; returnedOn: CalendarDate; returnedAt: Date } | null,
  events: readonly { kind: GearServiceKind; servicedOn: CalendarDate; createdAt: Date }[],
): boolean {
  if (lastReturn?.outcome !== "service_concern") return false;
  const clearing = serviceConcernClearingKinds(kind);
  return !events.some(
    (event) =>
      clearing.includes(event.kind) &&
      (event.servicedOn > lastReturn.returnedOn ||
        (event.servicedOn === lastReturn.returnedOn &&
          event.createdAt.getTime() >= lastReturn.returnedAt.getTime())),
  );
}

/** Concerns returned while the unit is already on the bench, newest first, unanswered by a later service. */
export function benchReturnConcerns(
  item: { status: "in_service" | "needs_service"; serviceNote: string | null },
  reservations: ReadonlyArray<{
    returnOutcome: GearReturnOutcome | null;
    returnNote: string | null;
    returnedAt: Date | null;
  }>,
  history: ReadonlyArray<{ servicedOn: CalendarDate; kind: GearServiceKind; createdAt: Date }>,
  timeZone: string,
): { note: string; returnedOn: CalendarDate }[] {
  if (item.status !== "needs_service") return [];
  // A condition note answers no concern; any real work on the unit does.
  const work = history.filter((event) => event.kind !== "note");
  const answered = (returnedOn: CalendarDate, returnedAt: Date) =>
    work.some(
      (event) =>
        event.servicedOn > returnedOn ||
        (event.servicedOn === returnedOn && event.createdAt.getTime() >= returnedAt.getTime()),
    );
  const ownNote = item.serviceNote?.trim() ?? "";
  return reservations
    .flatMap((reservation) => {
      const note = reservation.returnNote?.trim() ?? "";
      if (reservation.returnOutcome !== "service_concern" || !reservation.returnedAt) return [];
      if (note === "" || note === ownNote) return [];
      const returnedOn = calendarDateInTimezone(reservation.returnedAt, timeZone);
      if (answered(returnedOn, reservation.returnedAt)) return [];
      return [{ note, returnedOn, at: reservation.returnedAt.getTime() }];
    })
    .sort((a, b) => b.at - a.at)
    .map(({ note, returnedOn }) => ({ note, returnedOn }));
}
