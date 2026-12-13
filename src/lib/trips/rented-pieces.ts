import type { GearItemKind } from "@/lib/gear/gear";
import { rentalFitCompleteness, SIZED_RENTAL_KINDS, toRentableKinds } from "@/lib/gear/rentals";
import type { PrepPiece, RentalFit, RentalItemKind, StatedSizeKind } from "./dive-prep";

/**
 * Fixed order so the list reads the same way every morning: the core kit a
 * packer walks the rack for, then the add-ons a particular dive calls for.
 *
 * **Exhaustive, and the compiler says so** (the same shape as the fleet order).
 * `KIND_ORDER.indexOf` answers `-1` for a kind that is
 * not here, and `-1` sorts *first* — so the three add-ons added in September
 * led the packing table above the BCDs, and nobody saw it because no seeded
 * diver rented one. A kind with no position here is now a typecheck failure
 * rather than a silent promotion to the top of the rack.
 */
export const KIND_ORDER = [
  "bcd",
  "regulator",
  "wetsuit",
  "boots",
  "drysuit",
  "mask",
  "fins",
  "weights",
  "dive_computer",
  "hood",
  "gloves",
  "torch",
  "smb",
  // **Last, below the dive-specific add-ons** (`dive-domain-expert`). The
  // principle above is "the add-ons a particular dive calls for", and a GoPro
  // is called for by no dive: a light on a night departure and an SMB on a
  // drift departure *are* the dive, and the camera is the only piece here
  // whose absence changes nothing in the water. The bottom of a packing list
  // is what gets skipped at 6:40 with the truck loading, so it is the right
  // place for the one line that can be.
  "gopro",
] as const satisfies readonly RentalItemKind[];

type KindWithNoPackingPosition = Exclude<RentalItemKind, (typeof KIND_ORDER)[number]>;
/** Add the kind to `KIND_ORDER` above; this line is what fails if you don't. */
const _everyKindHasAPackingPosition: Record<KindWithNoPackingPosition, never> = {};

/**
 * Kit that has no size to record, so a blank is expected rather than a gap.
 *
 * **Derived, not listed**. This was a hand-kept list of three,
 * and it had drifted: a torch and an SMB have no `rental_fit_profiles` size
 * column either — `src/lib/gear/rentals.ts` says so at `RENTABLE_ITEMS` and
 * enforces it in `SIZED_RENTAL_KINDS` — so a diver renting one read "Not
 * recorded" on the packing line, naming a gap that cannot be filled by
 * anybody. The complement of the sized kinds is the answer, and taking it from
 * the same constant is what stops the two lists disagreeing again: when a hood
 * and gloves gained a size each (H-20261007-hood-glove-sizes), they left this list by themselves.
 */
const SIZED = new Set<string>(SIZED_RENTAL_KINDS);
export const UNSIZED_ITEM_KINDS: readonly RentalItemKind[] = KIND_ORDER.filter(
  (kind) => !SIZED.has(kind),
);

function size(value: string | null): string | null {
  return value?.trim() || null;
}

/**
 * What makes two pieces of one kind the same packing row. A deferred size and
 * a drysuit's in-water weight check both carry a null size and mean different
 * things, so each gets its own sentinel rather than collapsing into the row
 * for "nobody wrote a size down". Exported because the page keys its rendered
 * rows by it: two rows the grouping kept apart must not share a React key.
 *
 * `notOffered` separates two rows too: one diver can already hold a unit of a
 * kind the shop has since dropped while the next diver in the same size holds
 * none, and the packer has a different job for each.
 */
export function prepLineKey(piece: Omit<PrepPiece, "kind">): string {
  if (piece.notOffered) return `\u0000not-offered:${prepLineKey({ ...piece, notOffered: false })}`;
  if (piece.fitAtCheckIn) return "\u0000fit";
  if (piece.drysuitWeightCheck) return "\u0000drysuit-weight";
  const stated = piece.size?.toLowerCase() ?? "";
  // A stated shoe size means one pair over a bare foot and another over a
  // drysuit boot, so the same string is two rows rather than one of two.
  if (piece.drysuitFinFit) return `\u0000drysuit-fin:${stated}`;
  // The same reason, one item over: a pair of L gloves over a wet hand and an
  // L pair for a drysuit diver are two questions at the rack.
  if (piece.drysuitGloves) return `\u0000drysuit-gloves:${stated}`;
  return stated;
}

/**
 * **Which pieces the shop still rents**, or `null` for "no catalog was handed
 * over", which reads as renting everything.
 *
 * Absent is the over-including direction on purpose, and it is the same answer
 * {@link rentalFitCompleteness} gives its own absent `offeredKinds`: a caller
 * with no catalog to hand should see every piece the fit asks for rather than a
 * list quietly short of one.
 */
type CatalogScope = ReadonlySet<string> | null;

export function catalogScope(offeredKinds: readonly string[] | undefined): CatalogScope {
  return offeredKinds ? new Set<string>(toRentableKinds(offeredKinds)) : null;
}

/**
 * Whether this shop's catalog still offers a packing piece.
 *
 * **Boots take the wetsuit's answer.** They are not a catalog entry of their
 * own — nothing ticks them, they ride along with the suit (`RENTABLE_ITEMS` in
 * `src/lib/gear/rentals.ts`) — so asking the catalog about `boots` directly would
 * read every shop on earth as having dropped them.
 */
function offersKind(
  offered: CatalogScope,
  kind: RentalItemKind,
  held: HeldPieces = NOTHING_HELD,
): boolean {
  if (offered === null) return true;
  if (held.has(kind)) return true;
  return offered.has(kind === "boots" ? "wetsuit" : kind);
}

/**
 * **The pieces this booking already holds a unit of**, read off the gear
 * register's live reservations (ruled under H-20260916-rental-fit-describe-shop: the rule lives
 * here, once, so the prep list and the manifest cannot drift apart).
 *
 * A held piece is never marked as one the shop no longer rents: the unit is
 * reserved to this diver, so the shop is handing it over whatever its catalog
 * now says. Only a live reservation counts. A paid rental line on the order
 * with no unit behind it keeps the mark; whether money taken means the gear
 * is still owed is a refund conversation, and the mark is what starts it.
 *
 * Exact kinds only, and over-marking is the direction every doubt falls:
 * mask & fins is one fit piece and two tagged units, so it counts as held only
 * when both are; a held wetsuit does not vouch for boots nobody reserved.
 */
type HeldPieces = ReadonlySet<RentalItemKind>;

const NOTHING_HELD: HeldPieces = new Set();

export function heldPieces(heldGearKinds: readonly GearItemKind[] | undefined): HeldPieces {
  if (!heldGearKinds || heldGearKinds.length === 0) return NOTHING_HELD;
  const units = new Set<string>(heldGearKinds);
  return new Set(KIND_ORDER.filter((kind) => units.has(kind)));
}

/**
 * A held seat's paid pieces: no size, fitted at check-in, in the rack's order,
 * with boots riding along a suit as they do for every fit (`rentedItems`).
 */
export function paidPiecesAtCheckIn(
  kinds: readonly RentalItemKind[],
  offered: CatalogScope,
  held: HeldPieces = NOTHING_HELD,
): PrepPiece[] {
  const paid = new Set<RentalItemKind>(kinds);
  if (paid.has("wetsuit")) paid.add("boots");
  return KIND_ORDER.filter((kind) => paid.has(kind)).map((kind) => ({
    kind,
    size: null,
    fitAtCheckIn: true,
    drysuitWeightCheck: false,
    drysuitFinFit: false,
    drysuitGloves: false,
    notOffered: !offersKind(offered, kind, held),
  }));
}

/**
 * The pieces one diver's fit asks for. Boots ride along with the suit — always,
 * even with no size recorded: fins don't fit over bare feet, so a missing boot
 * size is a loose end to chase, never a reason to leave boots off the list.
 *
 * A diver flagged for hands-on fitting (H-20260724-initial-gear-policy-sizing) still contributes every piece.
 * Dropping them under-packs the boat — the count is the number the packer
 * actually works from, and a regulator or computer has no size to be wrong
 * about in the first place. What changes is that their *sized* pieces carry no
 * size: the line keeps its count and reads "fit at check-in" rather than naming
 * a size the shop already knows it is short of.
 *
 * `offered` is the shop's own catalog. A piece the catalog no longer offers is
 * **kept and marked** rather than filtered out (`PrepPiece.notOffered`). No
 * other line reads the catalog: the two drysuit consequences follow
 * `inDrysuit` below, a fact about the diver that no catalog edit changes.
 */
export function rentedItems(
  fit: RentalFit,
  offered: CatalogScope = null,
  held: HeldPieces = NOTHING_HELD,
): PrepPiece[] {
  const flagged = Boolean(fit.needsStaffFitAt);
  const offers = (kind: RentalItemKind) => offersKind(offered, kind, held);
  /**
   * **The diver is in a drysuit**, whoever owns it (H-20260916-rental-fit-describe-shop).
   *
   * Why, at length: `docs/engineering/code-notes/lib-trips-dive-prep.md`, "inDrysuit".
   */
  const inDrysuit = fit.divesDry || fit.rentsDrysuit;
  /** A piece whose size is the thing in question — blanked when flagged. */
  const sized = (kind: RentalItemKind, value: string | null): PrepPiece =>
    flagged
      ? {
          kind,
          size: null,
          fitAtCheckIn: true,
          drysuitWeightCheck: false,
          drysuitFinFit: false,
          drysuitGloves: false,
          notOffered: !offers(kind),
        }
      : {
          kind,
          size: size(value),
          fitAtCheckIn: false,
          drysuitWeightCheck: false,
          drysuitFinFit: false,
          drysuitGloves: false,
          notOffered: !offers(kind),
        };
  /** A piece with no size at all; a flag never changes what to pack. */
  const unsized = (kind: RentalItemKind): PrepPiece => ({
    kind,
    size: null,
    fitAtCheckIn: false,
    drysuitWeightCheck: false,
    drysuitFinFit: false,
    drysuitGloves: false,
    notOffered: !offers(kind),
  });
  /**
   * Weights: a piece that records a value but has no stock *size* to be short
   * of, so the H-20260724-initial-gear-policy-sizing flag leaves it alone. Lead is bulk stock in 2 lb
   * increments — a shop is never "out of 12 lb" — and usual weighting is the
   * most safety-relevant number in the fit. Under-weighting is a diver who
   * can't hold a safety stop; over-weighting is an over-inflated BCD and a bad
   * ascent. Blanking it because there's no L BCD trades a real number for
   * nothing, and "bring a range in their band" is meaningless applied to lead.
   *
   * Why, at length: `docs/engineering/code-notes/lib-trips-dive-prep.md`, "weights".
   */
  const weights = (value: string | null): PrepPiece => {
    if (inDrysuit) {
      return {
        kind: "weights",
        size: null,
        fitAtCheckIn: false,
        drysuitWeightCheck: true,
        drysuitFinFit: false,
        drysuitGloves: false,
        notOffered: !offers("weights"),
      };
    }
    return {
      kind: "weights",
      size: size(value),
      fitAtCheckIn: false,
      drysuitWeightCheck: false,
      drysuitFinFit: false,
      drysuitGloves: false,
      notOffered: !offers("weights"),
    };
  };

  /**
   * Fins retain their own stated size, independently of boots.
   * A drysuit's vulcanised boot is two to three fin sizes bigger than the bare
   * foot inside it. Packed to the stated number, the fin does not go on: the
   * diver sits on the bench, the boat waits, and the fix is somebody's spare
   * pair. The size stays on the line, because it is the number the packer
   * sizes *up* from, and the line carries the flag that says so rather than
   * reading like any other size to pull. A diver already flagged for hands-on
   * fitting keeps "fit at check-in", which is this same job done in person.
   *
   * **Whenever the diver dives dry**, owned suit or rented (H-20260916-rental-fit-describe-shop names this
   * signal): every drysuit has a boot, and the stated shoe size is the foot,
   * not the boot.
   */
  const fins = (): PrepPiece => ({
    ...sized("fins", fit.finSize),
    drysuitFinFit: inDrysuit && !flagged,
  });

  const items: PrepPiece[] = [];
  if (fit.rentsBcd) items.push(sized("bcd", fit.bcdSize));
  if (fit.rentsRegulator) items.push(unsized("regulator"));
  if (fit.rentsWetsuit) {
    items.push(sized("wetsuit", fit.wetsuitSize));
    items.push(sized("boots", fit.bootSize));
  }
  if (fit.rentsMask) items.push(unsized("mask"));
  if (fit.rentsFins) items.push(fins());
  if (fit.rentsWeights) items.push(weights(fit.weightPreference));
  if (fit.rentsDiveComputer) items.push(unsized("dive_computer"));
  if (fit.rentsGopro) items.push(unsized("gopro"));
  // **One piece, and no boot beside it**. Most rental drysuits
  // have their boots vulcanised on: they come off the wall with the suit, the
  // shop cannot be out of them separately, and there is nothing extra to pack.
  // Deliberately a different shape from `rentsWetsuit` above, which pushes two
  // separate pieces with their own sizes — do not "fix" this to match it.
  //
  // **Most, not all.** A neoprene-sock suit worn with separate rock boots is
  // real, and it is stocked by exactly the cold-water and tech-leaning fleets
  // most likely to rent drysuits at all. Nothing on the fit can tell the two
  // shapes apart — it records a size, not a suit — so the shop says so in the
  // size: `drysuitSize` is free text staff-side ("ML, rock boot 9") and reaches
  // the packing list verbatim. Pushing a second piece here on a guess packs
  // boots the shop does not own.
  //
  // The fins that go over that boot are a size the shop cannot read off the
  // shoe size either, which is what `fins` above marks rather than what
  // this line handles.
  if (fit.rentsDrysuit) items.push(sized("drysuit", fit.drysuitSize));
  // Two kinds with a free-text size each (H-20261007-hood-glove-sizes).
  if (fit.rentsHood) items.push(sized("hood", fit.hoodSize));
  if (fit.rentsGloves) {
    items.push({ ...sized("gloves", fit.gloveSize), drysuitGloves: inDrysuit && !flagged });
  }
  // The two add-ons that carry no size (see `RENTABLE_ITEMS`).
  if (fit.rentsTorch) items.push(unsized("torch"));
  if (fit.rentsSmb) items.push(unsized("smb"));
  // **Sorted, not pushed in order**. The
  // pushes above are grouped by the flag that produces them — the wetsuit's
  // two pieces, the drysuit's one — and that grouping is not `KIND_ORDER`:
  // the drysuit went out *last*, after the GoPro, while the by-item table
  // sorts it fifth. So the two groupings disagreed about the same departure,
  // and `rentalFitLine` carried the wrong one to the roll call, the offline
  // manifest and the diver record: a drysuit diver's rail line read "Mask &
  // fins over the drysuit boot · Weights: weight check in the water · Drysuit
  // ML", putting both derived instructions ahead of the fact they derive from.
  // Sorting here makes the invariant hold by construction rather than by a
  // discipline the next added kind has to remember.
  return items.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}

/**
 * The sizes a flagged diver asked for, as one piece per stated size. Only the
 * pieces whose size the flag blanks on the packing line — the fitter already
 * sees everything else there. Empty when nothing sized was recorded, which is
 * its own useful signal: there is no starting point to work from.
 */
export function statedSizeItems(fit: RentalFit): { kind: StatedSizeKind; size: string }[] {
  const items: { kind: StatedSizeKind; size: string }[] = [];
  const bcdSize = size(fit.bcdSize);
  if (fit.rentsBcd && bcdSize) items.push({ kind: "bcd", size: bcdSize });
  if (fit.rentsWetsuit) {
    const wetsuitSize = size(fit.wetsuitSize);
    if (wetsuitSize) items.push({ kind: "wetsuit", size: wetsuitSize });
    const bootSize = size(fit.bootSize);
    if (bootSize) items.push({ kind: "boots", size: bootSize });
  }
  // The flag blanks a drysuit's size on the packing line like any other sized
  // piece, so the fitter needs the size the diver actually asked for.
  const drysuitSize = size(fit.drysuitSize);
  if (fit.rentsDrysuit && drysuitSize) items.push({ kind: "drysuit", size: drysuitSize });
  const hoodSize = size(fit.hoodSize);
  if (fit.rentsHood && hoodSize) items.push({ kind: "hood", size: hoodSize });
  const gloveSize = size(fit.gloveSize);
  if (fit.rentsGloves && gloveSize) items.push({ kind: "gloves", size: gloveSize });
  const finSize = size(fit.finSize);
  if (fit.rentsFins && finSize) items.push({ kind: "fins", size: finSize });
  return items;
}
