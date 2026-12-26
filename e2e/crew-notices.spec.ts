import type { APIRequestContext } from "@playwright/test";
import { z } from "zod";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow } from "./helpers";
import { createTrip, openTripAbout, tripPathByTitle } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

signedInAsOwner();

const SHOP = "blue-mantis";
const CREW = "Marcus Webb";

const previewAnswer = z.looseObject({
  pending: z.number(),
  notification: z
    .object({
      kind: z.string(),
      changes: z.array(z.looseObject({ change: z.string(), tripTitle: z.string() })),
    })
    .nullable(),
});

/** What the hourly pass would tell this person right now, sending nothing. */
async function preview(request: APIRequestContext, personName: string) {
  const response = await request.post("/api/test/crew-notices", {
    data: { shopSlug: SHOP, personName },
  });
  expect(response.ok()).toBe(true);
  return previewAnswer.parse(await response.json());
}

/**
 * **Crew hear about their boats** (ADR 20261009-crew-hear-about-their-boats).
 *
 * The owner puts a crew member on a departure from the departure's own Crew
 * panel, which is the door most crew changes come through. The write path
 * records the news for the crew member, and the message the hourly pass would
 * send names the departure. Taking them off again before the pass runs leaves
 * nothing to say about it.
 */
test.describe("a crew member put on a departure", () => {
  test("is owed one line about it, and none once it is undone", async ({ page, request }) => {
    const title = `Crew news ${e2eNow().getTime()}`;
    await createTrip(page, {
      title,
      date: daysFromNow(5),
      departsAt: "14:00",
      returnsAt: "16:00",
    });

    // Straight to the Details tab: landing on Divers made `openTripAbout`
    // load the departure a second time, a server render this test's 15s
    // budget could not spare on a loaded machine.
    await page.goto(`${await tripPathByTitle(page, SHOP, title)}?view=edit`);
    await openTripAbout(page);
    await expect(page.getByLabel(staff("trips.crew.assignLabel"))).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByLabel(staff("trips.crew.assignLabel")).selectOption({ label: CREW });
    await expect(page.getByRole("button", { name: `Unassign ${CREW}` })).toBeVisible();

    const owed = await preview(request, CREW);
    expect(owed.notification?.kind).toBe("crew_schedule_change");
    expect(owed.notification?.changes).toContainEqual(
      expect.objectContaining({
        change: "assigned",
        tripTitle: title,
        startsAt: expect.any(String),
        tripUrl: expect.stringContaining("/trips/"),
      }),
    );

    await page.getByRole("button", { name: `Unassign ${CREW}` }).click();
    await expect(page.getByLabel(staff("trips.crew.assignLabel"))).toBeVisible();
    await expect(page.getByRole("button", { name: `Unassign ${CREW}` })).toHaveCount(0);

    // On, then off, before it settled: the same departure is no longer news.
    const undone = await preview(request, CREW);
    expect(undone.pending).toBeGreaterThan(owed.pending);
    expect(
      (undone.notification?.changes ?? []).filter((change) => change.tripTitle === title),
    ).toEqual([]);
  });
});
