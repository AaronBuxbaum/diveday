// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { aTrip } from "@/test/trip";
import { DetailsSection, type DetailsSectionContext } from "./DetailsSection";
import type { Trip } from "./types";

afterEach(cleanup);

/** Only the fields this form reads. */
const trip = aTrip({
  id: "trip-1",
  title: "Two-Tank Reef",
  description: null,
  capacity: 12,
  priceCents: 12000,
  depositCents: null,
  cancellationWindowHours: null,
  minimumBookings: null,
  minimumDecisionHours: null,
  meetingPointLabel: null,
  meetingPointAddress: null,
  arrivalLandmark: null,
  arrivalLookFor: null,
  arrivalFirstInteraction: null,
  arrivalParkingNote: null,
  arrivalTransitNote: null,
  arrivalPhotoUrl: "/dive-sites/molasses-dock.jpg",
  plannedDives: 2,
  diveMode: "boat",
  boatId: null,
  lensId: null,
  courseId: null,
  isPrivate: false,
  selfGuided: false,
});

const staff = staffTranslator("en-US");

const wall = { year: 2026, month: 10, day: 3, hour: 8, minute: 0 };

function renderDetails(
  days: {
    dayCount: number;
    laterDates: string[];
    laterHours?: { start: string; end: string }[];
  } = {
    dayCount: 1,
    laterDates: [],
  },
  shown: Trip = trip,
  flySafeTold?: number,
) {
  return render(
    (["plan", "meeting", "timing", "booking", "boat", "departure"] as const).map((section) => (
      <DetailsSection
        key={section}
        section={section}
        context={{
          action: () => {},
          trip: shown,
          diveSiteList: [],
          tripDiveList: [],
          startWall: wall,
          laterHours: days.laterHours ?? [],
          endWall: { ...wall, hour: 12 },
          ...days,
          locale: "en-US",
          timeZone: "America/New_York",
          currency: "USD",
          boats: [],
          lenses: [],
          hasBoatDiving: true,
          hasShoreDiving: false,
          hasPoolDiving: false,
          rentalItems: [],
          ...(flySafeTold === undefined ? {} : { flySafeTold }),
        }}
      />
    )),
  );
}

/**
 * The arrival photo is the sixth field of the arrival fieldset's two-column grid, so from `sm` up
 * it is a half column.
 */
describe("DetailsSection — the stored arrival photo", () => {
  it("takes its half column rather than a third of it", () => {
    const { container } = renderDetails();

    const box = container.querySelector<HTMLInputElement>('input[name="removeArrivalPhoto"]');
    expect(box).not.toBeNull();
    const wrapper = box?.closest("label")?.parentElement;
    expect(wrapper).not.toHaveClass("grid");
    expect(wrapper?.className).not.toMatch(/grid-cols/);
    // Why: the field it sits in is one cell of a two-column grid.
    expect(wrapper?.closest('[class*="grid-cols"]')).toHaveClass("sm:grid-cols-2");
  });
});

/**
 * **A departure's days may skip days and keep their own hours**: Today and the roll call read the
 * meeting days, so the edit form offers a date and hours per later day, seeded from the stored
 * days.
 */
describe("a departure that meets on several days", () => {
  it("shows each later day's stored date and hours", async () => {
    renderDetails({
      dayCount: 2,
      laterDates: ["2026-10-17"],
      laterHours: [{ start: "18:00", end: "21:00" }],
    });
    expect(instance(await screen.findByLabelText("Day 2"), HTMLInputElement).value).toBe(
      "2026-10-17",
    );
    expect(instance(screen.getByLabelText("Day 2 departs"), HTMLInputElement).value).toBe("18:00");
    expect(instance(screen.getByLabelText("Day 2 returns"), HTMLInputElement).value).toBe("21:00");
  });
});

/**
 * A priced course holds the session's price: checkout charges the course fee plus its eLearning
 * fee, so an editable box here set a number nobody is charged.
 */
describe("a session of a priced course", () => {
  it("states the course's price without submitting a separate session price", () => {
    const session = aTrip({
      ...trip,
      courseId: "course-1",
      course: { title: "Open Water", priceCents: 54_900, eLearningPriceCents: 16_000 },
    });
    renderDetails(undefined, session);
    expect(screen.getByText(/^\$709(\.00)? per diver, the course’s price$/)).toBeTruthy();
    expect(document.querySelector('input[name="priceDollars"]')).toBeNull();
  });

  it("keeps the price box for a course with no price of its own", () => {
    const session = aTrip({
      ...trip,
      courseId: "course-1",
      course: { title: "Open Water", priceCents: null, eLearningPriceCents: null },
    });
    renderDetails(undefined, session);
    const price = document.querySelector<HTMLInputElement>('input[name="priceDollars"]');
    expect(price?.type).toBe("number");
  });
});

/**
 * **Ticking decompression diving tells the staffer who holds a figure**: divers the night-before
 * email told a fly-safe wait are counted beside the box, and the save corrects them.
 */
describe("DetailsSection — the decompression box and the divers told when to fly", () => {
  it("counts the divers told a fly-safe wait beside the box", () => {
    renderDetails(undefined, trip, 3);
    expect(
      screen.getByText(
        "3 divers were emailed a time they could fly. Saving with this ticked sends each one a correction.",
      ),
    ).toBeTruthy();
  });

  it("says one diver in the singular, and nothing when nobody was told", () => {
    renderDetails(undefined, trip, 1);
    expect(screen.getByText(/^1 diver was emailed a time they could fly\./)).toBeTruthy();
    cleanup();
    renderDetails(undefined, trip, 0);
    expect(screen.queryByText(/emailed a time they could fly/)).toBeNull();
  });
});

describe("each departure editor saves one object", () => {
  it("gives every section its own Save and keeps fields on that form", () => {
    const { container } = renderDetails();
    const formFor = (name: string) => container.querySelector(`[name="${name}"]`)?.closest("form");
    const plan = formFor("plannedDives");
    expect(plan).not.toBeNull();
    expect(plan?.querySelector('[name="date"]')).toBeNull();
    expect(formFor("date")).not.toBe(plan);
    expect(formFor("capacity")).not.toBe(plan);
    expect(formFor("meetingPointLabel")).not.toBe(plan);
    expect(formFor("title")).not.toBe(plan);
    expect(formFor("boatId")).not.toBe(plan);
    expect(container.querySelectorAll("form")).toHaveLength(6);
    for (const form of container.querySelectorAll("form"))
      expect(form.querySelectorAll('button[type="submit"]')).toHaveLength(1);
    // The selected site stays visible, while fields remain submittable in a closed disclosure.
    const site = plan?.querySelector('[name="dive-1-siteId"]');
    const description = plan?.querySelector('[name="dive-1-description"]');
    expect(site?.closest("details")).toBeNull();
    expect(description?.closest("details")).not.toHaveAttribute("open");
    expect(description).not.toBeDisabled();
  });
});

describe("the choices a shop's own setup adds", () => {
  const drawn = (section: "boat" | "departure" | "plan", over: Partial<DetailsSectionContext>) =>
    render(
      <DetailsSection
        section={section}
        context={{
          action: () => {},
          trip,
          diveSiteList: [],
          tripDiveList: [],
          startWall: wall,
          endWall: { ...wall, hour: 12 },
          dayCount: 1,
          laterDates: [],
          laterHours: [],
          locale: "en-US",
          timeZone: "America/New_York",
          currency: "USD",
          boats: [],
          lenses: [],
          hasBoatDiving: true,
          hasShoreDiving: false,
          hasPoolDiving: false,
          rentalItems: [],
          ...over,
        }}
      />,
    ).container;
  const options = (container: HTMLElement, name: string) =>
    [...container.querySelectorAll(`select[name="${name}"] option`)].map((o) => o.textContent);

  it("offers only the kinds of diving the shop runs, and no choice of one", () => {
    expect(options(drawn("boat", {}), "diveMode")).toEqual([]);
    cleanup();
    expect(options(drawn("boat", { hasPoolDiving: true }), "diveMode")).toEqual([
      staff("boats.modeBoat"),
      staff("boats.modePool"),
    ]);
  });

  it("lists the fleet for a boat-diving shop, and self-guided on a dive but not a course", () => {
    const boats = [{ id: "b1", name: "Mantis", capacity: 12 }];
    const open = drawn("boat", { boats });
    expect(options(open, "boatId")).toContain("Mantis");
    expect(open.querySelector('[name="selfGuided"]')).not.toBeNull();
    cleanup();
    const course = drawn("boat", {
      boats,
      hasBoatDiving: false,
      trip: aTrip({ ...trip, courseId: "course-1" }),
    });
    expect(options(course, "boatId")).toEqual([]);
    expect(course.querySelector('[name="selfGuided"]')).toBeNull();
  });

  it("offers the shop's own words for the day, and a wetsuit thickness when it rents them", () => {
    expect(options(drawn("departure", {}), "lensId")).toEqual([]);
    cleanup();
    const lenses = [{ id: "l1", name: "Reef morning" }];
    expect(options(drawn("departure", { lenses }), "lensId")).toContain("Reef morning");
    cleanup();
    expect(drawn("plan", {}).querySelector('[name="wetsuitThicknessMm"]')).toBeNull();
    cleanup();
    expect(
      drawn("plan", { rentalItems: ["wetsuit"] }).querySelector('[name="wetsuitThicknessMm"]'),
    ).not.toBeNull();
  });
});
