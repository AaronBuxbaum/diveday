/**
 * Trip prep: a checklist to pack against, never an allocation (reserving is the gear register's,
 * ADR 20260815-minimal-gear-register). Safety invariants (glossary: Rental fit, Nitrox):
 *   - one tank per diver per planned dive, so tanks never come out short of the plan;
 *   - nitrox only for a diver whose card is verified now, re-checked here; otherwise air and a blocker;
 *   - diving crew (divemasters, instructors) get one air tank per dive; dry crew are never counted.
 */

import {
  isDiver,
  type ParticipantType,
  rentsGear,
  rentsKind,
} from "@/lib/bookings/participant-types";
import type { DiveRecencyBand } from "@/lib/certifications/dive-recency";
import type { GearItemKind } from "@/lib/gear/gear";
import { rentalFitCompleteness, type SizedRentalKind } from "@/lib/gear/rentals";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import {
  catalogScope,
  heldPieces,
  KIND_ORDER,
  paidPiecesAtCheckIn,
  prepLineKey,
  rentedItems,
  statedSizeItems,
} from "./rented-pieces";

export type RentalItemKind =
  | "bcd"
  | "regulator"
  | "wetsuit"
  | "boots"
  | "mask"
  | "fins"
  | "weights"
  | "dive_computer"
  | "gopro"
  | "drysuit"
  | "hood"
  | "gloves"
  | "torch"
  | "smb";

/** The kinds a flagged diver's stated sizes are listed under (`statedSizeItems`). */
export type StatedSizeKind = "bcd" | "wetsuit" | "boots" | "fins" | "drysuit" | "hood" | "gloves";

export type RentalFit = {
  rentsBcd: boolean;
  rentsRegulator: boolean;
  rentsWetsuit: boolean;
  rentsMask: boolean;
  rentsFins: boolean;
  rentsWeights: boolean;
  rentsDiveComputer: boolean;
  rentsGopro: boolean;
  rentsDrysuit: boolean;
  rentsHood: boolean;
  rentsGloves: boolean;
  rentsTorch: boolean;
  rentsSmb: boolean;
  bcdSize: string | null;
  wetsuitSize: string | null;
  /** On the drysuit scale, never the wetsuit's (schema.ts). */
  drysuitSize: string | null;
  /** Free text, like the drysuit's (H-20261007-hood-glove-sizes): a hood and gloves both by size and thickness. */
  hoodSize: string | null;
  gloveSize: string | null;
  bootSize: string | null;
  finSize: string | null;
  weightPreference: string | null;
  /** The diver is in a drysuit (H-20260916-rental-fit-describe-shop); keys the in-water weight check. */
  divesDry: boolean;
  /**
   * Flagged for hands-on fitting (H-20260724-initial-gear-policy-sizing): pieces stay on the list with
   * the count, but sized pieces carry no size. Unsized kit, weights and tanks are untouched.
   */
  needsStaffFitAt?: Date | null;
  needsStaffFitNote?: string | null;
  /** When a fit was stated; null means the row only holds a note and reads as no fit (`fit_stated_at`). */
  fitStatedAt?: Date | null;
};

/** Whether the row records a fit; `undefined` reads as stated so hand-built fits are not dropped. */
function fitIsStated(fit: RentalFit): boolean {
  return fit.fitStatedAt !== null;
}

export type PrepDiver = {
  bookingId: string;
  personId: string;
  fullName: string;
  /** Null when the shop has never recorded a fit for this diver. */
  fit: RentalFit | null;
  wantsNitrox: boolean;
  hasVerifiedNitroxCard: boolean;
  /** A held seat: `fit` null, no nitrox card, booked-as name; sizes wait for the desk. Absent is false. */
  identityHeld?: boolean;
  /** Register kinds this booking holds; a held piece is never marked `notOffered`. Absent keeps every mark. */
  heldGearKinds?: readonly GearItemKind[];
  /** What the seat paid for at checkout (`paid_rental_kinds`), read only for a held seat: racked unsized. */
  paidRentalKinds?: readonly RentalItemKind[];
  /** Time since last dive as answered on `/ready`; null is silence and renders nothing. */
  lastDivedBand: DiveRecencyBand | null;
  /** Lodging / hotel location stated by diver on /ready (text). */
  hotelPickupLocation?: string | null;
  /** Staff-set pickup time for this booking (e.g. "07:15"). */
  pickupTime?: string | null;
  /** This seat's meal preference for the galley, not an allergy record. */
  dietaryNote?: string | null;
  /** ADR 20261007-participant-types: a rider is packed nothing; a snorkeler surface kit and no tank. */
  participantType: ParticipantType;
};

export type HotelPickupRun = {
  bookingId: string;
  diverName: string;
  hotelPickupLocation: string;
  pickupTime: string | null;
};

/**
 * Derives the morning's hotel van run from the roster's pickup requests.
 * Ordered by pickup time (earliest first), then untimed pickups by hotel name.
 */
export function buildHotelPickupList(divers: readonly PrepDiver[]): HotelPickupRun[] {
  const result: HotelPickupRun[] = [];
  for (const diver of divers) {
    if (diver.hotelPickupLocation?.trim()) {
      result.push({
        bookingId: diver.bookingId,
        diverName: diver.fullName,
        hotelPickupLocation: diver.hotelPickupLocation.trim(),
        pickupTime: diver.pickupTime ? diver.pickupTime.trim() : null,
      });
    }
  }

  return result.sort((a, b) => {
    if (a.pickupTime && b.pickupTime) {
      const cmp = a.pickupTime.localeCompare(b.pickupTime);
      if (cmp !== 0) return cmp;
    } else if (a.pickupTime) {
      return -1;
    } else if (b.pickupTime) {
      return 1;
    }
    const locCmp = a.hotelPickupLocation.localeCompare(b.hotelPickupLocation);
    if (locCmp !== 0) return locCmp;
    return a.diverName.localeCompare(b.diverName);
  });
}

/** The packing list read down the rack (`item`) or down the roster (`diver`), kept in `?group=`. */
export type PrepGrouping = "item" | "diver";

/** Narrows an untrusted `?group=`; anything else reads as the `item` default. */
export function isPrepGrouping(value: string | undefined): value is PrepGrouping {
  return value === "item" || value === "diver";
}

/** One piece to pull: an item, the size to pull it in, and whether that size is deferred. */
export type PrepPiece = {
  kind: RentalItemKind;
  size: string | null;
  fitAtCheckIn: boolean;
  /** A drysuit diver's weights: the stated weighting is a wetsuit answer, never a number to pack. */
  drysuitWeightCheck: boolean;
  /** A drysuit diver's fins: the stated size is a bare foot's, not the pair over the boot. */
  drysuitFinFit: boolean;
  /** A drysuit diver's gloves (H-20261007-hood-glove-sizes): wet or dry is still to settle. */
  drysuitGloves: boolean;
  /**
   * The fit asks for it and the catalog no longer offers it: kept and named, never silently dropped.
   * Never set on a piece this booking already holds (H-20260916-rental-fit-describe-shop).
   */
  notOffered: boolean;
};

/** One person a packing line is for, keyed by booking id since two divers can share a name. */
export type PrepLineDiver = { bookingId: string; fullName: string };

/** One row of the packing list: N of this item in this size, and who they're for. */
export type PrepLine = {
  kind: RentalItemKind;
  /** Null when the item is rented but no size was ever recorded. */
  size: string | null;
  count: number;
  divers: PrepLineDiver[];
  /** Flagged for hands-on fitting: a real count with a deliberately absent size, unlike a plain null. */
  fitAtCheckIn: boolean;
  /** Drysuit divers: lead is settled in the water, a third kind of absent size. */
  drysuitWeightCheck: boolean;
  /** Drysuit divers: a shoe size whose fins must clear a boot, so a separate row from wetsuit fins. */
  drysuitFinFit: boolean;
  /** These divers are in drysuits and rent gloves: wet or dry is still to settle (`PrepPiece`). */
  drysuitGloves: boolean;
  /** Not in the catalog any more and not held; {@link prepLineKey} splits rows on it. */
  notOffered: boolean;
};

/**
 * One diver's row, in the by-item order. Every diver gets one, even with nothing to pull, and
 * `state` says which nothing: nobody asked, or they bring their own.
 */
type PrepDiverLine = {
  bookingId: string;
  personId: string;
  fullName: string;
  items: PrepPiece[];
  /** `identity_held`: sizes wait until the desk confirms who this is; nothing packed. */
  state: "rents" | "own_kit" | "not_recorded" | "identity_held";
  /** Carried through so the by-diver view can show it beside the name. */
  lastDivedBand: DiveRecencyBand | null;
};

type TankPlan = {
  /** total = (diverCount + crewCount) × diveCount. */
  total: number;
  air: number;
  nitrox: number;
};

type NitroxBlocker = {
  bookingId: string;
  personId: string;
  fullName: string;
  /** `identity_held`: the card may be somebody else's until the desk confirms. */
  reason: "no_verified_card" | "identity_held";
};

export type DivePrepChecklist = {
  diveCount: number;
  diverCount: number;
  /** One snorkel vest per snorkeler seat, held seats included; no fit or catalog needed. */
  snorkelVests: number;
  /** Divemasters and instructors assigned to the trip who dive it and need their own tanks. */
  crewCount: number;
  tanks: TankPlan;
  lines: PrepLine[];
  /** The same pieces regrouped per diver, from the same `rentedItems` call so the groupings cannot drift. */
  diverLines: PrepDiverLine[];
  /** Divers who asked for enriched air but have no verified card — packed as air. */
  nitroxBlockers: NitroxBlocker[];
  /** Held seats: nothing of the matched record is packed; what the seat paid for is racked unsized. */
  heldSeats: {
    bookingId: string;
    personId: string;
    fullName: string;
    /** What the seat paid for at checkout, as the diver ticked it (no boots). */
    paidFor: RentalItemKind[];
  }[];
  /**
   * Divers the packing list can't be built from yet, per item (`rentalFitCompleteness`). `state`
   * separates never asked from partly blank; a partial fit still packs the sizes it gave.
   */
  diversWithIncompleteFit: {
    fullName: string;
    personId: string;
    state: "not_recorded" | "incomplete";
    /** Unsized pieces as codes; empty for `not_recorded`. */
    missing: SizedRentalKind[];
  }[];
  /** Flagged for hands-on fitting (H-20260724-initial-gear-policy-sizing); pieces stay with sizes blanked. */
  diversNeedingStaffFit: {
    personId: string;
    fullName: string;
    note: string | null;
    /** What they asked for, as codes: a starting point for the captain's dock fitting, not an allocation. */
    statedSizes: { kind: StatedSizeKind; size: string }[];
    /** Whole days since the flag: an old flag is a prompt to re-ask. */
    flaggedDaysAgo: number;
  }[];
};

/** A diver breathes enriched air only while their card is verified. */
export function nitroxTanksApproved(diver: PrepDiver): boolean {
  return diver.wantsNitrox && diver.hasVerifiedNitroxCard;
}

/** The packing list while it is being built, one diver at a time. */
type Packing = Pick<
  DivePrepChecklist,
  | "diverLines"
  | "nitroxBlockers"
  | "heldSeats"
  | "diversWithIncompleteFit"
  | "diversNeedingStaffFit"
> & { grouped: Map<string, PrepLine> };

function addPiece(grouped: Map<string, PrepLine>, item: PrepPiece, diver: PrepDiver): void {
  const key = `${item.kind}:${prepLineKey(item)}`;
  const forDiver = { bookingId: diver.bookingId, fullName: diver.fullName };
  const line = grouped.get(key);
  if (line) {
    line.count += 1;
    line.divers.push(forDiver);
    return;
  }
  grouped.set(key, {
    kind: item.kind,
    size: item.size,
    count: 1,
    divers: [forDiver],
    fitAtCheckIn: item.fitAtCheckIn,
    drysuitWeightCheck: item.drysuitWeightCheck,
    drysuitFinFit: item.drysuitFinFit,
    drysuitGloves: item.drysuitGloves,
    notOffered: item.notOffered,
  });
}

/** The rack order: by kind, then size, with each kind of absent size in a fixed place. */
function comparePrepLines(a: PrepLine, b: PrepLine): number {
  const byKind = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
  if (byKind !== 0) return byKind;
  // Fit-at-check-in sorts last for its kind.
  if (a.fitAtCheckIn !== b.fitAtCheckIn) return a.fitAtCheckIn ? 1 : -1;
  if (a.size === null) {
    if (b.size !== null) return 1;
    // An in-water weight check (an instruction) sorts above an unrecorded size (a gap).
    if (a.drysuitWeightCheck !== b.drysuitWeightCheck) return a.drysuitWeightCheck ? -1 : 1;
    // Likewise drysuit fins above a missing shoe size.
    if (a.drysuitFinFit !== b.drysuitFinFit) return a.drysuitFinFit ? -1 : 1;
    if (a.drysuitGloves !== b.drysuitGloves) return a.drysuitGloves ? -1 : 1;
    return 0;
  }
  if (b.size === null) return -1;
  const bySize = a.size.localeCompare(b.size);
  if (bySize !== 0) return bySize;
  // One stated size, two rows (`prepLineKey`): bare-foot pair, then drysuit pair.
  if (a.drysuitFinFit !== b.drysuitFinFit) return a.drysuitFinFit ? 1 : -1;
  if (a.drysuitGloves !== b.drysuitGloves) return a.drysuitGloves ? 1 : -1;
  return 0;
}

/** A held seat. Sizes wait for the desk; what the seat paid for is racked unsized. */
function packHeldSeat(
  packing: Packing,
  diver: PrepDiver,
  offered: ReturnType<typeof catalogScope>,
): void {
  const paid = new Set(diver.paidRentalKinds ?? []);
  packing.heldSeats.push({
    bookingId: diver.bookingId,
    personId: diver.personId,
    fullName: diver.fullName,
    paidFor: KIND_ORDER.filter((kind) => paid.has(kind)),
  });
  const items = paidPiecesAtCheckIn(
    diver.paidRentalKinds ?? [],
    offered,
    heldPieces(diver.heldGearKinds),
  ).filter((item) => rentsKind(diver.participantType, item.kind));
  packing.diverLines.push({
    bookingId: diver.bookingId,
    personId: diver.personId,
    fullName: diver.fullName,
    items,
    state: "identity_held",
    lastDivedBand: isDiver(diver.participantType) ? diver.lastDivedBand : null,
  });
  for (const item of items) addPiece(packing.grouped, item, diver);
}

/** A confirmed seat: its pieces from the stated fit, and whatever the desk still has to ask. */
function packDiver(
  packing: Packing,
  diver: PrepDiver,
  scope: {
    offered: ReturnType<typeof catalogScope>;
    offeredKinds: readonly string[] | undefined;
    now: Date;
  },
): void {
  // Asked of every diver, including ones with a row: a partial fit is named and still packed.
  // A snorkeler is chased for surface kit only.
  const fit = rentalFitCompleteness(diver.fit, scope.offeredKinds, diver.participantType);
  if (fit.state !== "complete") {
    packing.diversWithIncompleteFit.push({
      fullName: diver.fullName,
      personId: diver.personId,
      state: fit.state,
      missing: fit.state === "incomplete" ? fit.missing : [],
    });
  }
  // No fit on file: nothing to pack, but the roster row stays as the loose end.
  if (!diver.fit || !fitIsStated(diver.fit)) {
    packing.diverLines.push({
      bookingId: diver.bookingId,
      personId: diver.personId,
      fullName: diver.fullName,
      items: [],
      state: "not_recorded",
      // A snorkeler is not asked recency (ADR 20261007-participant-types).
      lastDivedBand: isDiver(diver.participantType) ? diver.lastDivedBand : null,
    });
    return;
  }
  // Flagged: named here and still packed below, sized items without a size.
  if (diver.fit.needsStaffFitAt) {
    packing.diversNeedingStaffFit.push({
      personId: diver.personId,
      fullName: diver.fullName,
      note: diver.fit.needsStaffFitNote?.trim() || null,
      statedSizes: statedSizeItems(diver.fit),
      flaggedDaysAgo: Math.max(
        0,
        Math.floor((scope.now.getTime() - diver.fit.needsStaffFitAt.getTime()) / DAY_MS),
      ),
    });
  }
  // One call, both groupings, in `KIND_ORDER`.
  const items = rentedItems(diver.fit, scope.offered, heldPieces(diver.heldGearKinds)).filter(
    (item) => rentsKind(diver.participantType, item.kind),
  );
  packing.diverLines.push({
    bookingId: diver.bookingId,
    personId: diver.personId,
    fullName: diver.fullName,
    items,
    state: items.length > 0 ? "rents" : "own_kit",
    lastDivedBand: isDiver(diver.participantType) ? diver.lastDivedBand : null,
  });
  for (const item of items) addPiece(packing.grouped, item, diver);
}

/** Builds one departure's packing list. Divers are never dropped; gaps are named in `diversWithIncompleteFit`. */
export function buildDivePrepChecklist(input: {
  divers: PrepDiver[];
  plannedDives: number;
  /** Names of the trip's diving crew (instructor/divemaster) — air tanks only, no rental fit. */
  divingCrew?: string[];
  /**
   * The shop's catalog: scopes completeness and marks dropped pieces (`notOffered`), but never decides
   * drysuit (`divesDry`). Omitted, every item counts: over-including is safe.
   */
  offeredKinds?: readonly string[];
  /** Injectable for tests; defaults to the clock (src/lib/time/clock.ts). */
  now?: Date;
}): DivePrepChecklist {
  const diveCount = Math.max(1, Math.trunc(input.plannedDives) || 1);
  // One catalog read, so the nag and the packing line never disagree.
  const offered = catalogScope(input.offeredKinds);
  const now = input.now ?? nowDate();
  const packing: Packing = {
    grouped: new Map(),
    diverLines: [],
    nitroxBlockers: [],
    heldSeats: [],
    diversWithIncompleteFit: [],
    diversNeedingStaffFit: [],
  };
  let nitroxDivers = 0;

  // Riders take nothing, snorkelers surface kit and no cylinder; head counts still count everyone
  // (ADR 20261007-participant-types). A held seat carries nothing of the matched record.
  const inWater = input.divers
    .filter((diver) => rentsGear(diver.participantType))
    .map((diver) =>
      diver.identityHeld ? { ...diver, fit: null, hasVerifiedNitroxCard: false } : diver,
    );
  for (const diver of inWater) {
    const diving = isDiver(diver.participantType);
    if (diving && nitroxTanksApproved(diver)) nitroxDivers += 1;
    else if (diver.wantsNitrox) {
      packing.nitroxBlockers.push({
        bookingId: diver.bookingId,
        personId: diver.personId,
        fullName: diver.fullName,
        reason: diver.identityHeld ? "identity_held" : "no_verified_card",
      });
    }

    if (diver.identityHeld) packHeldSeat(packing, diver, offered);
    else packDiver(packing, diver, { offered, offeredKinds: input.offeredKinds, now });
  }

  const lines = [...packing.grouped.values()].sort(comparePrepLines);
  for (const line of lines) {
    line.divers.sort(
      (a, b) => a.fullName.localeCompare(b.fullName) || a.bookingId.localeCompare(b.bookingId),
    );
  }

  const diverCount = inWater.filter((diver) => isDiver(diver.participantType)).length;
  const crewCount = input.divingCrew?.length ?? 0;
  return {
    diveCount,
    diverCount,
    snorkelVests: inWater.filter((diver) => diver.participantType === "snorkeler").length,
    crewCount,
    tanks: {
      total: (diverCount + crewCount) * diveCount,
      nitrox: nitroxDivers * diveCount,
      air: (diverCount - nitroxDivers + crewCount) * diveCount,
    },
    lines,
    // Alphabetical, so the roster is a list to walk down.
    diverLines: packing.diverLines.sort((a, b) => a.fullName.localeCompare(b.fullName)),
    nitroxBlockers: packing.nitroxBlockers,
    heldSeats: packing.heldSeats,
    diversWithIncompleteFit: packing.diversWithIncompleteFit,
    diversNeedingStaffFit: packing.diversNeedingStaffFit.sort((a, b) =>
      a.fullName.localeCompare(b.fullName),
    ),
  };
}

/**
 * One-line fit for a manifest, boarding or roster row. "Own kit" and "not asked" stay distinct: one is
 * an answer, the other a job. A code and params, since it also rides the offline manifest snapshot.
 */
export type RentalFitLine =
  | { state: "not_recorded" }
  | { state: "own_kit" }
  | { state: "needs_staff_fit"; note: string | null }
  | {
      state: "rents";
      /** On a drysuit diver's fins: a shoe size, the pair must clear the boot. Absent rather than `false`. */
      items: {
        kind: RentalItemKind;
        size: string | null;
        drysuitFinFit?: true;
        /** A drysuit diver's weights: blank because the stated number is a wetsuit answer. Absent rather than `false`. */
        drysuitWeightCheck?: true;
        /** The gloves of a diver in a drysuit: wet or dry is still to settle. Absent rather than `false`. */
        drysuitGloves?: true;
        /** A piece the catalog no longer offers, kept and marked like `PrepPiece.notOffered`. Absent rather than `false`. */
        notOffered?: true;
      }[];
    };

/**
 * The pieces a "Needs staff fit" diver still rents, sizes blanked as the packing list does, for the
 * Gear tab's pickers: the only door that reserves a tagged unit.
 */
export function staffFitPieces(
  fit: RentalFit | null,
  offeredKinds?: readonly string[],
): { kind: RentalItemKind; size: string | null }[] {
  if (!fit || !fitIsStated(fit) || !fit.needsStaffFitAt) return [];
  return rentedItems(fit, catalogScope(offeredKinds)).map((item) => ({
    kind: item.kind,
    size: item.size,
  }));
}

/**
 * `offeredKinds`: the catalog, optional as on {@link buildDivePrepChecklist}; pass it when held.
 * `heldGearKinds`: pieces this booking holds are not marked ({@link heldPieces}); absent keeps every mark.
 */
export function rentalFitLine(
  fit: RentalFit | null,
  offeredKinds?: readonly string[],
  /** The seat's type: a snorkeler's line names surface kit only, a rider's nothing (ADR 20261007-participant-types). */
  participantType?: ParticipantType,
  heldGearKinds?: readonly GearItemKind[],
): RentalFitLine {
  // A note-only row reads as no row: nothing to pack or claim.
  if (!fit || !fitIsStated(fit)) return { state: "not_recorded" };
  // A fourth state: "needs staff fit" is an open job at the dock, neither a size nor unasked.
  if (fit.needsStaffFitAt) {
    return { state: "needs_staff_fit", note: fit.needsStaffFitNote?.trim() || null };
  }
  const items = rentedItems(fit, catalogScope(offeredKinds), heldPieces(heldGearKinds))
    .filter((item) => participantType === undefined || rentsKind(participantType, item.kind))
    .map((item) => ({
      kind: item.kind,
      size: item.size,
      ...(item.drysuitFinFit ? { drysuitFinFit: true as const } : {}),
      ...(item.drysuitWeightCheck ? { drysuitWeightCheck: true as const } : {}),
      ...(item.drysuitGloves ? { drysuitGloves: true as const } : {}),
      ...(item.notOffered ? { notOffered: true as const } : {}),
    }));
  if (items.length === 0) return { state: "own_kit" };
  return { state: "rents", items };
}
