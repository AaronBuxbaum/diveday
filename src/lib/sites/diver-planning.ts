import { CORE_RENTAL_KINDS, type RentableItemKind, SCUBA_UNIT_KINDS } from "@/lib/gear/rentals";
import type { DiveSiteDifficulty } from "@/lib/sites/dive-site-difficulty";
import type { CoursePersonalGear } from "@/lib/training/course-personal-gear";

/**
 * The beats of a dock day; the component looks each one up in
 * `trip.timeline.*`. `dive`, `surfaceInterval` and `boatRide` all repeat, so
 * each carries a number — a two-tank morning has a Dive 1 and a Dive 2, and
 * calling them the same thing was how the old timeline got away with printing
 * one of each. A `boatRide`'s number is the dive it delivers to: leg 1 is the
 * ride out from the dock, leg 2 the run across to the second site.
 */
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
 * **The shop's own day, in minutes.** Every field here is a number a shop sets
 * in Settings; nothing about the rhythm is inferred any more.
 *
 * It used to be. One field — the arrival call — produced the whole timeline: the
 * briefing was `min(15, dockCall / 2)`, and the two beats on the water were
 * literally the trip window's thirds, so "Boat ride and dives" landed at 1/3
 * and "Surface interval" at 2/3 of the day no matter how far the site was, how
 * long the dives ran, or whether there were two of them at all. A one-tank
 * check-out dive printed a surface interval it would never have. A shop that
 * doesn't brief at the dock, or that kits up on the boat, or that walks into
 * the water off a beach, had no way to say so and read DiveDay telling their
 * divers otherwise.
 *
 * Two kinds of number, and the difference is the whole model:
 *
 * - **before departure**, a beat is *how many minutes ahead of the lines coming
 *   off* it happens. `0` means the shop does not run that beat and it drops out
 *   of the day entirely — that is the switch for "we don't brief" and "kit up
 *   on board".
 * - **after departure**, a beat is a *duration*, and the day is laid end to end
 *   from them: ride out, dive, surface interval, dive, … for as many dives as
 *   the departure actually plans.
 *
 * Nothing here is a sentence. `src/lib` returns steps and numbers; the surface
 * looks each step up in the reader's own language (docs ADR
 * 20260729-diver-copy-localization).
 */
export type DockDayRhythm = {
  /** Minutes before departure divers are asked to be at the dock. */
  dockCallMinutes: number;
  /** Minutes before departure gear set-up starts; 0 — the shop kits up on board. */
  gearSetupMinutes: number;
  /** Minutes before departure the briefing starts; 0 — the shop doesn't brief at the dock. */
  briefingMinutes: number;
  /**
   * How long a run out to a site takes; 0 — a shore entry. The shop's usual
   * figure, and the fallback for any leg a departure has not stated its own
   * minutes for (`LegTravelTimes`).
   */
  boatRideMinutes: number;
  /** How long one dive spends in the water. */
  bottomTimeMinutes: number;
  /** How long between two dives; 0 — back-to-back. Never used on a one-dive day. */
  surfaceIntervalMinutes: number;
};

/**
 * What a shop's day looks like before anybody has changed it — and, because the
 * columns carry these as their defaults, what every existing shop reads as on
 * the morning this shipped. Chosen to sit as close to the old derived timeline
 * as a fixed set of numbers can: a 30-minute call with a 15-minute briefing is
 * exactly what `min(15, dockCall / 2)` produced at the default call, and no
 * set-up beat because there never was one.
 */
export const DEFAULT_DOCK_DAY_RHYTHM: DockDayRhythm = {
  dockCallMinutes: 30,
  gearSetupMinutes: 0,
  briefingMinutes: 15,
  boatRideMinutes: 20,
  bottomTimeMinutes: 45,
  surfaceIntervalMinutes: 60,
};

/**
 * What each field will accept, in one place: the Settings form's `min`/`max`
 * attributes, the server action that refuses a forged submission, and the
 * table's own CHECK constraints all read from here, so a bound can never be
 * loosened on the form alone.
 *
 * `bottomTimeMinutes` has a floor above zero because it is the one beat with no
 * "we don't do that" reading — a dive trip has dives. The rest floor at zero,
 * which *is* the switch that takes the beat out of the day.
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

/**
 * A submitted rhythm, or `null` if any field is not a whole number inside its
 * own bounds. Null rather than a clamp on purpose: the caller refuses the whole
 * save and says so, so a forged form can never quietly write a day that the
 * table's CHECK constraints would have rejected anyway.
 */
export function parseDockDayRhythm(values: Partial<Record<keyof DockDayRhythm, unknown>>) {
  const parsed = {} as DockDayRhythm;
  for (const field of DOCK_DAY_FIELDS) {
    const minutes = Number(values[field]);
    const { min, max } = DOCK_DAY_LIMITS[field];
    if (!Number.isInteger(minutes) || minutes < min || minutes > max) return null;
    parsed[field] = minutes;
  }
  return parsed;
}

/**
 * One beat of a departure's day on the clock. A departure on a boat carries the
 * ride out to the first site as `rideMinutes` rather than as a beat of its own
 * at the same minute.
 */
export type DockDayBeat = { step: DockDayStep; number?: number; at: Date; rideMinutes?: number };

/** One beat and where it falls relative to departure; negative is before it. */
export type DockDayOffset = { step: DockDayStep; number?: number; minutesFromDeparture: number };

/**
 * The whole day as offsets from departure, with no departure to hang it on.
 *
 * This is the single description of the shape — `dockDayTimeline` maps it onto
 * one departure's clock, and Settings renders it as-is beside the fields that
 * produce it, so a shop reading "Briefing · 15 min before" is reading the same
 * arithmetic their divers will. `return` is deliberately absent: a trip's own
 * return time is a published promise, not something these numbers get a vote in.
 *
 * Beats before departure are clamped to the arrival call. That invariant is
 * older than this function and worth keeping: a briefing that starts before the
 * diver was asked to be there is a briefing they were set up to miss.
 */
/**
 * How long each dive of a departure spends in the water, dive 1 first — a
 * site's own `expectedBottomTimeMinutes` where it has one, and a null (or a
 * short list, or none at all) meaning "the shop's number is right for this
 * dive".
 *
 * The override belongs per *dive* rather than per departure because a two-tank
 * morning routinely visits two sites: a wall the shop runs at 30 minutes and a
 * shallow reef it runs at 60. One number told the diver the wrong time on
 * whichever of the two it wasn't.
 */
export type SiteBottomTimes = readonly (number | null | undefined)[];

/**
 * How long the shop plans to be in the water on one dive: the site's own
 * figure when it names one, the shop's otherwise.
 *
 * A *planned* figure, never an observed one. DiveDay records nothing about
 * dives performed (glossary, **Dive record**), so every surface that renders
 * this says so in its own words.
 */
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
 * How long the boat runs to reach each dive's site, dive 1 first — from the
 * dock for dive one, from the previous dive's site after that
 * (`trip_dives.travel_minutes`). A null, a short list, or none at all means
 * "the shop's own ride-out figure is right for this leg".
 *
 * Per leg rather than per departure because a departure is not one ride: a
 * two-tank morning is dock -> A -> B -> dock, and the legs are
 * **order-dependent** — A->B is not B->A when the sites sit on different parts
 * of the reef line. A single number per trip is wrong in a way that varies by
 * departure, which reads more authoritative than the uniform wrongness of the
 * shop-wide figure (ADR 20260815-per-leg-travel-minutes).
 *
 * `0` is a real answer here, unlike `SiteBottomTimes` — the same site twice, or
 * a shore entry — so it is honoured rather than read as absent.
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

/**
 * **The ride out only exists on a boat.** A shore entry walks to the water and
 * a pool session is already at it, so for those two the `boatRide` beat is not
 * a shorter ride — it is not a beat at all, and neither is the run between
 * sites: a shore day's gap between dives is the surface interval and nothing
 * else. Passing the mode is how the timeline stops narrating a boat to a diver
 * standing on a beach.
 *
 * The shop-level `boatRideMinutes` is left alone rather than forced to zero for
 * these: it is the shop's number for the boat days it may also run, and a
 * settings value that silently changed meaning per departure would be worse
 * than one that is simply not consulted here.
 */
export type DiveMode = "boat" | "shore" | "pool";

/**
 * **The window between two dives, and which fact names it.**
 *
 * The boat moves to the next site while the divers sit their interval out, so
 * the gap is the longer of the two rather than their sum — which is also what
 * keeps a shop that has filled nothing in reading exactly the day it read
 * before: the default ride (20) fits inside the default interval (60), so
 * nothing moves until a leg is genuinely longer than the rest. Adding them
 * instead would have pushed every existing two-tank day out by a ride it
 * already had, far enough on a tight window to lose dive two to the published
 * return time.
 *
 * Whichever fact dominates gets to name the beat: a 90-minute run across the
 * reef line under a 60-minute interval is a ride, not a rest. Off a boat there
 * is no run at all, so a shore day's gap is the interval and nothing else.
 *
 * Exported because two surfaces read the same window from opposite ends — the
 * dock-day timeline lays it on a clock, and the departure page's day profile
 * states it as a duration before anybody has booked. `dayProfileRows`
 * (src/features/trips/day-profile.ts) calls it, and the arithmetic stays here.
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
 * One departure's day on the clock: the shop's rhythm laid over this trip's own
 * `startsAt`, `endsAt` and dive count.
 *
 * The published return time wins over the shop's minutes. A shop whose stated
 * dives don't fit the window they sold has a scheduling problem, and answering
 * it by printing "Dive 3 · 5:40 PM" under a trip that returns at 5:00 PM would
 * make the page argue with itself in front of the diver.
 *
 * The day is **truncated** at the first beat that doesn't fit, not filtered
 * beat by beat. The water half is a chain — ride, dive, surface, dive — so
 * dropping only the members that overrun leaves the ones before them dangling:
 * a surface interval at 4:35 with no second dive after it reads as a boat that
 * surfaced and gave up. Cutting the chain at the point it stops fitting says
 * the true thing, which is that the published return is where the day ends.
 *
 * Without an `endsAt` there is nothing to bound the water half at all, so only
 * the dock beats render.
 */
export function dockDayTimeline(
  startsAt: Date,
  rhythm: DockDayRhythm,
  endsAt?: Date,
  plannedDives = 2,
  siteBottomTimes?: SiteBottomTimes,
  legTravelTimes?: LegTravelTimes,
  diveMode: DiveMode = "boat",
): DockDayBeat[] {
  const beats: DockDayBeat[] = [];
  const offsets = dockDayOffsets(rhythm, plannedDives, siteBottomTimes, legTravelTimes, diveMode);
  for (const [index, offset] of offsets.entries()) {
    // **The ride out is the departure's, not a beat of its own.** It starts the
    // moment the lines are off, so on the clock it printed "7:00 AM Departure"
    // then "7:00 AM Ride out to the site" (third UX review, item 29). The
    // departure carries the ride's length instead; the run between sites
    // starts at its own time and keeps its row.
    if (offset.step === "boatRide" && offset.number === 1 && beats.at(-1)?.step === "departure") {
      const next = offsets[index + 1];
      const departure = beats.at(-1);
      if (next && departure)
        departure.rideMinutes = next.minutesFromDeparture - offset.minutesFromDeparture;
      continue;
    }
    // By step, never by "offset > 0" — a shore-entry shop's Dive 1 sits at
    // offset zero alongside the departure itself, and it is still a beat on the
    // water that only a stated return time can bound.
    const onTheWater = ON_THE_WATER.has(offset.step);
    if (onTheWater && !endsAt) continue;
    const at = new Date(startsAt.getTime() + offset.minutesFromDeparture * 60_000);
    if (onTheWater && endsAt && at >= endsAt) break;
    beats.push({ step: offset.step, number: offset.number, at });
  }
  // A ride out and a surface interval are both *between* things: each one only
  // means something because of the dive that follows it. Truncating the chain
  // can leave one at the end with nothing on the other side — "Surface interval
  // · 4:35 PM, Expected return · 5:00 PM" reads as a boat that surfaced and
  // gave up — so the tail is walked back to the last beat that stands alone.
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
  /**
   * The shop's own answer, when it has given one. Null means "read it off the
   * facts below", which is what every site said before a shop could choose.
   */
  fitTone?: SiteFitTone | null;
};

/** Which of the three fit readings a site's published facts support. */
export type SiteFitTone = "demanding" | "welcoming" | "unknown";

/**
 * How demanding a site reads from what the shop published about it. Returns the
 * *tone*, not prose, for the same reason `dockDayTimeline` returns steps: the
 * component looks up `trip.siteFit<Tone>Label`/`Detail` in the reader's own
 * language.
 *
 * A shop that has chosen a tone wins outright. The keyword sniff below is a
 * *guess* at what free text a shop wrote for another purpose implies — good
 * enough to be worth having as the default, and wrong often enough that a shop
 * needs a way to say so: a gentle reef whose current note mentioned a "deep
 * channel" told divers to bring recent experience, and no field on the site
 * could take that back.
 */
export function siteFit(facts: SitePlanningFacts): { tone: SiteFitTone } {
  if (facts.fitTone) return { tone: facts.fitTone };
  // A difficulty the shop actually chose is evidence, not a guess, so it is
  // read before the keyword sniff rather than thrown into it. It used to be
  // free text and went into the same regex soup as the depth range and the
  // current note; now that it is one of three codes, "the shop said advanced"
  // and "the shop's current note happens to contain the word deep" are no
  // longer the same quality of signal and are no longer treated alike.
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
 * What most divers are comfortable wearing at a given water temperature.
 *
 * A water temperature on a booking page is a number a diver has to translate
 * before it means anything, and the translation is the only reason they were
 * reading it: 24°C answers no question, "most divers want a 5 mm full suit"
 * answers the one they have. Suit thickness is the rare diving figure that
 * needs no unit decision — neoprene is sold in millimetres in every market,
 * including the ones that read feet and Fahrenheit — so this stays true
 * whatever the shop's `depth_unit` and `temperature_unit` say.
 *
 * The bands are the ordinary recreational rule of thumb, not an agency
 * standard, and they are **advisory**: thermal comfort varies enormously by
 * person, dive time, and how many dives are behind you that day, and the crew's
 * own conditions note is what a diver should believe over this. The words say
 * "most divers" for that reason, and the shop's rental list is what actually
 * turns up on the boat.
 *
 * A code, never a sentence (AGENTS.md — src/lib returns codes, the UI picks the
 * words). Thresholds are in stored Celsius, so a shop reading Fahrenheit gets
 * the same band as its neighbour reading Celsius rather than one shifted by a
 * rounding step.
 */
export type ExposureSuit = "swimwear" | "shorty" | "wetsuit5mm" | "wetsuit7mm" | "drysuit";

/**
 * Lower bound (inclusive, °C) of each band, warmest first. Read in order, so
 * the first threshold a reading clears wins and anything below the last one
 * falls through to `drysuit`.
 *
 * 29 / 25 / 21 / 17 rather than round Fahrenheit numbers because Celsius is
 * what is stored; in Fahrenheit they land at roughly 84 / 77 / 70 / 63, which
 * is the same rule of thumb a US shop would recognise.
 */
const EXPOSURE_SUIT_BANDS: ReadonlyArray<readonly [number, ExposureSuit]> = [
  [29, "swimwear"],
  [25, "shorty"],
  [21, "wetsuit5mm"],
  [17, "wetsuit7mm"],
];

export function exposureSuitFor(celsius: number): ExposureSuit {
  return EXPOSURE_SUIT_BANDS.find(([floor]) => celsius >= floor)?.[1] ?? "drysuit";
}

/**
 * The personal gear a student brings to a course whose fee includes gear
 * (`courses.included_rental_kinds`): what most shops expect a student to own,
 * less every item the fee explicitly includes. Snorkel and boots are
 * personal kit, separate from rentable inventory.
 */
export type PersonalGearCode = "mask" | "fins" | "snorkel" | "boots";
const PERSONAL_GEAR: readonly PersonalGearCode[] = ["mask", "fins", "snorkel", "boots"];

export function packingConfidence(
  shopItems: string[],
  /**
   * `Date` in the union for `fitStatedAt` alone: an explicit null there means
   * the row exists only to carry the diver's note and states no fit at all, so
   * it packs like no row (schema.ts, `rental_fit_profiles.fit_stated_at`).
   */
  rental: null | Record<string, boolean | string | Date | null>,
  /**
   * Whether the shop runs a briefing at all (`briefingMinutes > 0`). "Crew
   * briefing" used to be an unconditional entry under *Provided*, which put the
   * page in the position of promising one three inches under a rhythm that no
   * longer had a briefing in it.
   */
  briefs = true,
  /**
   * The rental kinds the departure's course includes in its fee
   * (`courses.included_rental_kinds`, issue #2796; empty on a charter): the
   * shop provides them, the student brings the personal gear the fee leaves
   * out, and the instructor briefs the class whatever the dock rhythm says.
   */
  courseIncluded: readonly RentableItemKind[] = [],
  rentedAtShop: readonly RentableItemKind[] = [],
  includedPersonalGear: readonly CoursePersonalGear[] = [],
): {
  bring: string[];
  /** Personal gear to bring, said before the shop's own list. */
  bringPersonal: PersonalGearCode[];
  rented: RentableItemKind[];
  provided: ProvidedItemCode[];
  /** Kinds the course fee includes beyond what `provided` already names, said after it. */
  providedKinds: RentableItemKind[];
  providedPersonal: CoursePersonalGear[];
} {
  // A note-only row rents nothing: every `rents_*` column defaults to true, so
  // without this the diver would be told the shop is bringing a BCD, regulator,
  // wetsuit, mask, fins and weights they never asked for.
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
  // What the first provided line already says: the whole unit, or the tanks
  // with the weights only when the fee includes them. A fee that leaves the
  // weights out has `/ready` price them, so "We provide" must not promise them
  // (dive-domain review, #2796).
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
 * Whether the packing list suggests a logbook (issue #2795, #4896). The shop
 * decides whether it suggests one at all (`shops.packing_logbook`). On a
 * course session it is left off for a student who holds no certification: a
 * beginner has no dives to log yet, and the shop's own materials cover the
 * training dives. A charter keeps it, since only a certified diver can book
 * one. Flags and facts, never a match on the shop's own free-text list.
 */
export function packsLogbook(input: {
  shopSuggests: boolean;
  courseSession: boolean;
  /**
   * At least one live certification card on file for this diver, verified or
   * not (a self-declared card counts). A surface that cannot know (the
   * confirmation email, the paper pass) says false: on a course the line is
   * then left off, which costs a certified diver nothing they need.
   */
  holdsCertification: boolean;
}): boolean {
  return input.shopSuggests && (!input.courseSession || input.holdsCertification);
}

/**
 * The boat a diver is told they will be on. A course session names none: the
 * data cannot say which of its days are on the water (a course day has a title
 * and hours, no kind), and "You'll be on Mantis I" over a classroom and pool
 * day is wrong. A charter names its boat (#4896). The shop's own bring list
 * stays on a course: a ride-back layer listed on a classroom day costs nothing,
 * and a student on the boat with no seasickness tablets loses the dive
 * (dive-domain review, #4896).
 */
export function boatToName(trip: { boatId: string | null; course: unknown }) {
  return trip.course ? null : trip.boatId;
}

/**
 * Which word the pre-booking rental block leads with. A course whose fee
 * includes every core dive-gear kind the shop rents leaves only extras (a
 * camera) priced, and "Rental gear from" under a list of everything provided
 * reads as a hidden gear charge, so it says `extras` (#4896).
 */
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
