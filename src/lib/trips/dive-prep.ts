/**
 * Trip prep: what the shop lays out before a boat leaves, derived purely from
 * each diver's rental fit and the trip's planned dives. This is a checklist
 * to pack against, never an allocation — nothing *here* reserves a particular
 * item. Reserving is the gear register's separate, opt-in act (`src/lib/gear/gear.ts`,
 * `gear_reservations`; ADR 20260815-minimal-gear-register), layered beside
 * this checklist without changing a line of its math.
 *
 * Safety invariants (docs/product/glossary.md — Rental fit, Nitrox):
 *   - one tank per diver per planned dive, always, so the tank count can never
 *     come out short of the dive plan;
 *   - a nitrox tank is only counted for a diver whose enriched-air card is
 *     verified *right now*. The booking flag is re-checked here rather than
 *     trusted, so a card revoked after the request downgrades that diver to
 *     air and surfaces as a blocker instead of quietly filling EANx;
 *   - the divemasters and instructors assigned to the trip dive it too, and
 *     each gets one air tank per planned dive, same as a diver. Boat crew who
 *     stay dry (captain, deckhand) are not part of the dive plan and are never
 *     counted.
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
  /**
   * **The diver is in a drysuit**, their own or ours (H-20260916-rental-fit-describe-shop) —
   * `rental_fit_profiles.dives_dry`. What the diver wears, where every
   * `rents*` flag above is what the shop hands over. The in-water weight check
   * keys on it (see `rentedItems`).
   */
  divesDry: boolean;
  /**
   * Set when staff couldn't fill a requested size and flagged the diver for
   * hands-on fitting instead (H-20260724-initial-gear-policy-sizing). Their pieces stay on the packing lines
   * with the count intact — dropping them arrives a BCD short with nothing to
   * fit them from — but a *sized* piece carries no size, because packing a
   * size nobody chose is exactly what this state exists to prevent. Unsized
   * kit (regulator, computer, GoPro), weights, and tanks are untouched: none
   * has a stock size to be short of, and a diver never loses life support or
   * gas over a wetsuit.
   */
  needsStaffFitAt?: Date | null;
  needsStaffFitNote?: string | null;
  /**
   * When a fit was last *stated*. Null means the row is here for something
   * other than a fit — today, only to hold the diver's free-text note, saved on
   * its own. Read exactly as a missing row is: nothing to pack
   * from. Without it, every `rents_*` column's `true` default would put six
   * pieces nobody asked for on the packing list (schema.ts, `fit_stated_at`).
   */
  fitStatedAt?: Date | null;
};

/**
 * Whether this row records an actual fit, as opposed to existing only to carry
 * the diver's note. `undefined` reads as stated so a caller that builds a
 * `RentalFit` by hand (tests, the offline snapshot) is not silently dropped
 * from the packing list; only an explicit null means "note only".
 */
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
  /**
   * A held seat (glossary): the record attached may be somebody else's, so
   * `fit` is null and `hasVerifiedNitroxCard` false whatever that record
   * holds, and `fullName` is the name the seat was booked under. The sizes
   * wait until the desk confirms who this is. Absent is false.
   */
  identityHeld?: boolean;
  /**
   * The register kinds this booking holds a live reservation for
   * (`listTripGearAssignments`). A piece it already holds is never marked as
   * one the shop no longer rents (`PrepPiece.notOffered`). Absent
   * is "holds nothing", which keeps every mark: over-marking is the safe way.
   */
  heldGearKinds?: readonly GearItemKind[];
  /**
   * The rental pieces this seat paid for at checkout
   * (`bookings.paid_rental_kinds`). Read only for a held seat: its sizes are
   * the matched record's, but what it paid for is its own, so the pieces go on
   * the rack unsized, fitted at check-in.
   */
  paidRentalKinds?: readonly RentalItemKind[];
  /**
   * How long since this diver was last in the water, as they answered it on
   * `/ready`. Null for a booking taken before the question existed, or a diver
   * who skipped it — which is silence, not an answer, and renders nothing.
   */
  lastDivedBand: DiveRecencyBand | null;
  /** Lodging / hotel location stated by diver on /ready (text). */
  hotelPickupLocation?: string | null;
  /** Staff-set pickup time for this booking (e.g. "07:15"). */
  pickupTime?: string | null;
  /** This seat's meal preference for the galley, not an allergy record. */
  dietaryNote?: string | null;
  /**
   * What this seat is for (ADR 20261007-participant-types). A rider is packed
   * nothing and breathes no tank; a snorkeler is packed the surface kit they
   * rent and no tank.
   */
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

/**
 * Which way the one packing list is read: down the rack (every BCD together,
 * with its sizes) or down the roster (every diver, with their pieces). One set
 * of pieces, two groupings — the packer picks whichever matches how they are
 * walking the shop this morning, and the choice rides in `?group=` so it
 * survives a reload and a shared link.
 */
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
  /**
   * The weights piece of a diver in a drysuit, whose stated weighting is a
   * wetsuit answer and never a number to pack to (see `rentedItems`).
   */
  drysuitWeightCheck: boolean;
  /**
   * The fins piece of a diver in a drysuit, whose stated fin size is a bare
   * foot's and never the pair that goes over the boot (see `rentedItems`).
   */
  drysuitFinFit: boolean;
  /**
   * The gloves of a diver in a drysuit (H-20261007-hood-glove-sizes, dive-domain review). A drysuit
   * diver may wear wet gloves or dry gloves on a ring system, and those are
   * different things off the rack, so the line asks rather than reading like
   * any other pair to pull.
   */
  drysuitGloves: boolean;
  /**
   * **The diver's fit asks for this piece and the shop's catalog no longer
   * offers it.** The piece stays on the list and says so.
   *
   * Dropping it silently would be the write side's own bug moved one layer
   * down (`recordRentalFit`): the diver's answer was never
   * retracted, and a packing list that quietly loses a piece tells the packer
   * nothing while the fit behind it still records one. So the list
   * over-includes and names the reason, which is a loose end a staffer can
   * actually close — put the item back in the catalog, or ask the diver.
   *
   * **Never set on a piece this booking already holds** on the gear register
   * (a live reservation, `heldGearKinds`): the unit is on its peg with the
   * diver's name against it, so "you no longer rent this" would be the wrong
   * sentence a few rows from "Drysuit #3 · checked out" (H-20260916-rental-fit-describe-shop).
   */
  notOffered: boolean;
};

/**
 * One person a packing line is for. The booking id is who they are; the name is
 * only what is shown, because two divers on one departure can share a name
 * and a fold keyed on it would hand one packer both their kits.
 */
export type PrepLineDiver = { bookingId: string; fullName: string };

/** One row of the packing list: N of this item in this size, and who they're for. */
export type PrepLine = {
  kind: RentalItemKind;
  /** Null when the item is rented but no size was ever recorded. */
  size: string | null;
  count: number;
  divers: PrepLineDiver[];
  /**
   * This line's divers are flagged for hands-on fitting (H-20260724-initial-gear-policy-sizing), so the count is
   * real but the size is deliberately absent — bring a range in their band and
   * fit them in person. Distinct from a plain null size, which means nobody
   * ever wrote one down.
   */
  fitAtCheckIn: boolean;
  /**
   * These divers are in drysuits, so the lead they need is settled in the water
   * rather than packed to a stated number (see `rentedItems`). A third kind of
   * absent size, kept apart from the other two for the same reason they are
   * kept apart from each other: the answer at the dock differs.
   */
  drysuitWeightCheck: boolean;
  /**
   * These divers are in drysuits, so the size on this line is the shoe size
   * they stated and the fins pulled against it have to clear a drysuit boot
   * (see `rentedItems`). A size-9 line for a drysuit diver and a size-9 line
   * for a wetsuit diver are two different pairs off the rack, so they are two
   * rows.
   */
  drysuitFinFit: boolean;
  /** These divers are in drysuits and rent gloves: wet or dry is still to settle (`PrepPiece`). */
  drysuitGloves: boolean;
  /**
   * This line's item is not in the shop's catalog any more, and these divers
   * hold no unit of it (`PrepPiece`). Mostly a property of the shop, but a
   * booking that already holds the piece is not told otherwise,
   * so the same size can be two rows: the held ones and the ones to ask about.
   * {@link prepLineKey} reads it for that reason.
   */
  notOffered: boolean;
};

/**
 * One diver's row of the same packing list: everything to pull for this
 * person, in the same fixed item order the by-item rows use.
 *
 * Every diver on the roster gets a row, including the ones with nothing to
 * pull. The by-item rows can leave them out — an item nobody rents has no row
 * to be in — but a roster to walk down cannot: "this diver needs nothing" is
 * the answer the packer came for, and dropping them sends someone back to the
 * guest list to work out whether the name was handled or merely absent.
 * `state` says which kind of nothing it is, because the fix differs: nobody
 * asked, versus they bring their own.
 */
type PrepDiverLine = {
  bookingId: string;
  personId: string;
  fullName: string;
  items: PrepPiece[];
  /**
   * `identity_held`: a held seat, whose sizes wait until the desk confirms
   * who this is. Nothing is packed for it.
   */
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
  /**
   * `identity_held`: a held seat, whose card (if any) may be somebody else's;
   * the desk confirms who it is first, from the roster row.
   */
  reason: "no_verified_card" | "identity_held";
};

export type DivePrepChecklist = {
  diveCount: number;
  diverCount: number;
  /**
   * Snorkel vests to load: one per snorkeler seat. Free and
   * always on, so it waits on no fit and no catalog, and a held seat counts
   * too. Divers wear a BCD and riders stay aboard, so neither takes one.
   */
  snorkelVests: number;
  /** Divemasters and instructors assigned to the trip who dive it and need their own tanks. */
  crewCount: number;
  tanks: TankPlan;
  lines: PrepLine[];
  /**
   * The same pieces as `lines`, regrouped one row per diver. Built in the same
   * pass from the same `rentedItems` call, so the two groupings cannot drift
   * into telling the boat different things about one fit.
   */
  diverLines: PrepDiverLine[];
  /** Divers who asked for enriched air but have no verified card — packed as air. */
  nitroxBlockers: NitroxBlocker[];
  /**
   * Held seats (glossary): packed nothing of the matched record's until the
   * desk confirms who they are, because its fit and nitrox card may be
   * somebody else's; what the seat paid for is racked unsized.
   */
  heldSeats: {
    bookingId: string;
    personId: string;
    fullName: string;
    /** What the seat paid for at checkout, as the diver ticked it (no boots). */
    paidFor: RentalItemKind[];
  }[];
  /**
   * **Divers the packing list can't be built from yet.**
   *
   * This used to mean "no fit row at all", which quietly excused the more
   * common gap: a diver who ticked BCD, wetsuit and weights and supplied only
   * a shoe size had a row, so the prep list called them done and the packer
   * found out at the rack. A fit is a *size record* (glossary — **Complete
   * rental fit**), so the question is per item, and `rentalFitCompleteness`
   * (src/lib/gear/rentals.ts) is the one place that answers it.
   *
   * `state` keeps the two apart, because the fix differs: nobody has asked
   * this diver anything, versus somebody asked and some of it is still blank.
   * A partially-fitted diver still contributes every piece they rent to
   * `lines` — the sizes they *did* give are real, and dropping them would
   * under-pack the boat.
   */
  diversWithIncompleteFit: {
    fullName: string;
    personId: string;
    state: "not_recorded" | "incomplete";
    /**
     * The pieces with no size, as codes (`src/i18n/rental-labels.ts` resolves
     * them). Empty for `not_recorded`, where the answer is "all of it" and
     * naming five items would say less than the state already does.
     */
    missing: SizedRentalKind[];
  }[];
  /**
   * Divers whose stated size couldn't be filled, flagged for hands-on fitting
   * (H-20260724-initial-gear-policy-sizing). Their pieces stay on `lines` with the count intact and the size
   * blanked — fit them from what is actually aboard rather than packing
   * against a size the shop is short of.
   */
  diversNeedingStaffFit: {
    personId: string;
    fullName: string;
    note: string | null;
    /**
     * What they asked for, e.g. BCD L, wetsuit M — a code per piece, never a
     * rendered word (`src/i18n/rental-labels.ts` resolves `kind`). The person
     * doing the check-in fit is usually the captain, who can't edit the fit
     * and now sees no size anywhere on the packing line — without this,
     * "bring a range in their band" means starting from scratch on a moving
     * dock. It is a starting point, not an allocation.
     */
    statedSizes: { kind: StatedSizeKind; size: string }[];
    /**
     * Whole days since the flag was raised. A shortage is a fact about one
     * day, so an old flag is a prompt to re-ask the diver rather than a
     * standing truth — surfacing the age is what stops stale flags becoming
     * background noise the crew learns to skip past.
     */
    flaggedDaysAgo: number;
  }[];
};

/** A diver breathes enriched air only while their card is verified. */
export function nitroxTanksApproved(diver: PrepDiver): boolean {
  return diver.wantsNitrox && diver.hasVerifiedNitroxCard;
}

/**
 * Builds the packing list for one departure. Divers are never dropped: a diver
 * with no fit on file — or with half of one — still contributes tanks and is
 * named in `diversWithIncompleteFit` so the gap is visible rather than absent.
 */
export function buildDivePrepChecklist(input: {
  divers: PrepDiver[];
  plannedDives: number;
  /** Names of the trip's diving crew (instructor/divemaster) — air tanks only, no rental fit. */
  divingCrew?: string[];
  /**
   * The shop's own rental catalog (`shops.rental_items`), read by **both**
   * halves of this list.
   *
   * It scopes the completeness question to gear the shop still hands over, so
   * a fit written before the shop stopped renting BCDs doesn't flag a size
   * nobody can be given. It also decides which pieces are still the shop's to
   * hand over at all: a piece the catalog has dropped is marked
   * (`PrepPiece.notOffered`). It never decides whether a diver is in a
   * drysuit: that is their own answer (`divesDry`, H-20260916-rental-fit-describe-shop), so the weight check
   * and the fin sizing survive a catalog edit.
   *
   * Omit it and every item counts — which is what a caller with no catalog to
   * hand should want, since over-including is the safe direction.
   */
  offeredKinds?: readonly string[];
  /** Injectable for tests; defaults to the clock (src/lib/time/clock.ts). */
  now?: Date;
}): DivePrepChecklist {
  const diveCount = Math.max(1, Math.trunc(input.plannedDives) || 1);
  // One catalog read for the whole departure, shared by the completeness
  // question below and by `rentedItems`, so the nag and the packing line can
  // never disagree about what this shop still rents.
  const offered = catalogScope(input.offeredKinds);
  const grouped = new Map<string, PrepLine>();
  const diverLines: PrepDiverLine[] = [];
  const nitroxBlockers: NitroxBlocker[] = [];
  const diversWithIncompleteFit: DivePrepChecklist["diversWithIncompleteFit"] = [];
  const now = input.now ?? nowDate();
  const diversNeedingStaffFit: DivePrepChecklist["diversNeedingStaffFit"] = [];
  const heldSeats: DivePrepChecklist["heldSeats"] = [];
  let nitroxDivers = 0;
  const addPiece = (item: PrepPiece, diver: PrepDiver) => {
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
  };

  // Gear and tanks are for the people who get in the water. A rider takes
  // nothing from the rack; a snorkeler takes surface kit and no cylinder.
  // Neither is dropped from any head count: this is the packing list, and the
  // manifest and roll call count everyone (ADR 20261007-participant-types).
  // A held seat carries nothing of the matched record, whatever a caller
  // passed: the reader already clears both, and this fails closed behind it.
  const inWater = input.divers
    .filter((diver) => rentsGear(diver.participantType))
    .map((diver) =>
      diver.identityHeld ? { ...diver, fit: null, hasVerifiedNitroxCard: false } : diver,
    );
  for (const diver of inWater) {
    const diving = isDiver(diver.participantType);
    if (diving && nitroxTanksApproved(diver)) nitroxDivers += 1;
    else if (diver.wantsNitrox) {
      nitroxBlockers.push({
        bookingId: diver.bookingId,
        personId: diver.personId,
        fullName: diver.fullName,
        reason: diver.identityHeld ? "identity_held" : "no_verified_card",
      });
    }

    // The seat's row says its sizes wait for the desk, and nobody is sent to
    // fill a fit on a record that may be somebody else's. What it paid for at
    // checkout is its own, so those pieces go on the rack unsized.
    if (diver.identityHeld) {
      const paid = new Set(diver.paidRentalKinds ?? []);
      heldSeats.push({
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
      diverLines.push({
        bookingId: diver.bookingId,
        personId: diver.personId,
        fullName: diver.fullName,
        items,
        state: "identity_held",
        lastDivedBand: isDiver(diver.participantType) ? diver.lastDivedBand : null,
      });
      for (const item of items) addPiece(item, diver);
      continue;
    }

    // Asked before the pieces are laid out, and of every diver — including the
    // ones who *have* a row. A partial fit is named here and still packed
    // below: the sizes they did give are real, and dropping their pieces to
    // punish the gap would send the boat out short.
    // Read for the seat: a diver is chased for the whole fit, a snorkeler for
    // the surface kit only, the same rule the trip pulse and Today count by.
    const fit = rentalFitCompleteness(diver.fit, input.offeredKinds, diver.participantType);
    if (fit.state !== "complete") {
      diversWithIncompleteFit.push({
        fullName: diver.fullName,
        personId: diver.personId,
        state: fit.state,
        missing: fit.state === "incomplete" ? fit.missing : [],
      });
    }
    // Nothing on file is nothing to pack from — the only case that skips the
    // lines below. The roster grouping still gets its row: a name with no
    // answer beside it is the loose end, and leaving it out hides it.
    if (!diver.fit || !fitIsStated(diver.fit)) {
      diverLines.push({
        bookingId: diver.bookingId,
        personId: diver.personId,
        fullName: diver.fullName,
        items: [],
        state: "not_recorded",
        // How long since they last dived is a diver's question; a snorkeler
        // is not asked it (ADR 20261007-participant-types).
        lastDivedBand: isDiver(diver.participantType) ? diver.lastDivedBand : null,
      });
      continue;
    }
    // Flagged for hands-on fitting: name them here *and* keep their pieces on
    // the list below. Their sized items carry no size (rentedItems), so the
    // count stays right without anyone laying out a size the shop is short of.
    if (diver.fit.needsStaffFitAt) {
      diversNeedingStaffFit.push({
        personId: diver.personId,
        fullName: diver.fullName,
        note: diver.fit.needsStaffFitNote?.trim() || null,
        statedSizes: statedSizeItems(diver.fit),
        flaggedDaysAgo: Math.max(
          0,
          Math.floor((now.getTime() - diver.fit.needsStaffFitAt.getTime()) / DAY_MS),
        ),
      });
    }
    // One call, both groupings. `rentedItems` sorts into `KIND_ORDER` before
    // it returns, so a diver's row reads down the rack in the same order the
    // by-item rows do — and neither grouping can hold a piece the other
    // doesn't.
    const items = rentedItems(diver.fit, offered, heldPieces(diver.heldGearKinds)).filter((item) =>
      rentsKind(diver.participantType, item.kind),
    );
    diverLines.push({
      bookingId: diver.bookingId,
      personId: diver.personId,
      fullName: diver.fullName,
      items,
      state: items.length > 0 ? "rents" : "own_kit",
      lastDivedBand: isDiver(diver.participantType) ? diver.lastDivedBand : null,
    });
    for (const item of items) addPiece(item, diver);
  }

  const lines = [...grouped.values()].sort((a, b) => {
    const byKind = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
    if (byKind !== 0) return byKind;
    // A fit-at-check-in line sorts below everything for its kind: it is the
    // last thing the packer deals with, in person, once the rack is loaded.
    if (a.fitAtCheckIn !== b.fitAtCheckIn) return a.fitAtCheckIn ? 1 : -1;
    // An unrecorded size sorts last so it reads as the loose end it is.
    if (a.size === null) {
      if (b.size !== null) return 1;
      // Both blank: an in-water weight check is an instruction, an unrecorded
      // size is a gap, and the instruction is the one the packer acts on.
      if (a.drysuitWeightCheck !== b.drysuitWeightCheck) return a.drysuitWeightCheck ? -1 : 1;
      // Same reason, same order: "fins that clear a drysuit boot" is a job,
      // "nobody wrote a shoe size down" is a gap.
      if (a.drysuitFinFit !== b.drysuitFinFit) return a.drysuitFinFit ? -1 : 1;
      if (a.drysuitGloves !== b.drysuitGloves) return a.drysuitGloves ? -1 : 1;
      return 0;
    }
    if (b.size === null) return -1;
    const bySize = a.size.localeCompare(b.size);
    if (bySize !== 0) return bySize;
    // One stated size, two rows (see `prepLineKey`): the bare-foot pair first,
    // the drysuit pair under it, in that order on every render.
    if (a.drysuitFinFit !== b.drysuitFinFit) return a.drysuitFinFit ? 1 : -1;
    if (a.drysuitGloves !== b.drysuitGloves) return a.drysuitGloves ? 1 : -1;
    return 0;
  });
  for (const line of lines) {
    line.divers.sort(
      (a, b) => a.fullName.localeCompare(b.fullName) || a.bookingId.localeCompare(b.bookingId),
    );
  }

  // Tanks are counted for divers alone.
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
    // Alphabetical, so the roster grouping is a list to walk down rather than
    // whatever order the roster query happened to return.
    diverLines: diverLines.sort((a, b) => a.fullName.localeCompare(b.fullName)),
    nitroxBlockers,
    heldSeats,
    diversWithIncompleteFit,
    diversNeedingStaffFit: diversNeedingStaffFit.sort((a, b) =>
      a.fullName.localeCompare(b.fullName),
    ),
  };
}

/**
 * One-line fit for a manifest, boarding, or roster row.
 *
 * The four states are deliberately distinct. "Own kit" is something a diver
 * told us; "not asked" is something nobody has done yet. Collapsing them reads
 * as reassurance the shop has not earned — the walk-up who was never asked
 * turns up at the dock in booties expecting a BCD.
 *
 * A code + params, never a rendered sentence: this is read from a staff page
 * *and* passed through `src/db/boarding/manifests/` into the offline manifest
 * snapshot, so it must stay renderable against whichever staff bundle the
 * reader resolves it in (src/i18n/rental-labels.ts's `rentalFitLineText`).
 */
export type RentalFitLine =
  | { state: "not_recorded" }
  | { state: "own_kit" }
  | { state: "needs_staff_fit"; note: string | null }
  | {
      state: "rents";
      /**
       * `drysuitFinFit` rides along on the fins of a diver in a drysuit: their
       * stated size is a shoe size and the pair has to clear the boot. The
       * rail is the last place a bare-foot number should read like the pair to
       * hand over (see `rentedItems`). Absent rather than `false` on every
       * other piece, so a reader that has never heard of it is unchanged.
       */
      items: {
        kind: RentalItemKind;
        size: string | null;
        drysuitFinFit?: true;
        /**
         * The weights of a diver in a drysuit: no number, because the stated
         * one is a wetsuit answer (see `rentedItems`). Carried so the rail says
         * why the size is blank — a bare null there reads as "nobody wrote a
         * number down", which is a different job at the ladder. Absent rather
         * than `false`, like `drysuitFinFit`.
         */
        drysuitWeightCheck?: true;
        /** The gloves of a diver in a drysuit: wet or dry is still to settle. Absent rather than `false`. */
        drysuitGloves?: true;
        /**
         * A piece the shop's catalog no longer offers. Kept rather than
         * filtered for the same reason `PrepPiece.notOffered` is kept: the
         * diver asked for it and the shop has to meet that, not lose it. What
         * it adds here is the marker, so a one-line fit cannot read a suit
         * nobody is handing over as an ordinary piece to fetch — the rail and
         * the packing list said different things about the same departure
         * until it existed. Absent rather than `false`, like
         * `drysuitFinFit`.
         */
        notOffered?: true;
      }[];
    };

/**
 * The pieces a diver flagged **Needs staff fit** still rents, each with the
 * size blanked exactly as the packing list blanks it (`rentedItems`), for the
 * Gear tab's pickers. Empty for a fit with no flag.
 *
 * {@link rentalFitLine} says nothing about these pieces on purpose: the flag
 * is the one line the rail reads. But the diver still needs a regulator, a
 * mask, a computer, and the only door that reserves a tagged unit is the
 * Gear tab's picker. Without one the unit goes out on paper and the register
 * says "On the wall" while it is on the boat.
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
 * `offeredKinds` is the shop's catalog, and it is optional for the same reason
 * it is optional on {@link buildDivePrepChecklist}: a caller with none to hand
 * sees every piece the fit asks for. A caller that **has** one should pass it,
 * so a piece the shop stopped renting reads as such on the rail too
 * (`notOffered`).
 *
 * `heldGearKinds` is the register kinds this booking holds a live reservation
 * for: a piece it already holds is not marked ({@link heldPieces}).
 * Absent keeps every mark, so a caller with no booking in scope (the diver
 * record, the seat-a-diver list) is unchanged.
 */
export function rentalFitLine(
  fit: RentalFit | null,
  offeredKinds?: readonly string[],
  /**
   * The seat's type, when the line is for a seat: a snorkeler's line names the
   * surface kit only, a rider's nothing (`rentsKind`, ADR
   * 20261007-participant-types). A dive size on file stays on the diver's
   * record; it is just not what this seat is handed on the dock.
   */
  participantType?: ParticipantType,
  heldGearKinds?: readonly GearItemKind[],
): RentalFitLine {
  // A row that exists only to hold the diver's note reads exactly as no row at
  // all: they have not answered the gear question, so there is nothing to pack
  // from and nothing to claim they brought.
  if (!fit || !fitIsStated(fit)) return { state: "not_recorded" };
  // A fourth state on purpose: "needs staff fit" is neither a size to hand over
  // nor a diver nobody asked. It is an open job at the dock, and reading it as
  // either of the others is how a diver ends up kitted from a size the shop
  // does not have.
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
