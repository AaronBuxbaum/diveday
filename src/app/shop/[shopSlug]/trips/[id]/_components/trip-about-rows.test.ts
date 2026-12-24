import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { courses, diveSites, tripsWithDeleted } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { listBoats } from "@/features/crew-and-boats/boats/store";
import { listTripLenses } from "@/features/trips/trip-lenses";
import { getTripOverview } from "@/features/trips/trip-overview";
import { staffTranslator } from "@/i18n/staff-messages";
import type { CoursePricing } from "@/lib/training/courses";
import { fileScopedShopContext } from "@/test/db";
import { tripAboutRows } from "./trip-about-rows";

const ctx = fileScopedShopContext();
const t = staffTranslator("en-US");

async function rowsFor(
  tripNotice?: Parameters<typeof tripAboutRows>[0]["tripNotice"],
  canConfigure?: boolean,
  held?: Parameters<typeof tripAboutRows>[0]["held"],
  pricing?: { priceCents: number | null; course: CoursePricing | null },
  detailsEditable = true,
  subjectTripId?: string,
  admissionCourse?: { minimumCertificationLevel: "rescue" | null; minimumAge: number | null },
  given: {
    trip?: Partial<Parameters<typeof tripAboutRows>[0]["overview"]["trip"]>;
    liveBoatClashes?: Parameters<typeof tripAboutRows>[0]["liveBoatClashes"];
  } = {},
) {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = subjectTripId
    ? { id: subjectTripId }
    : trips.find((trip) => trip.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("demo staff missing");
  const overview = await getTripOverview(db, {
    shop,
    tripId: reef.id,
    actorPersonId: staff.person.id,
  });
  if (!overview) throw new Error("overview missing");
  if (pricing) {
    const [course] = await db.select().from(courses).limit(1);
    if (!course) throw new Error("demo course missing");
    overview.trip = {
      ...overview.trip,
      priceCents: pricing.priceCents,
      course: pricing.course ? { ...course, ...pricing.course, ...admissionCourse } : null,
    };
  }
  overview.trip = { ...overview.trip, ...given.trip };
  return tripAboutRows({
    overview: { ...overview, canConfigure: canConfigure ?? overview.canConfigure },
    liveBoatClashes: given.liveBoatClashes ?? [],
    shop: shop,
    shopSlug: shop.slug,
    tripId: reef.id,
    locale: "en-US",
    t,
    tripNotice,
    detailsEditable,
    held,
    shopBoats: await listBoats(db, shop.id),
    shopLenses: await listTripLenses(db, shop.id),
    automatedForecast: Promise.resolve(null),
    tideLines: Promise.resolve([]),
  });
}

describe("tripAboutRows (in-memory PGlite)", () => {
  it("lays the departure flat in its rows' order", async () => {
    const rows = await rowsFor();
    const ids = rows.map((row) => row.id);
    expect(ids).toEqual([
      "timing",
      "meeting",
      "boat",
      "about-crew",
      "plan",
      "details",
      "seats",
      "requirements",
      "conditions",
      "participant-terms",
      "departure-details",
    ]);
  });

  it.each(["timing", "meeting"])(
    "keeps a %s hold on its editor after the flash notice is cleared",
    async (section) => {
      const held = { id: "b0707cc2-aa54-4c28-b352-d29444f9478a", section };
      const rows = await rowsFor(undefined, true, held);
      expect(rows.find((row) => row.id === section)?.editor).toMatchObject({
        props: { held: held.id, section },
      });
      const other = section === "timing" ? "meeting" : "timing";
      expect(rows.find((row) => row.id === other)?.editor).toMatchObject({
        props: { held: undefined, section: other },
      });
    },
  );

  it.each([
    { label: "ordinary fare", priceCents: 9500, course: null, quote: "$95" },
    { label: "ordinary unpriced", priceCents: null, course: null, quote: null },
    {
      label: "priced course overrides departure",
      priceCents: 42500,
      course: { title: "Course", priceCents: 50000, eLearningPriceCents: 11500 },
      quote: "$615",
    },
    {
      label: "priced course with unpriced departure",
      priceCents: null,
      course: { title: "Course", priceCents: 50000, eLearningPriceCents: 11500 },
      quote: "$615",
    },
    {
      label: "course uses departure fallback plus eLearning",
      priceCents: 42500,
      course: { title: "Course", priceCents: null, eLearningPriceCents: 11500 },
      quote: "$540",
    },
    {
      label: "unpriced course and departure",
      priceCents: null,
      course: { title: "Course", priceCents: null, eLearningPriceCents: null },
      quote: null,
    },
    {
      label: "eLearning alone",
      priceCents: null,
      course: { title: "Course", priceCents: null, eLearningPriceCents: 11500 },
      quote: "$115",
    },
    {
      label: "explicit free course",
      priceCents: 42500,
      course: { title: "Course", priceCents: 0, eLearningPriceCents: null },
      quote: "$0",
    },
  ])(
    "quotes $label in Price without changing its stored editor price",
    async ({ quote, ...pricing }) => {
      const rows = await rowsFor(undefined, true, undefined, pricing);
      const booking = rows.find((row) => row.id === "details");
      // The price stands alone in its row; the seats are the next row (review nit 13).
      const lead = quote === null ? t("trips.details.summaryNoPrice") : quote;
      expect(renderToStaticMarkup(booking?.value).startsWith(lead)).toBe(true);
      expect(renderToStaticMarkup(booking?.value)).not.toContain("booked");
      expect(rows.find((row) => row.id === "seats")?.value).toBeTruthy();
      expect(booking?.editor).toMatchObject({
        props: { context: { trip: { priceCents: pricing.priceCents } } },
      });
    },
  );

  it("reads the crew's conditions with the water temperature and a round visibility", async () => {
    // Fourth review, item 54: the seeded 27 °C never showed on the line, the
    // afternoon boat read "A calm morning", and 18 m read as an odd 59 ft.
    const rows = await rowsFor();
    const conditions = String(rows.find((row) => row.id === "conditions")?.value);
    expect(conditions).toContain("Water 81 °F");
    expect(conditions).toContain("60 ft visibility");
    expect(conditions).not.toContain("morning");
  });

  it("summarises the plan by its sites and says who can book", async () => {
    const rows = await rowsFor();
    const plan = rows.find((row) => row.id === "plan");
    expect(String(plan?.value)).toContain("Molasses");
    const who = rows.find((row) => row.id === "requirements");
    expect(typeof who?.value).toBe("string");
    expect(who?.value).not.toBe("");
    expect(String(who?.value)).toContain("Open Water");
  });

  it("says where the boat meets, the shop's own door when the departure names none", async () => {
    // UX review 2026-10-13, item 18: the meeting point lived only inside the
    // plan's editor, so the crew knew less than the diver about the dock.
    const rows = await rowsFor();
    const meeting = rows.find((row) => row.id === "meeting");
    expect(meeting?.label).toBe("Meet");
    expect(String(meeting?.value)).toContain(ctx.shop.name);
    expect(meeting?.editor).toMatchObject({ props: { section: "meeting" } });
  });

  it("scopes each configuration editor to its saved subject and respects configuration permission", async () => {
    const subjects = [
      ["plan", "plan"],
      ["meeting", "meeting"],
      ["timing", "timing"],
      ["details", "booking"],
      ["departure-details", "departure"],
    ];
    const configured = await rowsFor();
    for (const [id, section] of subjects) {
      expect(configured.find((row) => row.id === id)?.editor).toMatchObject({
        props: { section },
      });
    }

    const readOnly = await rowsFor(undefined, false);
    for (const [id] of subjects) {
      expect(readOnly.find((row) => row.id === id)?.editor).toBeUndefined();
      expect(readOnly.find((row) => row.id === id)?.value).toEqual(
        configured.find((row) => row.id === id)?.value,
      );
    }
    expect(readOnly.find((row) => row.id === "requirements")?.editor).toBeUndefined();
    expect(readOnly.find((row) => row.id === "requirements")?.value).toEqual(
      configured.find((row) => row.id === "requirements")?.value,
    );
    expect(readOnly.find((row) => row.id === "conditions")?.editor).toBeDefined();
  });

  it("says View, not Edit, on a course's frozen admission rules", async () => {
    // A course session takes the course rule; its row opens
    // read-only text, so the word on the control says so (layer E bug).
    const rows = await rowsFor(undefined, true, undefined, {
      priceCents: null,
      course: { title: "Course", priceCents: null, eLearningPriceCents: null },
    });
    expect(rows.find((row) => row.id === "requirements")?.editLabel).toBe("View");
    const fun = await rowsFor();
    expect(fun.find((row) => row.id === "requirements")?.editLabel).toBeUndefined();
  });

  it("shows the live course rule in Who can book, not the trip snapshot", async () => {
    const rows = await rowsFor(
      undefined,
      true,
      undefined,
      {
        priceCents: null,
        course: { title: "Course", priceCents: null, eLearningPriceCents: null },
      },
      true,
      undefined,
      { minimumCertificationLevel: "rescue", minimumAge: 15 },
    );
    expect(rows.find((row) => row.id === "requirements")?.value).toContain("Verified Rescue Diver");
    expect(rows.find((row) => row.id === "requirements")?.value).toContain("Minimum age 15");
  });

  it("opens the row its own form reported back to", async () => {
    const closed = await rowsFor();
    expect(closed.find((row) => row.id === "conditions")?.editorOpen).toBe(false);
    const open = await rowsFor({ form: "conditions", tone: "danger", text: "No." });
    expect(open.find((row) => row.id === "conditions")?.editorOpen).toBe(true);
  });

  /**
   * Domain review F8: closing the snorkeler seats does not take the booked
   * snorkeler (`seed/mixed-boat.ts`) off the reef boat, so the line still says
   * every planned site is marked not good for snorkeling.
   */
  it("warns about a booked snorkeler over unsuitable sites, seats closed", async () => {
    const { db, shop } = ctx;
    const reef = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find((trip) =>
      trip.title.startsWith("Two-Tank Reef — Molasses"),
    );
    if (!reef) throw new Error("demo reef trip missing");
    await db.update(diveSites).set({ snorkelSuitable: false }).where(eq(diveSites.shopId, shop.id));
    await db
      .update(tripsWithDeleted)
      .set({ snorkelerPriceCents: null })
      .where(eq(tripsWithDeleted.id, reef.id));
    const terms = (await rowsFor()).find((row) => row.id === "participant-terms");
    expect(renderToStaticMarkup(terms?.value)).toContain(
      "A snorkeler is booked, but every planned site is marked not good for snorkeling.",
    );
  });
});

it("keeps the plan read-only while separating truthful crew correction after final Home", async () => {
  const rows = await rowsFor(undefined, true, undefined, undefined, false);
  expect(rows.filter((row) => row.id !== "about-crew").some((row) => row.editor)).toBe(false);
  expect(rows.find((row) => row.id === "about-crew")).toMatchObject({
    editLabel: t("trips.about.correctCrewRecord"),
    editor: expect.anything(),
  });
  expect(rows.find((row) => row.id === "conditions")?.value).toBeTruthy();
});

describe("what a departure row says about its own trip", () => {
  const given = (facts: Parameters<typeof rowsFor>[7]) =>
    rowsFor(undefined, undefined, undefined, undefined, true, undefined, undefined, facts);
  const shownFor = (rows: Awaited<ReturnType<typeof rowsFor>>, id: string) =>
    renderToStaticMarkup(rows.find((row) => row.id === id)?.value);

  it("puts a hull booked twice on the boat's row, with the way to the other departure", async () => {
    const boat = shownFor(
      await given({
        liveBoatClashes: [
          {
            boatId: "boat-1",
            boatName: "Mantis",
            otherTripId: "other-trip",
            otherTitle: "Night dive",
            otherStartsAt: new Date("2026-08-28T22:00:00Z"),
            otherEndsAt: new Date("2026-08-29T01:00:00Z"),
          },
        ],
      }),
      "boat",
    );
    expect(boat).toContain(`/shop/${ctx.shop.slug}/trips/other-trip`);
    expect(boat).toContain("Night dive");
  });

  it("says the hold before anything the crew published", async () => {
    const facts = { conditionsSummary: "Easy drift", surfaceConditions: null };
    expect(
      shownFor(await given({ trip: { ...facts, conditionsHold: false } }), "conditions"),
    ).toContain("Easy drift");
    expect(shownFor(await given({ trip: { ...facts, conditionsHold: true } }), "conditions")).toBe(
      renderToStaticMarkup(t("trips.conditions.holdOnSummary")),
    );
  });

  it("lists the booking terms under the price, marking the shop's own defaults", async () => {
    const price = shownFor(
      await given({
        trip: {
          depositCents: 2500,
          cancellationWindowHours: 48,
          minimumBookings: 4,
          shopDefaultFields: ["cancellationWindowHours"],
        },
      }),
      "details",
    );
    expect(price).toContain(
      renderToStaticMarkup(
        [
          t("trips.about.deposit", { amount: "$25.00" }),
          `${t("trips.about.freeCancel", { hours: 48 })} (${t("settings.tripDefaults.source")})`,
          t("trips.about.minimumToRun", { count: 4 }),
        ].join(" · "),
      ),
    );
  });
});
