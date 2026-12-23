// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { anUpcomingTrip } from "@/test/upcoming-trip";
import { shelfCourseCards, weekLedgerRows } from "./schedule-rows";
import type { RequirementsByTrip, UpcomingTrips } from "./schedule-view";

const t = diverTranslator("en-US");
const TZ = "America/New_York";

afterEach(cleanup);

const listed = [
  {
    id: "t1",
    title: "Two-Tank Reef",
    startsAt: new Date("2026-07-25T12:00:00Z"),
    endsAt: new Date("2026-07-25T16:00:00Z"),
    capacity: 10,
    booked: 9,
    course: null,
    lensId: "l1",
    priceCents: 12_000,
  },
  {
    id: "t2",
    title: "Open Water — Day 1",
    startsAt: new Date("2026-07-26T12:00:00Z"),
    endsAt: new Date("2026-07-26T16:00:00Z"),
    capacity: 6,
    booked: 0,
    course: {
      title: "Open Water",
      slug: "open-water",
      priceCents: null,
      eLearningPriceCents: null,
    },
    lensId: null,
    priceCents: null,
  },
  {
    id: "t3",
    title: "Nitrox Diver, classroom & two dives",
    startsAt: new Date("2026-07-27T12:00:00Z"),
    endsAt: new Date("2026-07-27T16:00:00Z"),
    capacity: 6,
    booked: 0,
    course: { title: "Nitrox", slug: "nitrox", priceCents: 30_000, eLearningPriceCents: 4_500 },
    lensId: null,
    priceCents: 15_000,
  },
].map((trip) => anUpcomingTrip(trip));

function rows(
  overrides: {
    isEmbed?: boolean;
    above?: string[];
    listedTrips?: UpcomingTrips;
    partySize?: number;
    facts?: Parameters<typeof weekLedgerRows>[0]["facts"];
  } = {},
) {
  return weekLedgerRows({
    listedTrips: overrides.listedTrips ?? listed,
    lenses: [
      {
        id: "l1",
        shopId: "shop-1",
        name: "Reef day",
        slug: "reef",
        createdAt: new Date("2026-06-01T12:00:00Z"),
        deletedAt: null,
      },
    ],
    diveSitesByTrip: new Map([
      [
        "t1",
        {
          sites: [
            { id: "site-1", name: "Molasses" },
            { id: "site-2", name: "French" },
          ],
          undecidedDives: 1,
        },
      ],
    ]),
    requirementsByTrip: new Map([
      [
        "t1",
        {
          minimumCertificationLevel: "advanced_open_water",
          requiredSpecialties: [],
          requiresNitrox: false,
        },
      ],
      [
        "t2",
        { minimumCertificationLevel: "open_water", requiredSpecialties: [], requiresNitrox: false },
      ],
    ]) satisfies RequirementsByTrip,
    aboveStatedLevel: new Set(overrides.above ?? []),
    dayKeyOf: (date) => date.toISOString().slice(0, 10),
    shopSlug: "blue-mantis",
    isEmbed: overrides.isEmbed ?? false,
    partySize: overrides.partySize,
    facts: overrides.facts,
    timezone: TZ,
    currency: "usd",
    locale: "en-US",
    t,
  });
}

describe("weekLedgerRows", () => {
  it("links each row to its trip page, the frame's links staying in the frame", () => {
    expect(rows()[0]?.href).toBe("/s/blue-mantis/trips/t1");
    expect(rows({ isEmbed: true })[0]?.href).toBe("/s/blue-mantis/embed/trip/t1");
  });

  it("names the sites and the dives still to confirm", () => {
    const { container } = render(<span>{rows()[0]?.site}</span>);
    expect(container.textContent).toContain("Molasses and French");
    expect(container.textContent).toContain("·");
  });

  it("words low seats plainly and wears the shop's lens word", () => {
    const [reef] = rows();
    expect(reef?.capacityTone).toBe("quiet");
    expect(reef?.lens).toBe("Reef day");
    expect(reef?.price).toContain("120");
  });

  it("asks a course session for nothing, and points it at its course", () => {
    const [, course] = rows();
    expect(course?.requirements).toEqual([]);
    expect(course?.course?.href).toBe("/s/blue-mantis/courses/open-water");
    expect(course?.price).toBeNull();
  });

  it("prices a course session with the course total the booking charges (fourth UX review, item 2)", () => {
    // The trip row's own $150 is not what checkout asks for; fee plus
    // eLearning is, so the schedule says $345 (H-20261014-course-session-price).
    const nitrox = rows()[2];
    expect(nitrox?.price).toContain("345");
    expect(nitrox?.price).not.toContain("150");
  });

  it("marks, never removes, a departure above the stated level", () => {
    const marked = rows({ above: ["t1"] });
    expect(marked).toHaveLength(3);
    expect(marked[0]?.aboveLevel).toBe(t("schedule.filters.aboveLevelChip"));
    expect(marked[1]?.aboveLevel).toBeNull();
  });
});

describe("shelfCourseCards", () => {
  it("takes the first three courses, with a next start where one is scheduled", () => {
    const course = (id: string) => ({
      id,
      slug: id,
      title: `Course ${id}`,
      summary: "Down to {depth18}",
      durationText: "3 days to {depth18}",
      heroImageUrl: null,
      heroImageAlt: null,
      priceCents: 50_000,
      eLearningPriceCents: null,
    });
    const cards = shelfCourseCards({
      activeCourses: ["a", "b", "c", "d"].map(course),
      shelfNextStarts: new Map([
        ["a", [{ id: "session-a", startsAt: new Date("2026-08-01T12:00:00Z"), seatsLeft: 4 }]],
      ]),
      shop: { depthUnit: "meters", timezone: TZ, coursesEnabled: true },
      shopSlug: "blue-mantis",
      currency: "usd",
      locale: "en-US",
      t,
    });
    expect(cards.map((card) => card.id)).toEqual(["a", "b", "c"]);
    expect(cards[0]?.sessions).toEqual([
      { id: "session-a", startsAt: new Date("2026-08-01T12:00:00Z"), seatsLeft: 4 },
    ]);
    expect(cards[1]?.sessions).toEqual([]);
    expect(cards[0]?.href).toBe("/s/blue-mantis/courses/a");
    // Depth markers resolve into the shop's own unit before anything reads them.
    expect(cards[0]?.summary).toBe("Down to 18 meters");
    expect(cards[0]?.duration).toBe("3 days to 18 meters");
    expect(cards[0]?.title).toBe("Course a");
    expect(cards[0]?.price).toBe("$500");
  });
});

it("keeps insufficient boats visible, names their seats, and carries the party to booking", () => {
  const party = rows({ partySize: 4 });
  expect(party).toHaveLength(3);
  expect(party[0]?.insufficientSeats).toBe(true);
  expect(party[0]?.capacityText).toBe("1 seat left · party of 4");
  expect(party[0]?.href).toBe("/s/blue-mantis/trips/t1?partySize=4");
  expect(party[1]?.insufficientSeats).toBe(false);
  expect(rows({ partySize: 4, isEmbed: true })[0]?.href).toBe("/s/blue-mantis/embed/trip/t1");
});

it("says Full on a full boat when no party size was chosen, never 0 seats left", () => {
  const full = [{ ...listed[0], booked: 10 }];
  expect(rows({ listedTrips: full })[0]?.capacityText).toBe("Full");
});

it("says Full on a full boat even when a party size was chosen", () => {
  const full = [{ ...listed[0], booked: 10 }];
  const row = rows({ listedTrips: full, partySize: 2 })[0];
  expect(row?.capacityText).toBe("Full");
  expect(row?.insufficientSeats).toBe(true);
});

it("names the party only when a chosen size does not fit the seats left", () => {
  expect(rows({ partySize: 4 })[0]?.capacityText).toBe("1 seat left · party of 4");
  expect(rows({ partySize: 1 })[0]?.capacityText).toBe(t("fallback.spotsLeft", { count: 1 }));
});

it("uses only the first planned site’s photo and keeps the embed unchanged", () => {
  const listedTrips = [
    anUpcomingTrip({
      ...listed[0],
      diveSite: { id: "first-site", imageUrls: ["/uploads/first.jpg", "/uploads/second.jpg"] },
      waterTemperatureC: 27,
      visibilityMeters: 18,
      surfaceConditions: null,
      conditionsSummary: null,
    }),
  ];
  const facts = {
    now: new Date("2026-07-24T12:00:00Z"),
    shop: { depthUnit: "feet" as const, temperatureUnit: "fahrenheit" as const },
    sightings: new Map(),
  };
  const [normal] = rows({ listedTrips, facts });
  expect(normal?.photoUrl).toBe("/uploads/first.jpg");
  expect(normal?.fact).toContain("81°F water");
  const [embed] = rows({ listedTrips, facts, isEmbed: true });
  expect(embed?.photoUrl).toBeNull();
  expect(embed?.fact).toBeNull();
});

it("marks a trip as departed at its scheduled start", () => {
  const facts = {
    now: new Date("2026-07-25T12:00:00Z"),
    shop: { depthUnit: "meters" as const },
    sightings: new Map(),
  };
  const result = rows({ facts });
  expect(result[0]?.capacityText).toBe("This one’s already sailed");
  expect(result[0]?.capacityTone).toBe("full");
  expect(result[0]?.linkLabel).toContain("This one’s already sailed");
  expect(result[1]?.capacityText).not.toBe("This one’s already sailed");
  expect(result[0]?.departed).toBe(true);
  expect(result[1]?.departed).toBeFalsy();
});

it("does not say the same sighting under every boat to the same site", () => {
  const site = { id: "reef", imageUrls: [] };
  const listedTrips = [0, 1, 2].map((index) =>
    anUpcomingTrip({
      ...listed[0],
      id: `trip-${index}`,
      diveSite: site,
      waterTemperatureC: null,
      visibilityMeters: null,
      surfaceConditions: null,
      conditionsSummary: null,
    }),
  );
  const now = new Date("2026-07-24T12:00:00Z");
  const tally = (speciesSlug: string) => ({ speciesSlug, dives: 3, total: 3, lastSeenAt: now });
  const facts = {
    now,
    shop: { depthUnit: "feet" as const, temperatureUnit: "fahrenheit" as const },
    sightings: new Map([
      [
        "reef",
        {
          diveSiteId: "reef",
          dives: 3,
          species: [tally("southern-stingray"), tally("nurse-shark")],
        },
      ],
    ]),
  };
  const facted = rows({ listedTrips, facts }).map((row) => row.fact);
  expect(facted[0]).toBe("Southern stingrays seen on recent dives");
  expect(facted[1]).toBe("Nurse sharks seen on recent dives");
  expect(facted[2]).toBe("Southern stingrays seen on recent dives");
});
