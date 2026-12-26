import { CORE_RENTAL_KINDS, type RentableItemKind, SCUBA_UNIT_KINDS } from "@/lib/gear/rentals";
import { recordFrom } from "@/lib/platform/typed-record";
import type { DiveSiteDifficulty } from "@/lib/sites/dive-site-difficulty";
import type { CoursePersonalGear } from "@/lib/training/course-personal-gear";

/** The beats of a dock day (`trip.timeline.*`); repeating beats carry a number, a `boatRide`'s being the dive it delivers to. */
export type DockDayStep =
  | "arrive"
  | "gearSetup"
  | "briefing"
  | "departure"
  | "boatRide"
  | "dive"
  | "surfaceInterval"
  | "return";

/**
 * The shop's own day, in minutes, set in Settings. Before departure a beat is minutes ahead of the
 * lines coming off (`0` drops it); after departure a beat is a duration laid end to end. Steps and
 * numbers only (ADR 20260729-diver-copy-localization).
 */
export type DockDayRhythm = {
  /** Minutes before departure divers are asked to be at the dock. */
  dockCallMinutes: number;
  /** Minutes before departure gear set-up starts; 0 — the shop kits up on board. */
  gearSetupMinutes: number;
  /** Minutes before departure the briefing starts; 0 — the shop doesn't brief at the dock. */
  briefingMinutes: number;
  /** A run out to a site (0: a shore entry); the fallback for any leg without its own (`LegTravelTimes`). */
  boatRideMinutes: number;
  /** How long one dive spends in the water. */
  bottomTimeMinutes: number;
  /** How long between two dives; 0 — back-to-back. Never used on a one-dive day. */
  surfaceIntervalMinutes: number;
};

/** A shop's day before anybody changed it; also the columns' defaults. */
export const DEFAULT_DOCK_DAY_RHYTHM: DockDayRhythm = {
  dockCallMinutes: 30,
  gearSetupMinutes: 0,
  briefingMinutes: 15,
  boatRideMinutes: 20,
  bottomTimeMinutes: 45,
  surfaceIntervalMinutes: 60,
};

/**
 * Each field's bounds, read by the form, the server action and the table's CHECKs alike.
 * `bottomTimeMinutes` floors above zero; the rest floor at zero, which takes the beat out.
 */
export const DOCK_DAY_LIMITS = {
  dockCallMinutes: { min: 5, max: 180 },
  gearSetupMinutes: { min: 0, max: 180 },
  briefingMinutes: { min: 0, max: 180 },
  boatRideMinutes: { min: 0, max: 480 },
  bottomTimeMinutes: { min: 5, max: 180 },
  surfaceIntervalMinutes: { min: 0, max: 480 },
} as const satisfies Record<keyof DockDayRhythm, { min: number; max: number }>;

/** The rhythm's fields in the order a shop reads and edits them. */
export const DOCK_DAY_FIELDS = [
  "dockCallMinutes",
  "gearSetupMinutes",
  "briefingMinutes",
  "boatRideMinutes",
  "bottomTimeMinutes",
  "surfaceIntervalMinutes",
] as const satisfies ReadonlyArray<keyof DockDayRhythm>;

/** A submitted rhythm, or `null` if any field is out of bounds: refused whole, never clamped. */
export function parseDockDayRhythm(values: Partial<Record<keyof DockDayRhythm, unknown>>) {
  const parsed: DockDayRhythm = recordFrom(DOCK_DAY_FIELDS, (field) => Number(values[field]));
  const inBounds = DOCK_DAY_FIELDS.every((field) => {
    const { min, max } = DOCK_DAY_LIMITS[field];
    return Number.isInteger(parsed[field]) && parsed[field] >= min && parsed[field] <= max;
  });
  return inBounds ? parsed : null;
}

/** One beat on the clock; a boat departure carries the ride out as `rideMinutes`. */
export type DockDayBeat = { step: DockDayStep; number?: number; at: Date; rideMinutes?: number };

/** One beat and where it falls relative to departure; negative is before it. */
export type DockDayOffset = { step: DockDayStep; number?: number; minutesFromDeparture: number };

/**
 * The day as offsets from departure, shared by `dockDayTimeline` and Settings. No `return`: the trip's
 * published return is a promise. Pre-departure beats clamp to the arrival call.
 */
/** Each dive's planned bottom time, dive 1 first: a site's own figure, null meaning the shop's. Per dive since sites differ. */
export type SiteBottomTimes = readonly (number | null | undefined)[];

/** Planned bottom time for one dive, never an observed one (glossary, **Dive record**). */
export function plannedBottomTimeMinutes(shopMinutes: number, siteMinutes?: number | null): number {
  return typeof siteMinutes === "number" && siteMinutes > 0 ? siteMinutes : shopMinutes;
}

/** Dive `number`'s own minutes, or the shop's when this site names none. */
function bottomTimeForDive(
  rhythm: DockDayRhythm,
  siteBottomTimes: SiteBottomTimes | undefined,
  number: number,
): number {
  return plannedBottomTimeMinutes(rhythm.bottomTimeMinutes, siteBottomTimes?.[number - 1]);
}

/**
 * Each leg's ride time, dive 1 first (`trip_dives.travel_minutes`); null means the shop's figure. Legs
 * are order-dependent (ADR 20260815-per-leg-travel-minutes). `0` is a real answer here.
 */
export type LegTravelTimes = readonly (number | null | undefined)[];

/** Leg `number`'s own minutes, or the shop's ride out when the trip names none. */
function travelForLeg(
  rhythm: DockDayRhythm,
  legTravelTimes: LegTravelTimes | undefined,
  number: number,
): number {
  const stated = legTravelTimes?.[number - 1];
  return typeof stated === "number" && Number.isInteger(stated) && stated >= 0
    ? stated
    : rhythm.boatRideMinutes;
}

/** The ride out exists only on a boat: shore and pool days have no ride beats. The shop figure is left alone. */
export const DIVE_MODES = ["boat", "shore", "pool"] as const;
export type DiveMode = (typeof DIVE_MODES)[number];

/**
 * The window between two dives: the longer of ride and interval, not their sum, and the dominant fact
 * names it. Off a boat it is the interval. Shared with `dayProfileRows` (src/features/trips/day-profile.ts).
 */
export function betweenDivesMinutes(
  rhythm: DockDayRhythm,
  legTravelTimes: LegTravelTimes | undefined,
  nextDiveNumber: number,
  diveMode: DiveMode = "boat",
): { minutes: number; dominatedByTravel: boolean } {
  const travel = diveMode === "boat" ? travelForLeg(rhythm, legTravelTimes, nextDiveNumber) : 0;
  return {
    minutes: Math.max(rhythm.surfaceIntervalMinutes, travel),
    dominatedByTravel: travel > rhythm.surfaceIntervalMinutes,
  };
}

export function dockDayOffsets(
  rhythm: DockDayRhythm,
  plannedDives = 2,
  siteBottomTimes?: SiteBottomTimes,
  legTravelTimes?: LegTravelTimes,
  diveMode: DiveMode = "boat",
): DockDayOffset[] {
  const afloat = diveMode === "boat";
  const beforeDeparture: DockDayOffset[] = [
    { step: "arrive", minutesFromDeparture: -rhythm.dockCallMinutes },
  ];
  for (const [step, minutes] of [
    ["gearSetup", rhythm.gearSetupMinutes],
    ["briefing", rhythm.briefingMinutes],
  ] as const) {
    if (minutes > 0) {
      beforeDeparture.push({
        step,
        minutesFromDeparture: -Math.min(minutes, rhythm.dockCallMinutes),
      });
    }
  }
  // Stable, so a beat clamped onto the arrival call still reads after "Arrive".
  beforeDeparture.sort((a, b) => a.minutesFromDeparture - b.minutesFromDeparture);

  const afterDeparture: DockDayOffset[] = [];
  let cursor = 0;
  const dives = Math.max(1, Math.trunc(plannedDives));
  for (let number = 1; number <= dives; number++) {
    const travel = afloat ? travelForLeg(rhythm, legTravelTimes, number) : 0;
    if (number === 1) {
      // The ride out. Its own leg, so a departure that opens with the house
      // reef ten minutes off the dock stops borrowing the shop's ninety.
      if (travel > 0) {
        afterDeparture.push({ step: "boatRide", number, minutesFromDeparture: cursor });
        cursor += travel;
      }
    } else {
      // The run and the rest are one window, and whichever fact dominates names
      // the beat — `betweenDivesMinutes` above owns both halves of that.
      const gap = betweenDivesMinutes(rhythm, legTravelTimes, number, diveMode);
      if (gap.minutes > 0) {
        afterDeparture.push(
          gap.dominatedByTravel
            ? { step: "boatRide", number, minutesFromDeparture: cursor }
            : { step: "surfaceInterval", number: number - 1, minutesFromDeparture: cursor },
        );
        cursor += gap.minutes;
      }
    }
    afterDeparture.push({ step: "dive", number, minutesFromDeparture: cursor });
    cursor += bottomTimeForDive(rhythm, siteBottomTimes, number);
  }

  return [...beforeDeparture, { step: "departure", minutesFromDeparture: 0 }, ...afterDeparture];
}

/** The beats that happen once the lines are off — the half a return time bounds. */
const ON_THE_WATER = new Set<DockDayStep>(["boatRide", "dive", "surfaceInterval"]);

/**
 * One departure's day on the clock. The published return wins: the water chain is truncated at the
 * first beat that does not fit, never filtered. Without `endsAt` only the dock beats render.
 */
export function dockDayTimeline({
  startsAt,
  rhythm,
  endsAt,
  plannedDives = 2,
  siteBottomTimes,
  legTravelTimes,
  diveMode = "boat",
}: {
  startsAt: Date;
  rhythm: DockDayRhythm;
  endsAt?: Date;
  plannedDives?: number;
  siteBottomTimes?: SiteBottomTimes;
  legTravelTimes?: LegTravelTimes;
  diveMode?: DiveMode;
}): DockDayBeat[] {
  const beats: DockDayBeat[] = [];
  const offsets = dockDayOffsets(rhythm, plannedDives, siteBottomTimes, legTravelTimes, diveMode);
  for (const [index, offset] of offsets.entries()) {
    // The ride out is the departure's length, not its own row; the run between sites keeps its row.
    if (offset.step === "boatRide" && offset.number === 1 && beats.at(-1)?.step === "departure") {
      const next = offsets[index + 1];
      const departure = beats.at(-1);
      if (next && departure)
        departure.rideMinutes = next.minutesFromDeparture - offset.minutesFromDeparture;
      continue;
    }
    // By step, never offset: a shore Dive 1 sits at offset zero and is still bounded by the return.
    const onTheWater = ON_THE_WATER.has(offset.step);
    if (onTheWater && !endsAt) continue;
    const at = new Date(startsAt.getTime() + offset.minutesFromDeparture * 60_000);
    if (onTheWater && endsAt && at >= endsAt) break;
    beats.push({ step: offset.step, number: offset.number, at });
  }
  // Walk back past a trailing ride or surface interval that has no dive after it.
  while (
    beats.length > 0 &&
    (beats.at(-1)?.step === "surfaceInterval" || beats.at(-1)?.step === "boatRide")
  ) {
    beats.pop();
  }
  // A ride out with no dive after it is the same dangling beat, folded in.
  const last = beats.at(-1);
  if (last?.step === "departure") delete last.rideMinutes;
  if (endsAt) beats.push({ step: "return", at: endsAt });
  return beats;
}

/** Deep enough that a site reads demanding on depth alone: the Advanced Open Water ceiling. */
const DEMANDING_DEPTH_METERS = 30;

export type SitePlanningFacts = {
  /** A `dive_site_difficulty` code, or null when the shop has not said. */
  difficultyLevel: DiveSiteDifficulty | null;
  /** The shop's free-text depth note; the numbers below speak first. */
  depthRange: string | null;
  /** The site's deepest point in metres; 30 m is where an Open Water ceiling ends. */
  maxDepthMeters?: number | null;
  currentNote: string | null;
  /** The shop's own answer, or null to read it off the facts below. */
  fitTone?: SiteFitTone | null;
};

/** Which of the three fit readings a site's published facts support. */
export const SITE_FIT_TONES = ["welcoming", "demanding", "unknown"] as const;
export type SiteFitTone = (typeof SITE_FIT_TONES)[number];

/** How demanding a site reads, as a tone. A shop's chosen tone wins; the keyword sniff is a default guess. */
export function siteFit(facts: SitePlanningFacts): { tone: SiteFitTone } {
  if (facts.fitTone) return { tone: facts.fitTone };
  // A chosen difficulty is evidence, read before the keyword sniff.
  if (facts.difficultyLevel === "advanced") return { tone: "demanding" };
  if (facts.difficultyLevel === "beginner") return { tone: "welcoming" };
  if (facts.maxDepthMeters != null && facts.maxDepthMeters >= DEMANDING_DEPTH_METERS) {
    return { tone: "demanding" };
  }
  const evidence = [facts.depthRange, facts.currentNote]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  const text = evidence.join(" ").toLowerCase();
  if (/advanced|expert|strong|swift|surge|deep|30\s*m|100\s*ft/.test(text)) {
    return { tone: "demanding" };
  }
  if (/beginner|easy|gentle|sheltered|calm|shallow/.test(text)) return { tone: "welcoming" };
  return { tone: "unknown" };
}

/** What the shop hands every diver regardless of their rental fit — a fixed pair of codes. */
export type ProvidedItemCode =
  | "scubaUnit"
  | "tanksAndWeights"
  | "tanks"
  | "crewBriefing"
  | "instructorBriefing";

/** Which `rental_fit_profiles` boolean field toggles which rentable kind, in display order. */
const RENTAL_FIELD_KINDS: ReadonlyArray<readonly [string, RentableItemKind]> = [
  ["rentsBcd", "bcd"],
  ["rentsRegulator", "regulator"],
  ["rentsWetsuit", "wetsuit"],
  ["rentsMask", "mask"],
  ["rentsFins", "fins"],
  ["rentsWeights", "weights"],
  ["rentsDiveComputer", "dive_computer"],
  ["rentsGopro", "gopro"],
  ["rentsDrysuit", "drysuit"],
  ["rentsHood", "hood"],
  ["rentsGloves", "gloves"],
  ["rentsTorch", "torch"],
  ["rentsSmb", "smb"],
];

/**
 * What most divers wear at a water temperature, as a code. Advisory rule of thumb, not an agency
 * standard; millimetres in every market, thresholds in stored Celsius.
 */
export type ExposureSuit = "swimwear" | "shorty" | "wetsuit5mm" | "wetsuit7mm" | "drysuit";

/** Lower bound (inclusive, °C) of each band, warmest first; below the last is `drysuit`. */
const EXPOSURE_SUIT_BANDS: ReadonlyArray<readonly [number, ExposureSuit]> = [
  [29, "swimwear"],
  [25, "shorty"],
  [21, "wetsuit5mm"],
  [17, "wetsuit7mm"],
];

export function exposureSuitFor(celsius: number): ExposureSuit {
  return EXPOSURE_SUIT_BANDS.find(([floor]) => celsius >= floor)?.[1] ?? "drysuit";
}

/** The personal gear a student brings when the fee includes gear: the usual kit less what is included. */
export type PersonalGearCode = "mask" | "fins" | "snorkel" | "boots";
const PERSONAL_GEAR: readonly PersonalGearCode[] = ["mask", "fins", "snorkel", "boots"];

export function packingConfidence({
  shopItems,
  rental,
  briefs = true,
  courseIncluded = [],
  rentedAtShop = [],
  includedPersonalGear = [],
}: {
  shopItems: string[];
  /** `Date` for `fitStatedAt` alone: an explicit null is a note-only row that packs like none. */
  rental: null | Record<string, boolean | string | Date | null>;
  /** Whether the shop runs a briefing (`briefingMinutes > 0`), so the page never promises one it does not run. */
  briefs?: boolean;
  /** Rental kinds the course fee includes (empty on a charter). */
  courseIncluded?: readonly RentableItemKind[];
  rentedAtShop?: readonly RentableItemKind[];
  includedPersonalGear?: readonly CoursePersonalGear[];
}): {
  bring: string[];
  /** Personal gear to bring, said before the shop's own list. */
  bringPersonal: PersonalGearCode[];
  rented: RentableItemKind[];
  provided: ProvidedItemCode[];
  /** Kinds the course fee includes beyond what `provided` already names, said after it. */
  providedKinds: RentableItemKind[];
  providedPersonal: CoursePersonalGear[];
} {
  // A note-only row rents nothing, despite every `rents_*` defaulting true.
  const statesAFit = rental !== null && rental.fitStatedAt !== null;
  const rented = statesAFit
    ? RENTAL_FIELD_KINDS.filter(([field]) => rental[field] === true).map(([, kind]) => kind)
    : [];
  const shared = { bring: shopItems, rented };
  if (courseIncluded.length === 0 && includedPersonalGear.length === 0) {
    return {
      ...shared,
      bringPersonal: [],
      provided: [
        rentedAtShop.includes("weights") ? "tanks" : "tanksAndWeights",
        ...(briefs ? (["crewBriefing"] as const) : []),
      ],
      providedKinds: [],
      providedPersonal: [],
    };
  }
  const included = new Set<string>([...courseIncluded, ...includedPersonalGear]);
  const wholeUnit = [...SCUBA_UNIT_KINDS].every((kind) => included.has(kind));
  // Weights only when the fee includes them; otherwise `/ready` prices them.
  const weights = included.has("weights");
  const named: ReadonlySet<RentableItemKind> = wholeUnit
    ? SCUBA_UNIT_KINDS
    : new Set(weights ? ["weights"] : []);
  return {
    ...shared,
    bringPersonal: PERSONAL_GEAR.filter((code) => !included.has(code)),
    provided: [
      wholeUnit ? "scubaUnit" : weights ? "tanksAndWeights" : "tanks",
      "instructorBriefing",
    ],
    providedKinds: courseIncluded.filter((kind) => !named.has(kind)),
    providedPersonal: [...includedPersonalGear],
  };
}

/**
 * Whether the packing list suggests a logbook (`shops.packing_logbook`); off on a course for a student
 * with no certification. Flags and facts, never a match on free text.
 */
export function packsLogbook(input: {
  shopSuggests: boolean;
  courseSession: boolean;
  /** A live card on file, any status; a surface that cannot know says false. */
  holdsCertification: boolean;
}): boolean {
  return input.shopSuggests && (!input.courseSession || input.holdsCertification);
}

/** The boat a diver is told they will be on; a course names none, since its days' kinds are unknown. */
export function boatToName(trip: { boatId: string | null; course: unknown }) {
  return trip.course ? null : trip.boatId;
}

/** The rental block's lead word: `extras` when a course fee includes every core kind. */
export function rentalPriceLabel(input: {
  courseSession: boolean;
  offered: readonly RentableItemKind[];
  included: readonly RentableItemKind[];
}): "rental" | "extras" {
  const core = CORE_RENTAL_KINDS.filter((kind) => input.offered.includes(kind));
  return input.courseSession && core.every((kind) => input.included.includes(kind))
    ? "extras"
    : "rental";
}

export function conditionsChangedSinceBooking(
  conditionsUpdatedAt: Date | null,
  conditionsBriefedAt: Date | null,
) {
  return Boolean(
    conditionsUpdatedAt &&
      (!conditionsBriefedAt || conditionsUpdatedAt.getTime() > conditionsBriefedAt.getTime()),
  );
}
