import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import {
  bookASeatAndOpenThread,
  choosePartySize,
  daysFromNow,
  e2eNow,
  publicTripUrl,
} from "./helpers";
import { openTripFromBoard } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

signedInAsOwner();

const diver = diverTranslator("en-US");

for (const [device, viewport] of [
  ["desktop", { width: 1258, height: 735 }],
  ["phone", { width: 390, height: 844 }],
] as const) {
  test.describe(`scrolled wait-list confirmation on ${device}`, () => {
    test.use({ viewport, isMobile: device === "phone", hasTouch: device === "phone" });

    test("reveals and announces a persisted party, including a repeated join", async ({
      page,
    }, testInfo) => {
      // Two submissions, a reload, and staff verification cross six routes.
      test.setTimeout(45_000);
      await page.goto("/s/blue-mantis");
      await page.getByRole("link", { name: "Wreck Trip — Spiegel Grove" }).click();
      await expect(page.getByRole("heading", { name: diver("booking.fullHeading") })).toBeVisible();
      const publicUrl = page.url().split(/[?#]/)[0];
      const heading = page.getByRole("heading", {
        name: diver("booking.waitlistConfirmedHeading", { name: "Astra" }),
      });
      const confirmation = page.getByRole("status").filter({ has: heading });
      let confirmationUrl = "";

      // diveday:allow-e2e-hygiene retry-loop: each submission must pass; the second verifies idempotence, never retries a failure.
      for (const attempt of ["first", "repeat"]) {
        if (attempt === "repeat") await page.goto(publicUrl);
        await choosePartySize(page, 2);
        if (device === "phone") {
          await expect(
            page.getByRole("link", { name: diver("booking.waitlistHeading"), exact: true }),
          ).toBeVisible();
        }
        await page.getByRole("textbox", { name: "Name", exact: true }).fill("Astra Waitlist");
        await page
          .getByRole("textbox", { name: "Email", exact: true })
          .fill(`astra-${device}@example.com`);
        const submit = page.getByRole("button", {
          name: diver("booking.waitlistHeading"),
          exact: true,
        });
        await submit.evaluate((button) =>
          button.scrollIntoView({ block: "end", behavior: "instant" }),
        );
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        await submit.click();
        await page.waitForURL(/\?interest=/);
        await expect(heading).toBeInViewport({ ratio: 1 });
        await expect(heading).toBeFocused();
        await expect(confirmation).toContainText(diver("booking.waitlistConfirmedBody"));
        await expect(confirmation).toBeInViewport({ ratio: 1 });
        await expect(
          page.getByRole("link", { name: diver("booking.waitlistHeading"), exact: true }),
        ).toHaveCount(0);
        if (attempt === "first") {
          confirmationUrl = page.url();
          const screenshot = testInfo.outputPath(`waitlist-${device}-scrolled-confirmation.png`);
          await page.screenshot({ path: screenshot });
          await testInfo.attach(`waitlist-${device}-scrolled-confirmation`, {
            path: screenshot,
            contentType: "image/png",
          });
          await page.reload();
          await expect(heading).toBeInViewport({ ratio: 1 });
        } else {
          expect(page.url()).toBe(confirmationUrl);
        }
      }

      await page.goto(`${publicUrl.replace("/s/", "/shop/")}?phase=filling`);
      const whoWantsIn = page.locator("#who-wants-in");
      await expect(whoWantsIn).toBeVisible();
      await expect(page.getByText("Astra Waitlist", { exact: true })).toHaveCount(1);
      // The innermost row: the card's groups are list items too.
      const savedParty = whoWantsIn
        .locator("li")
        .filter({ has: page.getByText("Astra Waitlist", { exact: true }) })
        .last();
      await expect(savedParty).toContainText("Party of 2");
    });
  });
}

/**
 * **The thread between departures** (fourth UX review, items 31, 34 and 35).
 * A weekly run says it runs and when it sails next; once one date fills, the
 * full page offers the run's next date first, a party of two waits as one
 * lead, and the desk sees the party's size and the door that carries the wait
 * list to another date.
 */
test("a full date in a weekly run points at the next one, and a party waits whole", async ({
  page,
}) => {
  // Schedules a run, two public bookings, a wait-list join and the roster: the
  // aggregate sequential-navigation cost, as in trip-series.spec.ts.
  test.setTimeout(45_000);
  const title = `Run Party ${e2eNow().getTime()}`;
  await page.goto("/shop/blue-mantis/schedule/board?add=full");
  await page.getByLabel(staff("schedule.builder.whatIsIt")).fill(title);
  await page.getByLabel(staff("schedule.builder.date")).fill(daysFromNow(4));
  await page.getByLabel(staff("schedule.builder.departs")).fill("08:00");
  await page.getByLabel(staff("schedule.builder.returns")).fill("11:00");
  await page.getByLabel(staff("schedule.builder.seats")).fill("2");
  await page.getByLabel(staff("schedule.builder.howOftenLabel")).selectOption("1");
  await page.getByRole("button", { name: staff("schedule.builder.putOnBoard") }).click();
  await expect(page.getByRole("status")).toContainText(title);

  await page.goto("/shop/blue-mantis/schedule/board");
  await openTripFromBoard(page, title);
  const staffUrl = page.url().split(/[?#]/)[0] ?? page.url();
  const publicUrl = publicTripUrl(staffUrl);

  // Item 35: the departure's header says it is one of a run.
  await page.goto(publicUrl);
  await expect(page.getByText(/^Runs every \w+day · next /)).toBeVisible();

  // Fill it: two divers, one seat each.
  await bookASeatAndOpenThread(page, "Rhea Lind");
  await page.goto(publicUrl);
  await bookASeatAndOpenThread(page, "Tomas Berg");

  // Item 31: the full page offers the run's next date first.
  await page.goto(publicUrl);
  await expect(page.getByRole("heading", { name: diver("booking.fullHeading") })).toBeVisible();
  // The alternative is the run's own next date, linked by its title.
  const nextDate = page.getByRole("listitem").filter({ hasText: /Next date with room, / });
  await expect(nextDate.getByRole("link", { name: title })).toBeVisible();

  // Item 34: a party of two joins as one lead, asking for two seats.
  await choosePartySize(page, 2);
  await page.getByLabel("Name").fill("Ines Moreau");
  await page.getByLabel("Email").fill(`party-${e2eNow().getTime()}@example.com`);
  await page.getByRole("button", { name: diver("booking.waitlistHeading") }).click();
  await expect(page.getByRole("heading", { name: /You’re on the wait list, Ines/ })).toBeVisible();

  await page.goto(staffUrl);
  await expect(page.locator("#who-wants-in")).toBeVisible();
  await expect(page.getByText("Party of 2")).toBeVisible();
  // The full boat's wait list can be carried to another date of the run.
  await expect(
    page.getByRole("button", { name: staff("trips.guests.carryWaitlist") }),
  ).toBeVisible();
});
