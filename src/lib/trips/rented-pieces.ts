import type { GearItemKind } from "@/lib/gear/gear";
import { rentalFitCompleteness, SIZED_RENTAL_KINDS, toRentableKinds } from "@/lib/gear/rentals";
import type { PrepPiece, RentalFit, RentalItemKind, StatedSizeKind } from "./dive-prep";

/**
 * Fixed packing order: core kit, then add-ons. Exhaustive by type: a missing
 * kind would sort first (`indexOf` is -1).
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
  // Last: the only piece whose absence changes nothing in the water.
  "gopro",
] as const satisfies readonly RentalItemKind[];

type KindWithNoPackingPosition = Exclude<RentalItemKind, (typeof KIND_ORDER)[number]>;
/** Add the kind to `KIND_ORDER` above; this line is what fails if you don't. */
const _everyKindHasAPackingPosition: Record<KindWithNoPackingPosition, never> = {};

/** Kit with no size to record, derived from `SIZED_RENTAL_KINDS` so the two lists cannot disagree. */
const SIZED = new Set<string>(SIZED_RENTAL_KINDS);
export const UNSIZED_ITEM_KINDS: readonly RentalItemKind[] = KIND_ORDER.filter(
  (kind) => !SIZED.has(kind),
);

function size(value: string | null): string | null {
  return value?.trim() || null;
}

/**
 * What makes two pieces of one kind the same packing row; also the rendered
 * React key. A deferred size, a drysuit weight check and `notOffered` each get
 * their own sentinel.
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

/** The kinds the shop still rents, or `null` (no catalog), read as renting everything, as {@link rentalFitCompleteness} does. */
type CatalogScope = ReadonlySet<string> | null;

export function catalogScope(offeredKinds: readonly string[] | undefined): CatalogScope {
  return offeredKinds ? new Set<string>(toRentableKinds(offeredKinds)) : null;
}

/** Whether this shop's catalog still offers a piece; boots take the wetsuit's answer. */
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
 * The pieces this booking holds a live unit of (H-20260916-rental-fit-describe-shop):
 * a held piece is never marked not-offered. Exact kinds only; doubt over-marks
 * (mask & fins counts only when both units are held).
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
 * The pieces one diver's fit asks for. Boots ride along with the suit always.
 * A diver flagged for hands-on fitting (H-20260724-initial-gear-policy-sizing)
 * still contributes every piece, with sized pieces reading "fit at check-in".
 * A piece the catalog no longer offers is kept and marked (`notOffered`).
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
   * Weights keep their value under the fitting flag: lead has no stock size,
   * and weighting is the most safety-relevant number in the fit.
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
   * Fins keep the stated size but are flagged whenever the diver dives dry: a
   * drysuit boot is two to three fin sizes bigger than the foot.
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
  // One piece, no separate boot: most rental drysuits have boots vulcanised on.
  // Unlike `rentsWetsuit`; do not "fix" it. A rock-boot suit says so in `drysuitSize`.
  if (fit.rentsDrysuit) items.push(sized("drysuit", fit.drysuitSize));
  // Two kinds with a free-text size each (H-20261007-hood-glove-sizes).
  if (fit.rentsHood) items.push(sized("hood", fit.hoodSize));
  if (fit.rentsGloves) {
    items.push({ ...sized("gloves", fit.gloveSize), drysuitGloves: inDrysuit && !flagged });
  }
  // The two add-ons that carry no size (see `RENTABLE_ITEMS`).
  if (fit.rentsTorch) items.push(unsized("torch"));
  if (fit.rentsSmb) items.push(unsized("smb"));
  // Sorted, not pushed in order, so `rentalFitLine` reads in `KIND_ORDER` too.
  return items.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}

/** The sizes a flagged diver asked for, for the pieces the flag blanks on the packing line. */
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
