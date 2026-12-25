import { at, DEMO_DAWN_BOAT } from "./clock";

/** The returned demo departure that gives Close-Out a finished local-day dive. */
export const DEMO_COMPLETED_TRIP_TITLE = "Dawn Two-Tank — Molasses Reef";

export type ExtraTripDef = {
  title: string;
  description: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  plannedDives?: number;
  siteName?: string;
  /**
   * Where the *second* tank goes, when the title names two moorings. Without
   * it a two-site day would put both dives on the first site and the schedule
   * card would name one place for a trip whose own title names two.
   */
  secondSiteName?: string;
  courseTitle?: string;
  isNight?: boolean;
  isWreck?: boolean;
  cancelledAt?: Date;
  conditionsHold?: boolean;
  conditionsSummary?: string;
  completedDemo?: boolean;
  roster: number[];
  priceCents?: number;
};

type Draw = (n: number) => number[];

export function extraTripDefs(draw: Draw, drawBoarded: Draw): ExtraTripDef[] {
  return [
    ...firstTenDaysTripDefs(draw, drawBoarded),
    ...restOfTheMonthTripDefs(draw),
    ...nextMonthTripDefs(draw),
    ...farOutTripDefs(draw),
  ];
}

function firstTenDaysTripDefs(draw: Draw, drawBoarded: Draw): ExtraTripDef[] {
  return [
    {
      title: DEMO_COMPLETED_TRIP_TITLE,
      description: "A first-light boat, back at the dock before the regular morning run.",
      // This is deliberately on the shop's local day, not yesterday in UTC: the
      // close-out should show a real completed departure while the demo clock is
      // at its stable 09:30 local baseline.
      startsAt: at(0, DEMO_DAWN_BOAT.sails.hour, DEMO_DAWN_BOAT.sails.minute),
      endsAt: at(0, DEMO_DAWN_BOAT.docks.hour, DEMO_DAWN_BOAT.docks.minute),
      capacity: 12,
      siteName: "Molasses Reef",
      completedDemo: true,
      roster: drawBoarded(8),
    },
    {
      title: "Morning Two-Tank — Molasses Reef",
      description: "An early boat on the outer reef, back at the dock before the wind picks up.",
      startsAt: at(1, 7, 0),
      endsAt: at(1, 10, 30),
      capacity: 12,
      siteName: "Molasses Reef",
      roster: draw(8),
    },
    {
      title: "Two-Tank Reef — French Reef",
      description: "Ledges and swim-throughs — a second boat the same week as the regulars.",
      startsAt: at(2, 11, 0),
      endsAt: at(2, 14, 30),
      capacity: 10,
      siteName: "French Reef",
      roster: draw(8),
    },
    {
      title: "Scuba Refresher — half day",
      description: "A patient skills tune-up before getting back in the water.",
      startsAt: at(4, 9, 0),
      endsAt: at(4, 13, 0),
      capacity: 4,
      courseTitle: "Scuba Refresher",
      // Both lapsed-card divers from the roster above — exactly who a
      // refresher course is for.
      roster: [31, 66],
    },
    {
      title: "Two-Tank Reef — Benwood & Molasses",
      description: "Shallow wreck first, coral heads second — a quiet midweek boat.",
      startsAt: at(6, 8, 0),
      endsAt: at(6, 11, 30),
      capacity: 12,
      siteName: "Benwood Wreck",
      secondSiteName: "Molasses Reef",
      roster: draw(5),
    },
    {
      title: "Sunset Two-Tank — French Reef",
      description: "Ledges and swim-throughs with the light coming in low on the second tank.",
      startsAt: at(8, 16, 0),
      endsAt: at(8, 19, 30),
      capacity: 10,
      siteName: "French Reef",
      roster: draw(9),
    },
    {
      title: "Rescue Diver — three-day course",
      description: "Problem prevention and rescue skills for experienced divers.",
      // Kept clear of the seeded Open Water course (day 9-11) and Deep Diver
      // (day 20-21) — both also crew Marcus, and overlapping his assignment
      // window would collide (see the "no seeded course may overlap" rule
      // near seedMoreTrips's top).
      startsAt: at(58, 8, 0),
      endsAt: at(60, 17, 0),
      capacity: 4,
      courseTitle: "Rescue Diver",
      roster: [29, 40, 42],
    },
  ];
}

function restOfTheMonthTripDefs(draw: Draw): ExtraTripDef[] {
  return [
    {
      title: "Sunset Two-Tank — Christ of the Abyss (weather hold)",
      description: "Canceled ahead of a small-craft advisory; rescheduling with everyone booked.",
      startsAt: at(10, 16, 0),
      endsAt: at(10, 19, 30),
      capacity: 10,
      siteName: "Christ of the Abyss",
      cancelledAt: at(-1, 16, 0),
      conditionsHold: true,
      conditionsSummary: "Small-craft advisory through the afternoon — the crew called it early.",
      roster: [],
    },
    {
      title: "Discover Scuba Diving — afternoon",
      description:
        "A small, instructor-led first breath underwater. No prior certification required.",
      startsAt: at(12, 13, 0),
      endsAt: at(12, 16, 0),
      plannedDives: 1,
      capacity: 4,
      courseTitle: "Discover Scuba Diving",
      roster: [27, ...draw(1)],
    },
    {
      title: "Wreck Trip — USCGC Duane",
      description: "A second deep advanced wreck. AOW + Deep + nitrox required.",
      startsAt: at(14, 12, 0),
      endsAt: at(14, 16, 0),
      capacity: 10,
      siteName: "USCGC Duane",
      isWreck: true,
      roster: [18, 19, 20, 21, 22, 23],
    },
    {
      title: "Two-Tank Reef — French Reef (small craft advisory)",
      description: "Canceled for weather; nobody had booked yet.",
      startsAt: at(17, 11, 0),
      endsAt: at(17, 14, 30),
      capacity: 10,
      siteName: "French Reef",
      cancelledAt: at(-2, 10, 0),
      conditionsHold: true,
      conditionsSummary: "Small-craft advisory — rescheduled for later in the month.",
      roster: [],
    },
    {
      title: "Two-Tank Reef — Pickles Reef",
      description:
        "The barrel-coral classic — beginner-friendly and one of the busiest boats this week.",
      startsAt: at(16, 11, 30),
      endsAt: at(16, 15, 0),
      capacity: 12,
      siteName: "Pickles Reef",
      roster: draw(11),
    },
    {
      title: "Family Two-Tank — Christ of the Abyss",
      description: "A gentle, shallow boat — a good first charter for a family diving together.",
      startsAt: at(19, 10, 0),
      endsAt: at(19, 13, 30),
      capacity: 8,
      siteName: "Christ of the Abyss",
      roster: draw(6),
    },
    {
      title: "Try Scuba — SSI first dive",
      description: "A supervised first scuba experience.",
      // Day 20 is the seeded Deep Diver session's own window (day 20-21) —
      // kept clear so both keep their own claim on Marcus's crew slot.
      startsAt: at(61, 13, 0),
      endsAt: at(61, 16, 0),
      capacity: 4,
      courseTitle: "Try Scuba",
      roster: draw(2),
    },
    {
      title: "Midweek Two-Tank — Molasses Reef",
      description: "A quiet boat on the outer reef — plenty of room this week.",
      startsAt: at(23, 12, 0),
      endsAt: at(23, 15, 30),
      capacity: 12,
      siteName: "Molasses Reef",
      roster: draw(4),
    },
  ];
}

function nextMonthTripDefs(draw: Draw): ExtraTripDef[] {
  return [
    {
      title: "Three-Day SSI Certification — Open Water",
      description: "SSI's entry-level autonomous diver certification.",
      // Days 22 and 24 are reserved by e2e specs that create their own
      // Marcus-crewed session there (courses.spec.ts, gear-fit-and-age.spec.ts)
      // — kept clear so setTripCrew's overlap check never collides with them.
      startsAt: at(63, 9, 0),
      endsAt: at(65, 17, 0),
      capacity: 4,
      courseTitle: "SSI Open Water Diver",
      // The three previously-uncertified walk-ups — finally taking the class.
      roster: [58, 68, 78],
    },
    {
      title: "Night Dive — French Reef",
      description: "Torches, tarpon, and bioluminescence. Night specialty required.",
      startsAt: at(25, 19, 0),
      endsAt: at(25, 22, 30),
      capacity: 8,
      isNight: true,
      roster: [24, 25, 29],
    },
    {
      title: "Two-Tank Reef — Benwood Wreck",
      description: "Bow to stern along the sand, then back over the plates.",
      startsAt: at(26, 9, 0),
      endsAt: at(26, 12, 30),
      capacity: 10,
      siteName: "Benwood Wreck",
      roster: draw(8),
    },
    {
      title: "Advanced Adventurer — two-day course",
      description: "Five guided specialty adventure dives.",
      startsAt: at(26, 13, 0),
      endsAt: at(27, 17, 0),
      capacity: 5,
      courseTitle: "Advanced Adventurer",
      roster: [52, 55, 61],
    },
    {
      title: "Two-Site Combo — Statue & Molasses Reef",
      description: "Classic shallow sites, then the outer reef on the second tank.",
      startsAt: at(28, 11, 0),
      endsAt: at(28, 14, 30),
      capacity: 12,
      siteName: "Christ of the Abyss",
      secondSiteName: "Molasses Reef",
      roster: draw(7),
    },
    {
      title: "Two-Tank Reef — French Reef & Molasses",
      description: "Ledges first, the outer reef second — a two-site charter, dock to dock.",
      startsAt: at(30, 8, 0),
      endsAt: at(30, 11, 30),
      capacity: 12,
      siteName: "French Reef",
      secondSiteName: "Molasses Reef",
      roster: draw(8),
    },
    {
      title: "Advanced Wreck — USCGC Duane",
      description: "A second sailing to the Duane. AOW + Deep + nitrox required.",
      startsAt: at(33, 12, 0),
      endsAt: at(33, 16, 0),
      capacity: 10,
      siteName: "USCGC Duane",
      isWreck: true,
      roster: draw(6),
    },
    {
      title: "Peak Performance Buoyancy — weekend",
      description: "A real weight check, then two dives spent hovering.",
      startsAt: at(35, 9, 0),
      endsAt: at(35, 17, 0),
      capacity: 4,
      courseTitle: "Peak Performance Buoyancy",
      roster: draw(2),
    },
    {
      title: "Two-Tank Reef — Pickles & French",
      description: "A second sailing to the barrel-coral reef, paired with French Reef.",
      startsAt: at(36, 11, 30),
      endsAt: at(36, 15, 0),
      capacity: 12,
      siteName: "Pickles Reef",
      secondSiteName: "French Reef",
      roster: draw(10),
    },
  ];
}

function farOutTripDefs(draw: Draw): ExtraTripDef[] {
  return [
    {
      title: "Diver Stress & Rescue — SSI two-day",
      description: "Recognize stress and respond to diver emergencies.",
      startsAt: at(39, 9, 0),
      endsAt: at(40, 17, 0),
      capacity: 4,
      courseTitle: "Diver Stress & Rescue",
      roster: [64, 70],
    },
    {
      title: "Wreck Diver — PADI four dives",
      description: "Survey, mapping, and limited penetration on four dives.",
      startsAt: at(41, 9, 0),
      endsAt: at(42, 17, 0),
      capacity: 4,
      courseTitle: "Wreck Diver",
      roster: [74, 80],
    },
    {
      title: "Nitrox 40 — SSI one day",
      description: "Use nitrox mixes up to 40 percent oxygen.",
      startsAt: at(44, 9, 0),
      endsAt: at(44, 17, 0),
      capacity: 5,
      courseTitle: "Nitrox 40",
      roster: draw(3),
    },
    {
      title: "Afternoon Two-Tank — Christ of the Abyss",
      description: "A late boat on the shallow statue site — good light for photos.",
      startsAt: at(46, 15, 0),
      endsAt: at(46, 18, 30),
      capacity: 10,
      siteName: "Christ of the Abyss",
      roster: draw(8),
    },
    {
      title: "Two-Tank Reef — Benwood & French",
      description: "The shallow wreck, then ledges and swim-throughs on the second tank.",
      startsAt: at(48, 8, 0),
      endsAt: at(48, 11, 30),
      capacity: 12,
      siteName: "Benwood Wreck",
      secondSiteName: "French Reef",
      roster: draw(10),
    },
    {
      title: "Night Dive — Benwood Wreck",
      description: "A shallower night charter — good for a diver's first dive after dark.",
      startsAt: at(50, 18, 30),
      endsAt: at(50, 22, 0),
      capacity: 8,
      isNight: true,
      roster: draw(4),
    },
    {
      title: "Sunrise Two-Tank — Molasses Reef",
      description: "First boat out, calm water, and the reef to yourselves for an hour.",
      startsAt: at(52, 7, 0),
      endsAt: at(52, 10, 30),
      capacity: 12,
      siteName: "Molasses Reef",
      roster: draw(10),
    },
    {
      title: "Divemaster — PADI internship kickoff",
      description: "The first professional rating, taught as an internship.",
      startsAt: at(54, 9, 0),
      endsAt: at(54, 13, 0),
      capacity: 2,
      courseTitle: "Divemaster",
      // Already Rescue-certified — the internship's actual entry gate.
      roster: [63],
    },
    {
      title: "Family Two-Tank — Molasses Reef",
      description: "A relaxed outer-reef boat, good for a family diving together.",
      startsAt: at(56, 10, 0),
      endsAt: at(56, 13, 30),
      capacity: 8,
      siteName: "Molasses Reef",
      roster: draw(6),
    },
  ];
}
