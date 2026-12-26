import type { Certification, SpecialtyCertification } from "@/db/schema";
import {
  certificationRank,
  holdsSpecialtyCard,
  validVerifiedCertification,
} from "@/lib/boarding/readiness";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";
import {
  type CalendarDate,
  calendarDaysBetween,
  isValidCalendarDate,
} from "@/lib/time/calendar-date";
import { medicalWarningDays } from "@/lib/waivers/medical-mark";
import type { ShopWaiverStanding } from "@/lib/waivers/waiver-records-standing";
import type { GearItemKind, O2CleanStanding } from "./gear";
import type { NitroxFillMethod } from "./nitrox-fill";
import {
  CORE_RENTAL_KINDS,
  offeredRentableItems,
  type RentableItemKind,
  type RentalPricing,
} from "./rentals";

/**
 * **A counter rental** — units from the register lent to a person who is not
 * on a boat that day, for a window of shop-local dates they chose at the
 * counter (ADR 20260815-minimal-gear-register). The rules
 * here are the ones that need no database: how long a window is, which windows
 * the counter may write, and what the shop's own price list suggests a unit
 * costs for it. Whether a unit is free is never decided here — the
 * `gear_reservations_no_overlap` exclusion constraint decides that.
 */

/**
 * The longest window a counter rental may hold, in days. A month covers a
 * liveaboard week or a long holiday with room to spare; past it, the likeliest
 * story is a mistyped year, and that would hold a unit off every picker until
 * somebody noticed.
 */
export const COUNTER_RENTAL_MAX_DAYS = 31;

/** Days in an inclusive window: a unit out and back the same day is one day. */
export function counterRentalDays(from: CalendarDate, until: CalendarDate): number {
  return calendarDaysBetween(from, until) + 1;
}

export type CounterRentalWindowRefusal = "invalid_window" | "starts_in_past" | "window_too_long";

/**
 * Whether the counter may write this window, as a refusal code or null.
 *
 * **A window may not start before today.** A rental is written when the unit
 * is handed over or booked ahead; one that started yesterday would land on the
 * register already lapsed, and the register would call a unit overdue that the
 * shop never lent on those days.
 */
export function checkCounterRentalWindow(input: {
  from: string;
  until: string;
  todayLocal: CalendarDate;
}): CounterRentalWindowRefusal | null {
  const { from, until, todayLocal } = input;
  if (!isValidCalendarDate(from) || !isValidCalendarDate(until) || until < from) {
    return "invalid_window";
  }
  if (from < todayLocal) return "starts_in_past";
  if (counterRentalDays(from, until) > COUNTER_RENTAL_MAX_DAYS) return "window_too_long";
  return null;
}

/**
 * The price-list entry a register unit is billed under, where there is one.
 *
 * Every rentable kind carries its own configured price. Register kinds without
 * a catalog entry (a tank, a reel, boots) are left for the staffer to price.
 */
const PRICE_LIST_KIND: Record<GearItemKind, RentableItemKind | null> = {
  bcd: "bcd",
  regulator: "regulator",
  wetsuit: "wetsuit",
  boots: null,
  mask: "mask",
  fins: "fins",
  weights: "weights",
  dive_computer: "dive_computer",
  gopro: "gopro",
  tank: null,
  drysuit: "drysuit",
  hood: "hood",
  gloves: "gloves",
  torch: "torch",
  dpv: null,
  smb: "smb",
  reel: null,
  camera: null,
  nitrox_analyzer: null,
  o2_kit: null,
  aed: null,
  first_aid_kit: null,
  flares: null,
  other: null,
};

/** The shop's per-day price for a unit of this kind, or null when it has none. */
export function counterRentalDayRateCents(
  pricing: RentalPricing,
  kind: GearItemKind,
): number | null {
  const listKind = PRICE_LIST_KIND[kind];
  if (!listKind) return null;
  return pricing.perItemCents[listKind] ?? null;
}

/**
 * The line a unit's price box opens with: the day rate times the days in the
 * window. A suggestion, never a charge — the staffer edits it before anything
 * is billed, and an unpriced kind stays null rather than reading as free.
 */
export function counterRentalLineCents(
  pricing: RentalPricing,
  kind: GearItemKind,
  days: number,
): number | null {
  const rate = counterRentalDayRateCents(pricing, kind);
  return rate === null ? null : rate * days;
}

// ---------------------------------------------------------------------------
// Safety at the counter
// ---------------------------------------------------------------------------

/**
 * **Life-support gear**: the kinds a person breathes from, floats on, or
 * decides depth and time by. Lending one to somebody with no card is handing
 * scuba to a non-diver, so these need a verified certification, the same
 * evidence boarding asks for. Everything else (a wetsuit, fins, a torch, a
 * camera, lead) is soft goods, lent to anyone: snorkelers and shore walkers
 * rent them, and none of them gets anybody into water they could not already
 * reach. Weights stay soft goods: lead does not take anyone under on its own.
 */
const COUNTER_LIFE_SUPPORT_KINDS: ReadonlySet<GearItemKind> = new Set<GearItemKind>([
  "regulator",
  "bcd",
  "tank",
  "dive_computer",
  "drysuit",
  "dpv",
  "o2_kit",
  "nitrox_analyzer",
]);

export function isLifeSupportKind(kind: GearItemKind): boolean {
  return COUNTER_LIFE_SUPPORT_KINDS.has(kind);
}

export type CounterRentalCardRefusal = "not_certified" | "no_drysuit_card";

/**
 * Whether this person may take these kinds across the counter, as a refusal
 * code or null — read through the same predicates boarding reads
 * (`validVerifiedCertification`, `holdsSpecialtyCard`), so a card that would
 * not get them on a boat does not get them a regulator either. A pending card
 * and a self-declaration are somebody's word, and clear nothing here.
 *
 * A drysuit also wants the drysuit specialty: air in the suit expands on the
 * way up, and a diver who has never vented one rides it to the surface.
 */
export function counterRentalCardRefusal(
  kinds: readonly GearItemKind[],
  cards: {
    certifications: readonly Certification[];
    specialtyCertifications: readonly SpecialtyCertification[];
  },
): CounterRentalCardRefusal | null {
  if (!kinds.some(isLifeSupportKind)) return null;
  if (!cards.certifications.some(validVerifiedCertification)) return "not_certified";
  if (kinds.includes("drysuit") && !holdsSpecialtyCard(cards.specialtyCertifications, "drysuit")) {
    return "no_drysuit_card";
  }
  return null;
}

/**
 * **The gas in a counter-rented tank**, as
 * oxygen percent. 21 is air; 22 to 40 is EANx, the range a recreational nitrox
 * card covers. The database holds the same bounds
 * (`gear_reservations_fill_o2_percent`).
 */
export const TANK_FILL_O2_PERCENT = { air: 21, max: 40 } as const;

/**
 * A typed fill as oxygen percent: blank is null (not recorded), "air" is 21,
 * and a whole number from 21 to 40 is itself. Anything else, a decimal
 * included, is `"invalid"`: a fill is never rounded into a different mix.
 */
export function parseTankFill(raw: string): number | null | "invalid" {
  const value = raw.trim().toLowerCase();
  if (value === "") return null;
  if (value === "air") return TANK_FILL_O2_PERCENT.air;
  if (!/^\d{2}$/.test(value)) return "invalid";
  const percent = Number(value);
  return percent >= TANK_FILL_O2_PERCENT.air && percent <= TANK_FILL_O2_PERCENT.max
    ? percent
    : "invalid";
}

/** Above air. */
export function isEnrichedFill(o2Percent: number): boolean {
  return o2Percent > TANK_FILL_O2_PERCENT.air;
}

/** The highest mix a membrane or premix fill goes into a tank without an O2-clean warning. */
export const MEMBRANE_PREMIX_O2_CLEAN_UP_TO = 40;

/**
 * Whether an EANx fill into a tank with no current O2-clean record is warned
 * about: above air for a blending shop, above 40% for a membrane or premix one.
 * A warning only: the fill is accepted either way.
 */
export function o2CleanWarnsForFill(method: NitroxFillMethod, o2Percent: number): boolean {
  const upTo =
    method === "membrane_premix" ? MEMBRANE_PREMIX_O2_CLEAN_UP_TO : TANK_FILL_O2_PERCENT.air;
  return o2Percent > upTo;
}

/** What a counter tank line records about an EANx fill with no current O2-clean record. */
export type FillO2CleanGap = Exclude<O2CleanStanding, "current">;

/**
 * **Whether a counter tank line records that its EANx went in without a
 * current O2-clean record**, and which: `lapsed` or `never`.
 * Recorded exactly when the counter's warning would show
 * (`o2CleanWarnsForFill`), so the ticket and the cart never disagree. A
 * record only, for the person at the compressor: the fill is accepted either
 * way.
 */
export function fillO2CleanGap(
  method: NitroxFillMethod,
  o2Percent: number,
  standing: O2CleanStanding,
): FillO2CleanGap | null {
  if (!o2CleanWarnsForFill(method, o2Percent)) return null;
  if (standing === "lapsed") return "lapsed";
  if (standing === "never") return "never";
  return null;
}

export type CounterTankFillRefusal =
  | "fill_invalid"
  | "fill_not_tank"
  | "fill_missing"
  | "no_nitrox_card";

/**
 * Whether these recorded fills may go on this rental, as a refusal or null.
 * Safety-critical and deliberately boring: a fill is on a tank or it is
 * refused; it is in range or it is refused; and anything above air needs
 * `holdsNitroxFillCard`, which the caller reads through `authorizesNitroxFill`
 * (src/db/gear/nitrox.ts), the one predicate every nitrox fill gate shares. A
 * pending, self-declared, deleted or unconfirmed imported card is no card.
 */
export function counterTankFillRefusal(
  fills: readonly { kind: GearItemKind; o2Percent: number }[],
  holdsNitroxFillCard: boolean,
): CounterTankFillRefusal | null {
  for (const fill of fills) {
    if (fill.kind !== "tank") return "fill_not_tank";
    if (
      !Number.isInteger(fill.o2Percent) ||
      fill.o2Percent < TANK_FILL_O2_PERCENT.air ||
      fill.o2Percent > TANK_FILL_O2_PERCENT.max
    ) {
      return "fill_invalid";
    }
  }
  if (fills.some((fill) => isEnrichedFill(fill.o2Percent)) && !holdsNitroxFillCard) {
    return "no_nitrox_card";
  }
  return null;
}

/**
 * What the counter shows about a person's cards before anything is picked:
 * the highest verified level (null when none clears), whether the drysuit
 * specialty clears, and how many cards are on file that do not count yet —
 * pending review or self-declared — so the staffer knows a card exists to
 * look at rather than reading "none" as "never dived".
 */
export function counterRentalCardSummary(cards: {
  certifications: readonly Certification[];
  specialtyCertifications: readonly SpecialtyCertification[];
}): { verifiedLevel: CertificationLevel | null; drysuit: boolean; unverified: number } {
  const verified = cards.certifications.filter(validVerifiedCertification);
  const verifiedLevel = verified.reduce<CertificationLevel | null>(
    (best, card) =>
      best === null || certificationRank(card.level) > certificationRank(best) ? card.level : best,
    null,
  );
  return {
    verifiedLevel,
    drysuit: holdsSpecialtyCard(cards.specialtyCertifications, "drysuit"),
    unverified: cards.certifications.length - verified.length,
  };
}

/**
 * The register kinds that make up the shop's core rental set, as the price
 * list names it (`CORE_RENTAL_KINDS`, restricted to what the shop offers):
 * each core price-list entry and the register kind that carries it. Masks
 * and fins are independent set pieces.
 */
export function counterRentalCoreKinds(rentalItems: readonly string[]): GearItemKind[] {
  const offered = new Set(offeredRentableItems(rentalItems).map((item) => item.kind));
  const byListKind: Partial<Record<RentableItemKind, GearItemKind>> = {
    bcd: "bcd",
    regulator: "regulator",
    wetsuit: "wetsuit",
    mask: "mask",
    fins: "fins",
    weights: "weights",
    dive_computer: "dive_computer",
  };
  return CORE_RENTAL_KINDS.filter((kind) => offered.has(kind)).flatMap((kind) => {
    const gearKind = byListKind[kind];
    return gearKind ? [gearKind] : [];
  });
}

/** Exactly one unit of every core kind among the picks (and at least one core kind). */
export function isOneCoreSet(
  coreKinds: readonly GearItemKind[],
  pickedKinds: readonly GearItemKind[],
): boolean {
  return (
    coreKinds.length > 0 &&
    coreKinds.every((core) => pickedKinds.filter((kind) => kind === core).length === 1)
  );
}

/**
 * **What a counter rental says about the person's waiver**
 * (H-20261008-counter-rental-waiver-informs): it informs and never blocks.
 *
 * The shop-wide release is the person's (`shopWaiverStanding`, src/lib/waivers/waivers.ts),
 * so a person who signed on any booking, or on a link sent from their record,
 * is covered here too. Anything short of a current signature is said on the
 * ticket and the Rentals list in the release's own word (`shopWaiverStatusText`),
 * so "Not signed" never reads two ways on two screens.
 *
 * - `null` — a current signature; the ticket says nothing.
 * - `offerLink: true` — never signed, lapsed, or a minor's solo signature: the
 *   fix is the person's waiver link, offered beside the word.
 * - `offerLink: false` — a medical hold or a refusal: another link fixes
 *   nothing, the review does (the diver record's own rule).
 *
 * Nothing here gates `createCounterRental`; the life-support gate stays the
 * card (`counterRentalCardRefusal`).
 */
export function counterRentalWaiverFlag(
  state: ShopWaiverStanding["state"],
): { offerLink: boolean } | null {
  switch (state) {
    case "signed":
      return null;
    case "none":
    case "lapsed":
    case "guardian_missing":
      return { offerLink: true };
    case "medical_review":
    case "medical_not_cleared":
      return { offerLink: false };
  }
}

/**
 * What the Rentals list carries of a counter holder's standing: its
 * state, and for a current release standing over a physician's earlier "not
 * cleared" or an open referral (H-20261007-after-physician-says-no as amended), the day of each, so the list
 * says the warning the ticket says (`CounterRentalWaiverLine`). Days only: the
 * record behind them stays a tap away on the ticket and the diver record.
 * Informing only, never a gate (H-20261008-counter-rental-waiver-informs).
 */
export type CounterRentalWaiverStanding = {
  state: ShopWaiverStanding["state"];
  refusedOn?: CalendarDate;
  referredOn?: CalendarDate;
};

export function counterRentalWaiverStanding(
  status: ShopWaiverStanding,
  timeZone: string,
): CounterRentalWaiverStanding {
  if (status.state !== "signed") return { state: status.state };
  const { refusedOn, referredOn } = medicalWarningDays(status.medical, timeZone);
  return {
    state: status.state,
    ...(refusedOn ? { refusedOn } : {}),
    ...(referredOn ? { referredOn } : {}),
  };
}
