import { describe, expect, it, vi } from "vitest";
import { aDiveSite, aTripDive } from "@/test/dive-briefing";
import { t } from "./diver-roll-call-test-fixtures";
import { seenGroupView } from "./seen-group-view";

vi.mock("../actions", () => ({
  recordSightingAction: { bind: (_: unknown, context: unknown) => ({ record: context }) },
  deleteSightingAction: { bind: (_: unknown, context: unknown) => ({ delete: context }) },
}));

const reef = { id: "site-reef", name: "Molasses Reef" };
const wreck = { id: "site-wreck", name: "Spiegel Grove" };
const catalogSpecies: Parameters<typeof seenGroupView>[0]["catalogSpecies"] = [
  { slug: "blue-chromis", name: "Blue chromis" },
  { slug: "barred-hamlet", name: "Barred hamlet" },
];
// Before the frozen test clock: the boat has left.
const sailed = new Date("2026-07-21T11:00:00.000Z");

type LoggedSighting = Parameters<typeof seenGroupView>[0]["loggedSightings"][number];

const sighting = (overrides: Partial<LoggedSighting>): LoggedSighting => ({
  id: "sighting-1",
  diveSiteId: reef.id,
  diveSiteName: reef.name,
  speciesSlug: "blue-chromis",
  customName: null,
  count: 1,
  recordedAt: sailed,
  ...overrides,
});

function view(overrides: Partial<Parameters<typeof seenGroupView>[0]> = {}) {
  return seenGroupView({
    checkpoint: "after_dive_1",
    actionContext: { tripId: "trip-1", checkpoint: "after_dive_1" },
    departureStartsAt: sailed,
    executedDives: [],
    plannedDives: [{ dive: aTripDive({ diveSiteId: reef.id }), diveSite: aDiveSite(reef) }],
    loggedSightings: [
      sighting({ diveSiteId: reef.id, speciesSlug: "blue-chromis", count: 3 }),
      sighting({
        diveSiteId: wreck.id,
        diveSiteName: wreck.name,
        speciesSlug: "barred-hamlet",
        count: 1,
      }),
      sighting({ diveSiteId: reef.id, speciesSlug: "a-species-diveday-retired", count: 1 }),
    ],
    shopPickedSpecies: [],
    catalogSpecies,
    speciesBySite: {},
    t,
    ...overrides,
  });
}

describe("seenGroupView", () => {
  it("offers the whole catalog without AI and preserves custom tallies without preset chips", () => {
    const seen = view({
      loggedSightings: [
        sighting({
          diveSiteId: reef.id,
          speciesSlug: "custom:test",
          customName: "Seahome",
          count: 2,
        }),
      ],
    });
    expect(seen?.autocomplete.species).toEqual(catalogSpecies);
    expect(seen?.tallies[0]).toMatchObject({ name: "Seahome", count: 2 });
    expect(seen?.chips.some((chip) => chip.name === "Seahome")).toBe(false);
  });
  it("attaches the taps to the planned reef, with that reef's tallies only", () => {
    const seen = view();
    expect(seen?.copy.consequence).toBe(t("manifest.seen.consequence", { site: reef.name }));
    expect(seen?.tallies.map((tally) => [tally.slug, tally.count])).toEqual([["blue-chromis", 3]]);
    expect(seen?.recordAction).toEqual({
      record: expect.objectContaining({ diveSiteId: reef.id }),
    });
  });

  it("lets a recorded unknown site win over the plan, and says nothing", () => {
    expect(view({ executedDives: [{ executed: { diveNumber: 1 }, actualSite: null }] })).toBeNull();
  });

  it("is nothing at the dock and nothing on a boat that has not left", () => {
    expect(view({ checkpoint: "departure" })).toBeNull();
    expect(view({ departureStartsAt: new Date("2026-07-22T11:00:00.000Z") })).toBeNull();
  });

  it("is nothing while the shop has sightings switched off on Features", () => {
    expect(view()).not.toBeNull();
    expect(view({ sightingsOn: false })).toBeNull();
  });
});
