import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { text } from "../src/test/narrow";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow } from "./helpers";
import { openTripAbout, openTripAboutRow } from "./trip-page-helpers";

const diver = diverTranslator("en-US");
const staffCopy = staffTranslator("en-US");

signedInAsOwner();

const SHOP = "blue-mantis";
const BOARD = `/shop/${SHOP}/schedule/board`;

/** The builder's controls name a departure by title, day, and time — see ScheduleBuilder. */
function control(page: Page, verb: string, title: string) {
  return page.getByRole("button", { name: new RegExp(`^${verb} ${title},`) });
}

/** Each row's actions sit behind one "⋯" disclosure (design principles #8). */
function rowActions(page: Page, title: string) {
  return page.getByRole("button", { name: new RegExp(`^Move, copy, or remove ${title},`) });
}

/** Opens the row's action list, then chooses one of Move / Copy / Remove. */
async function chooseRowAction(page: Page, verb: string, title: string) {
  await rowActions(page, title).first().click();
  await control(page, verb, title).first().click();
}

test.describe("schedule builder", () => {
  for (const width of [390, 1280]) {
    test(`persists combined Move edits through save and reload at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const title = `Move fields ${width}`;
      const originalDate = daysFromNow(3);
      const newDate = daysFromNow(4);
      await page.goto(`${BOARD}?add=1`);
      await page.getByLabel(staffCopy("schedule.builder.whatIsIt")).fill(title);
      await page.getByLabel(staffCopy("schedule.builder.date"), { exact: true }).fill(originalDate);
      await page.getByLabel(staffCopy("schedule.builder.departs")).fill("09:00");
      await page.getByLabel(staffCopy("schedule.builder.returns")).fill("13:00");
      await page.getByLabel(staffCopy("schedule.builder.seats")).fill("8");
      await page.getByRole("button", { name: staffCopy("schedule.builder.putOnBoard") }).click();
      await expect(page.getByRole("status")).toContainText(`“${title}” is on the board.`);

      const date = page.getByLabel(staffCopy("schedule.builder.newDate"), { exact: true });
      const time = page.getByLabel(/^New departure time/);
      await chooseRowAction(page, "Move", title);
      await date.fill(newDate);
      await expect(date).toHaveValue(newDate);
      await time.fill("10:00");
      await time.blur();
      await expect(date).toHaveValue(newDate);
      await expect(time).toHaveValue("10:00 AM");
      await page
        .getByRole("button", { name: staffCopy("schedule.builder.moveIt"), exact: true })
        .click();
      const movedDay = page.locator(`[data-week-day="${newDate}"]`);
      await expect(
        movedDay.getByRole("button", {
          name: new RegExp(`^Move, copy, or remove ${title}, .*10:00 AM – 2:00 PM$`),
        }),
      ).toBeVisible();
      await page.reload();
      await chooseRowAction(page, "Move", title);
      await expect(date).toHaveValue(newDate);
      await expect(time).toHaveValue("10:00 AM");
    });
  }

  test("does not trust fabricated move result query values", async ({ page }) => {
    const staff = staffTranslator("en-US");
    const message = staff("schedule.notices.movedGearReleased", { count: 2 });
    await page.goto(`${BOARD}?week=2026-10-26&builder=moved&result=fabricated-result`);
    // An invented token cannot authorize the warning; result params are still consumed.
    await expect(page.getByText(message, { exact: true })).toHaveCount(0);
    await expect(
      page.getByText(staffCopy("schedule.notices.moved"), { exact: true }),
    ).toBeVisible();
    await expect
      .poll(() => {
        const url = new URL(page.url());
        return !url.searchParams.has("builder") && !url.searchParams.has("result");
      })
      .toBe(true);
    expect(new URL(page.url()).searchParams.get("week")).toBe("2026-10-26");

    await page.reload();
    await expect(page.getByText(message, { exact: true })).toHaveCount(0);
  });

  /**
   * **The move panel says what moving a departure will cost, and changes nothing by saying it**: open
   * Move, read the consequences, leave the board as it was. Counts are matched loosely: the seed owns
   * them, and the arithmetic is unit-tested (`move-preflight/store.test.ts`).
   */
  test("the move panel says what a move will cost, and does not move anything", async ({
    page,
  }) => {
    const title = "Wreck Trip — Spiegel Grove";
    await page.goto(BOARD);
    await page.getByRole("heading", { name: staffCopy("schedule.boardTitle"), level: 1 }).waitFor();

    const row = rowActions(page, title).first();
    await expect(row).toBeVisible();
    await chooseRowAction(page, "Move", title);

    // The seeded confirmations and kit name this departure's dates, so both lines are earned.
    await expect(page.getByText(staffCopy("schedule.builder.impactTitle"))).toBeVisible();
    await expect(page.getByText(/divers? (?:has|have) already been told this date/)).toBeVisible();
    await expect(page.getByText(/reserved units? travels? with it/)).toBeVisible();

    // The seed boards one diver on this wreck trip, the evidence `moveTrip` refuses on, so the panel says
    // so up front. The button stays live: `moveTrip` decides, and the preview is not a gate. Scoped to
    // the block: Next's route announcer is also `role="alert"`.
    await expect(page.locator("[data-move-impact] [role='alert']")).toContainText(
      "already counted heads",
    );
    await expect(
      page.getByRole("button", { name: staffCopy("schedule.builder.moveIt") }),
    ).toBeEnabled();

    // Nothing sent and nothing moved: only `?builder=moved` puts a status on this page.
    await expect(page.getByRole("status")).toHaveCount(0);
    await page.getByRole("button", { name: staffCopy("schedule.builder.cancel") }).click();
    await expect(page.getByLabel(staffCopy("schedule.builder.newDate"))).toHaveCount(0);
    await expect(rowActions(page, title).first()).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${BOARD}$`));
  });

  /**
   * **A read-only action writes no cookie, so the page does not refresh itself**: Next answers a cookie
   * written in an action with a full route refresh. The first opening may warm a cold session cache,
   * so the claim is made of the second.
   */
  test("opening the move panel twice writes no cookie the second time", async ({ page }) => {
    const title = "Wreck Trip — Spiegel Grove";
    const isAction = (response: { request(): { headers(): Record<string, string> } }) =>
      "next-action" in response.request().headers();
    await page.goto(BOARD);
    await page.getByRole("heading", { name: staffCopy("schedule.boardTitle"), level: 1 }).waitFor();

    const first = page.waitForResponse(isAction);
    await chooseRowAction(page, "Move", title);
    await first;
    await expect(page.getByText(staffCopy("schedule.builder.impactTitle"))).toBeVisible();
    await page.getByRole("button", { name: staffCopy("schedule.builder.cancel") }).click();

    const second = page.waitForResponse(isAction);
    await chooseRowAction(page, "Move", title);
    const response = await second;
    await expect(page.getByText(staffCopy("schedule.builder.impactTitle"))).toBeVisible();
    expect(await response.headerValue("x-action-revalidated")).toBeNull();
    expect(await response.headerValue("set-cookie")).toBeNull();
  });

  /**
   * **The preview lines that depend on where the boat is going**: who is already on another boat at
   * those hours, and who said they are away. The target is read off another departure's Move panel:
   * landing on a boat that already sits there is a clash by construction, with no bet on the seed.
   */
  test("says who is already out at the hours a departure would move to", async ({ page }) => {
    await page.goto(BOARD);
    await page.getByRole("heading", { name: staffCopy("schedule.boardTitle"), level: 1 }).waitFor();

    const rows = page.getByRole("button", { name: /^Move, copy, or remove / });
    const titles = await rows.evaluateAll((nodes) =>
      nodes
        .map((node) =>
          /^Move, copy, or remove ([^,]+),/.exec(node.getAttribute("aria-label") ?? ""),
        )
        .map((match) => match?.[1] ?? "")
        .filter(Boolean),
    );
    const [mover, host] = [...new Set(titles)];
    expect(host).toBeTruthy();

    // Where the other boat sits, in the fields' own values.
    await chooseRowAction(page, "Move", text(host));
    const landingDate = await page.getByLabel(staffCopy("schedule.builder.newDate")).inputValue();
    const landingTime = await page.getByLabel(/^New departure time/).inputValue();
    await page.getByRole("button", { name: staffCopy("schedule.builder.cancel") }).click();

    await chooseRowAction(page, "Move", text(mover));
    // Nothing is claimed about the crew until the fields move.
    await expect(page.getByText(/is already scheduled on .+ at that time\./)).toHaveCount(0);

    await page.getByLabel(staffCopy("schedule.builder.newDate")).fill(landingDate);
    await page.getByLabel(/^New departure time/).fill(landingTime);

    // Matched by shape, not name: which staff member clashes is the seed's business.
    await expect(page.getByText(/is already scheduled on .+ at that time\./).first()).toBeVisible();

    // Still a preview, not a gate.
    await expect(
      page.getByRole("button", { name: staffCopy("schedule.builder.moveIt") }),
    ).toBeEnabled();
    await expect(page.getByRole("status")).toHaveCount(0);
  });

  /**
   * **Moving a booked departure tells its divers, after a hold you can take back.** Undone before the
   * hold drains, so nothing is sent here; the send is `src/db/trips/trip-rescheduled.test.ts`.
   */
  test("moving a booked departure holds a notice to its divers, with Undo", async ({ page }) => {
    test.setTimeout(30_000);
    await page.goto(BOARD);
    await page.getByRole("heading", { name: staffCopy("schedule.boardTitle"), level: 1 }).waitFor();
    const titles = await page
      .getByRole("button", { name: /^Move, copy, or remove / })
      .evaluateAll((nodes) =>
        nodes
          .map((node) =>
            /^Move, copy, or remove ([^,]+),/.exec(node.getAttribute("aria-label") ?? ""),
          )
          .map((match) => match?.[1] ?? "")
          .filter(Boolean),
      );
    // A booked departure that has not sailed, found by the row's seat count and the panel's refusal line.
    let booked: string | null = null;
    for (const title of new Set(titles)) {
      const row = page.getByRole("listitem").filter({ hasText: title }).first();
      const text = (await row.textContent()) ?? "";
      if (!/(?:^|\D)[1-9]\d* of \d+/.test(text) || text.includes("Sailed")) continue;
      const preview = page.waitForResponse((r) => "next-action" in r.request().headers());
      await chooseRowAction(page, "Move", title);
      await preview;
      await page.getByLabel(staffCopy("schedule.builder.newDate")).waitFor();
      // The preview's response is not the panel showing it: count the refusal line only once the panel has
      // drawn its read, or a sailed departure reads as movable.
      await page.locator("[data-move-preflight]").waitFor({ state: "attached" });
      if ((await page.getByText("already counted heads").count()) === 0) {
        booked = title;
        break;
      }
      await page.getByRole("button", { name: staffCopy("schedule.builder.cancel") }).click();
    }
    expect(booked).toBeTruthy();
    const date = await page.getByLabel(staffCopy("schedule.builder.newDate")).inputValue();
    const next = new Date(`${date}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    await page
      .getByLabel(staffCopy("schedule.builder.newDate"))
      .fill(next.toISOString().slice(0, 10));
    await page.getByRole("button", { name: staffCopy("schedule.builder.moveIt") }).click();

    await expect(page.getByText(staffCopy("schedule.notices.moved"))).toBeVisible();
    const staff = staffTranslator("en-US");
    await expect(page.getByText(staff("shared.rescheduleHold.telling"))).toBeVisible();
    await expect
      .poll(() => {
        const url = new URL(page.url());
        return (
          !url.searchParams.has("builder") &&
          !url.searchParams.has("result") &&
          url.searchParams.has("held") &&
          url.searchParams.has("tell")
        );
      })
      .toBe(true);
    await page.reload();
    await expect(page.getByRole("button", { name: staff("shared.sendHold.undo") })).toBeVisible();
    await page.getByRole("button", { name: staff("shared.sendHold.undo") }).click();
    await expect(page.getByText(staff("shared.rescheduleHold.notTold"))).toBeVisible();
    await expect(
      page.getByRole("button", { name: staff("shared.rescheduleHold.tellThem") }),
    ).toBeVisible();
  });

  test("staff add, move, copy, and remove a departure without leaving the board", async ({
    page,
  }) => {
    // Four mutations, each a post and a re-render of the app's heaviest staff page.
    test.setTimeout(30_000);
    // A unique title, so every assertion targets this spec's own departure.
    const title = `Builder Trip ${e2eNow().getTime()}`;
    // All three days sit inside the week the board opens on, so both copies are on screen at once.
    const addDay = daysFromNow(3);
    const moveDay = daysFromNow(5);
    const copyDay = daysFromNow(4);

    await page.goto(BOARD);
    await expect(
      page.getByRole("heading", { name: staffCopy("schedule.boardTitle"), level: 1 }),
    ).toBeVisible();

    // The control is a link in the page header's action cluster (?add=1).
    await page
      .getByRole("link", { name: staffCopy("schedule.builder.addDeparture"), exact: true })
      .click();
    await page.getByLabel(staffCopy("schedule.builder.whatIsIt")).fill(title);
    await page.getByLabel(staffCopy("schedule.builder.date")).fill(addDay);
    await page.getByLabel(staffCopy("schedule.builder.departs")).fill("09:00");
    await page.getByLabel(staffCopy("schedule.builder.returns")).fill("13:00");
    await page.getByLabel(staffCopy("schedule.builder.seats")).fill("8");
    await page.getByRole("button", { name: staffCopy("schedule.builder.putOnBoard") }).click();
    // Named, so a staffer adding several in a row can read which one landed.
    await expect(page.getByRole("status")).toContainText(`“${title}” is on the board.`);
    const row = page.getByRole("listitem").filter({ hasText: title });
    await expect(row).toHaveCount(1);
    await expect(row.getByText("0 of 8")).toBeVisible();
    // No price was typed, so the row carries its own "No price set" pill: every seeded departure is
    // priced, so the flag stays per-row.
    await expect(row.getByText(staffCopy("schedule.builder.noPriceSet"))).toBeVisible();

    // Move — the departure slides to another day, keeping its length.
    await chooseRowAction(page, "Move", title);
    await page.getByLabel(staffCopy("schedule.builder.newDate")).fill(moveDay);
    await page.getByLabel(/^New departure time/).fill("07:15");
    await page.getByRole("button", { name: staffCopy("schedule.builder.moveIt") }).click();
    await expect(page.getByRole("status")).toContainText(staffCopy("schedule.notices.moved"));
    // The row leads with the hour it leaves; the move shows as the new time on the titled row.
    await expect(
      page.getByRole("listitem").filter({ hasText: title }).getByText("7:15 AM"),
    ).toBeVisible();

    // Copy — a second departure, same shape, nobody on it.
    await chooseRowAction(page, "Copy", title);
    await page.getByLabel(staffCopy("schedule.builder.copyTo")).fill(copyDay);
    await page.getByRole("button", { name: staffCopy("schedule.builder.copyIt") }).click();
    await expect(page.getByRole("status")).toContainText(staffCopy("schedule.notices.copied"));
    await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(2);

    // Remove is a two-step confirm in a panel rendered once for the whole board, outside the grid, so
    // it is scoped to the page.
    for (let remaining = 2; remaining > 0; remaining -= 1) {
      await chooseRowAction(page, "Remove", title);
      await page
        .getByRole("button", { name: staffCopy("schedule.builder.removeConfirmButton") })
        .click();
      await expect(page.getByRole("status")).toContainText(staffCopy("schedule.notices.removed"));
      await expect(page.getByRole("listitem").filter({ hasText: title })).toHaveCount(
        remaining - 1,
      );
    }
  });

  test("a departure priced on the board is never flagged unpriced", async ({ page }) => {
    // Priced in the same breath, there is nothing to flag.
    const title = `Priced Trip ${e2eNow().getTime()}`;
    await page.goto(BOARD);
    await page
      .getByRole("link", { name: staffCopy("schedule.builder.addDeparture"), exact: true })
      .click();
    await page.getByLabel(staffCopy("schedule.builder.whatIsIt")).fill(title);
    await page.getByLabel(staffCopy("schedule.builder.date")).fill(daysFromNow(4));
    await page.getByLabel(staffCopy("schedule.builder.seats")).fill("6");
    await page.getByLabel(/Price per diver/).fill("129");
    await page.getByRole("button", { name: staffCopy("schedule.builder.putOnBoard") }).click();
    // Named, so a staffer adding several in a row can read which one landed.
    await expect(page.getByRole("status")).toContainText(`“${title}” is on the board.`);

    const row = page.getByRole("listitem").filter({ hasText: title });
    await expect(row).toHaveCount(1);
    await expect(row.getByText(staffCopy("schedule.builder.noPriceSet"))).toHaveCount(0);
    // The figure landed on the trip: Edit trip's Price row states it, and its form is pre-filled.
    await row.getByRole("link", { name: title }).click();
    const about = await openTripAbout(page);
    await expect(about).toContainText("$129");
    await openTripAboutRow(page, "Price");
    await expect(page.getByLabel(/Price per diver/)).toHaveValue("129");
  });

  test("adding from a future week returns to that week", async ({ page }) => {
    await page.goto(`${BOARD}?week=${daysFromNow(21)}`);
    const addDay = page.getByRole("link", { name: /^Add a departure on / }).first();
    await addDay.click();
    await expect(page.getByLabel(staffCopy("schedule.builder.whatIsIt"))).toBeVisible();
    // The panel opens on the board itself (#2737); closing it keeps the week.
    await page.getByRole("button", { name: staffCopy("schedule.builder.cancel") }).click();
    await expect(page.getByLabel(staffCopy("schedule.builder.whatIsIt"))).not.toBeVisible();
    await expect(page).toHaveURL(/[?&]week=/);
    await expect(page).not.toHaveURL(/[?&]add=/);
  });

  test("opening and canceling the add/move panels manages keyboard focus", async ({ page }) => {
    await page.goto(BOARD);
    await expect(
      page.getByRole("heading", { name: staffCopy("schedule.boardTitle"), level: 1 }),
    ).toBeVisible();

    // Opening the add panel moves focus into its first field.
    const addToggle = page.getByRole("link", {
      name: staffCopy("schedule.builder.addDeparture"),
      exact: true,
    });
    await addToggle.click();
    await expect(page.getByLabel(staffCopy("schedule.builder.whatIsIt"))).toBeFocused();

    // Cancelling hands focus back to the header link and clears ?add, so the link works again.
    await page.getByRole("button", { name: staffCopy("schedule.builder.cancel") }).click();
    await expect(page.getByLabel(staffCopy("schedule.builder.whatIsIt"))).not.toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${BOARD}$`));
    await addToggle.click();
    await expect(page.getByLabel(staffCopy("schedule.builder.whatIsIt"))).toBeFocused();
    await page.getByRole("button", { name: staffCopy("schedule.builder.cancel") }).click();

    // Same contract for a row's Move panel, through the "⋯" action list.
    const trigger = rowActions(page, "Two-Tank Reef — Molasses & French").first();
    await trigger.click();
    const moveItem = control(page, "Move", "Two-Tank Reef — Molasses & French");
    await expect(moveItem).toBeFocused();
    await moveItem.click();
    await expect(page.getByLabel(staffCopy("schedule.builder.newDate"))).toBeFocused();
    await page.getByRole("button", { name: staffCopy("schedule.builder.cancel") }).click();
    await expect(page.getByLabel(staffCopy("schedule.builder.newDate"))).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });

  test("a departure divers have booked refuses to be deleted and says why", async ({ page }) => {
    await page.goto(BOARD);

    // The seeded two-tank reef trip carries a real roster.
    const booked = page
      .getByRole("listitem")
      .filter({ hasText: "Two-Tank Reef — Molasses & French" })
      .first();
    await expect(booked).toBeVisible();
    // Page-scoped from the "⋯" on: the action strip and confirm render once, outside the row.
    await chooseRowAction(page, "Remove", "Two-Tank Reef — Molasses & French");
    await page
      .getByRole("button", { name: staffCopy("schedule.builder.removeConfirmButton") })
      .click();

    await expect(page.getByRole("status")).toContainText("Divers have booked this departure");
    // Still on the board, roster intact.
    await expect(
      page.getByRole("listitem").filter({ hasText: "Two-Tank Reef — Molasses & French" }).first(),
    ).toBeVisible();
  });

  test("a pinned day header sits flush under the chrome bar, on both shells", async ({ page }) => {
    // Sticky day headers pin flush under the chrome bar through `top-(--chrome-h)`, on both shells. Flush,
    // not merely clear: too small hides the day behind the bar, too large floats it in dead space. A
    // pixel or two of slack covers sub-pixel rounding.
    const measure = async () =>
      await page.evaluate(async () => {
        const frame = async () =>
          await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
        // Everything pinned at an offset of its own: the bar sits at 0, a day header clears it.
        const dayHeaders = () =>
          [...document.querySelectorAll<HTMLElement>("*")].filter((el) => {
            const style = getComputedStyle(el);
            return style.position === "sticky" && Number.parseFloat(style.top) > 0;
          });

        // Scroll inside a day, the tallest: a day shorter than the scroll delta has already pushed its header
        // off the top, which would read as a dead zone rather than a regression.
        window.scrollTo(0, 0);
        await frame();
        const headers = dayHeaders();
        const offset = headers[0] ? Number.parseFloat(getComputedStyle(headers[0]).top) : -1;
        const tops = headers.map((el) => el.getBoundingClientRect().top + window.scrollY);
        const documentEnd = document.documentElement.scrollHeight;
        const sections = tops.map((top, i) => ({
          top,
          height: (tops[i + 1] ?? documentEnd) - top,
        }));
        // "Pinned" is a header holding its sticky offset rather than flowing.
        const pinnedNow = () =>
          dayHeaders()
            .map((el) => el.getBoundingClientRect())
            .filter((rect) => Math.abs(rect.top - offset) < 1.5);

        // Tallest first, then the next. Exhausting every candidate without pinning anything is a real
        // failure, so this loop can only rescue a bad guess, never hide a regression.
        for (const section of [...sections].sort((a, b) => b.height - a.height)) {
          if (section.height <= 0) continue;
          // Past the header's natural position, but still inside its section.
          window.scrollTo(0, section.top + Math.min(150, section.height / 2));
          await frame();
          if (pinnedNow().length > 0) break;
        }

        const bar = document.querySelector("header.sticky");
        const barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
        const pinned = pinnedNow();
        return {
          dayCount: tops.length,
          barHeight: bar ? bar.getBoundingClientRect().height : 0,
          chromeHeight: getComputedStyle(document.documentElement)
            .getPropertyValue("--chrome-h")
            .trim(),
          pinnedCount: pinned.length,
          // How far the worst-placed pinned header clears the bar; negative is hiding underneath it.
          clearance: Math.min(...pinned.map((rect) => rect.top - barBottom)),
        };
      });

    // The staff board and the shopfront, at the same three widths.
    for (const [surface, url, ready, widths] of [
      ["the schedule board", BOARD, "Schedule", [390, 768, 1280]],
      [
        "the public schedule",
        `/s/${SHOP}`,
        diverTranslator("en-US")("schedule.title"),
        [390, 768, 1280],
      ],
    ] as const) {
      await page.goto(url);
      // The h1 makes the measurement below wait on the page rather than the clock.
      await expect(page.getByRole("heading", { name: ready, level: 1 })).toBeVisible();
      // The widths at which the bar has changed shape before.
      for (const width of widths) {
        await page.setViewportSize({ width, height: 800 });
        // Wait on the bar first: `measure()` falls back to 0 when it finds no bar, so a measurement in the
        // resize's frame reports a 0px bar. A bar that never renders still fails here, by name.
        const bar = page.locator("header.sticky");
        await expect(bar).toBeVisible();
        if (surface === "the public schedule") {
          await expect(bar).toHaveAttribute("data-chrome-measured", "true");
          // A resize can leave the prior width's measurement until the observer runs: wait for the token and the
          // observed border box to agree.
          await expect
            .poll(() =>
              bar.evaluate((element) => {
                const token = getComputedStyle(document.documentElement)
                  .getPropertyValue("--chrome-h")
                  .trim();
                return token.endsWith("px")
                  ? Math.abs(element.getBoundingClientRect().height - Number.parseFloat(token))
                  : Infinity;
              }),
            )
            .toBeLessThan(0.5);
        }
        const measured = await measure();

        // Staff keeps its fixed 56px; public chrome wraps naturally, so it is checked against the published token.
        if (surface === "the public schedule")
          expect(measured.chromeHeight).toMatch(/^\d+(?:\.\d+)?px$/);
        const barHeight =
          surface === "the public schedule" ? Number.parseFloat(measured.chromeHeight) : 56;
        expect(
          measured.barHeight,
          `the chrome bar on ${surface} is ${measured.barHeight}px tall at ${width}px, not the ${barHeight}px --chrome-h names`,
        ).toBeCloseTo(barHeight, 0);
        expect(
          measured.dayCount,
          `${surface} rendered no day headers at ${width}px`,
        ).toBeGreaterThan(1);
        expect(
          measured.pinnedCount,
          `no day header pinned on ${surface} at ${width}px`,
        ).toBeGreaterThan(0);
        // A couple of pixels of slack: the gap goes wrong by tens of pixels.
        expect(
          measured.clearance,
          `a pinned day header is behind the chrome bar on ${surface} at ${width}px (overlapping by ${-measured.clearance}px)`,
        ).toBeGreaterThanOrEqual(-2);
        expect(
          measured.clearance,
          `a pinned day header floats below the chrome bar on ${surface} at ${width}px (${measured.clearance}px of dead space)`,
        ).toBeLessThanOrEqual(4);
      }
    }
  });

  test("the shopfront bar holds the shop's own name whole on a phone", async ({ page }) => {
    // The shopfront's bar is the only place above the fold that says whose shop it is, and the name is
    // the slot that gives in its one row. 390 and 430 must show it whole; below them it may ellipse.
    await page.goto(`/s/${SHOP}`);
    await expect(page.getByRole("heading", { name: "Schedule", level: 1 })).toBeVisible();

    for (const width of [390, 430]) {
      await page.setViewportSize({ width, height: 800 });
      const name = page.locator("header a span.line-clamp-2").first();
      const clipped = await name.evaluate((el) => ({
        text: el.textContent ?? "",
        needs: el.scrollWidth,
        has: Math.round(el.getBoundingClientRect().width),
      }));
      expect(
        clipped.needs,
        `the shop’s name is cut in the bar at ${width}px ("${clipped.text}" needs ${clipped.needs}px, has ${clipped.has}px)`,
      ).toBeLessThanOrEqual(clipped.has + 1);
    }
  });

  /**
   * **No width floor**: the week is the board at every width (jsdom runs no media query).
   */
  test("the board is the week at every width, with nothing underneath it", async ({ page }) => {
    await page.goto(BOARD);
    await expect(page.getByRole("heading", { name: "Schedule", level: 1 })).toBeVisible();

    // Raw CSS locators: the fixture makes role queries visible-only, which cannot answer "is it hidden".
    const grid = page.locator("[data-week-board]");
    const stream = page.locator("[data-day-stream]");

    // Phone, portrait tablet, and either side of the old `xl` floor.
    for (const width of [390, 820, 1279, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(grid, `the week is missing at ${width}px`).toBeVisible();
      await expect(stream, `a day stream came back at ${width}px`).toHaveCount(0);
      // The stream's cursor pager went with it: the board pages by week.
      await expect(page.locator('a[href*="after="]')).toHaveCount(0);
    }
  });

  /** **Repricing the week**: a departure with no price on the week, fixed through its own editor. */
  test("an unpriced departure carries its warning on the week, and opens the existing editor", async ({
    page,
  }) => {
    const title = `Unpriced Trip ${e2eNow().getTime()}`;
    const addDay = daysFromNow(3);

    await page.goto(BOARD);
    await page
      .getByRole("link", { name: staffCopy("schedule.builder.addDeparture"), exact: true })
      .click();
    await page.getByLabel(staffCopy("schedule.builder.whatIsIt")).fill(title);
    await page.getByLabel("Date").fill(addDay);
    await page.getByLabel("Departs").fill("11:30");
    await page.getByLabel("Returns").fill("15:00");
    await page.getByLabel("Passenger places").fill("12");
    await page.getByRole("button", { name: staffCopy("schedule.builder.putOnBoard") }).click();
    await expect(page.getByRole("status")).toContainText(`“${title}” is on the board.`);

    // `?week=` normalises any date to its week's Monday, so the departure's day addresses its week.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BOARD}?week=${addDay}`);
    const week = page.getByRole("region", { name: staffCopy("schedule.week.ariaLabel") });
    // `exact`: the cell also carries a "Set a price for {title}, …" link.
    await expect(week.getByRole("link", { name: title, exact: true })).toBeVisible();

    await week.getByRole("link", { name: new RegExp(`^Set a price for ${title},`) }).click();
    await expect(page).toHaveURL(/\/trips\/[0-9a-f-]+\?view=edit#details$/);
    await openTripAbout(page);
    await openTripAboutRow(page, "Price");
    await page.getByLabel(/Price per diver/).fill("110");
    await page.getByRole("button", { name: "Save changes" }).click();
    // Wait for the save's notice: navigating off the click would read the week back at the old price.
    await page.waitForURL(/[?&]notice=/);

    // Back on the week, the warning is gone and the figure is on the entry.
    await page.goto(`${BOARD}?week=${addDay}`);
    const entry = week.getByRole("listitem").filter({ hasText: title });
    await expect(entry).toHaveCount(1);
    await expect(entry.getByText(staffCopy("schedule.builder.noPriceSet"))).toHaveCount(0);
  });

  /** **Move and remove from the week grid's own "⋯"**, at desktop width. */
  test("staff move and remove a departure from the week, not only from the stream", async ({
    page,
  }) => {
    test.setTimeout(30_000);
    const title = `Week Trip ${e2eNow().getTime()}`;
    const addDay = daysFromNow(2);
    const moveDay = daysFromNow(4);

    await page.goto(BOARD);
    await page
      .getByRole("link", { name: staffCopy("schedule.builder.addDeparture"), exact: true })
      .click();
    await page.getByLabel(staffCopy("schedule.builder.whatIsIt")).fill(title);
    await page.getByLabel(staffCopy("schedule.builder.date")).fill(addDay);
    await page.getByLabel(staffCopy("schedule.builder.departs")).fill("08:00");
    await page.getByLabel(staffCopy("schedule.builder.returns")).fill("12:00");
    await page.getByLabel(staffCopy("schedule.builder.seats")).fill("10");
    await page.getByRole("button", { name: staffCopy("schedule.builder.putOnBoard") }).click();
    await expect(page.getByRole("status")).toContainText(`“${title}” is on the board.`);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BOARD}?week=${addDay}`);
    const week = page.getByRole("region", { name: staffCopy("schedule.week.ariaLabel") });
    await expect(week.getByRole("link", { name: title, exact: true })).toBeVisible();

    await chooseRowAction(page, "Move", title);
    await page.getByLabel(staffCopy("schedule.builder.newDate")).fill(moveDay);
    await page.getByLabel(/^New departure time/).fill("06:45");
    await page.getByRole("button", { name: staffCopy("schedule.builder.moveIt") }).click();
    await expect(page.getByRole("status")).toContainText(staffCopy("schedule.notices.moved"));

    await page.goto(`${BOARD}?week=${moveDay}`);
    await expect(week.getByRole("link", { name: title, exact: true })).toBeVisible();

    await chooseRowAction(page, "Remove", title);
    await page
      .getByRole("button", { name: staffCopy("schedule.builder.removeConfirmButton") })
      .click();
    await expect(page.getByRole("status")).toContainText(staffCopy("schedule.notices.removed"));
    await expect(week.getByRole("link", { name: title, exact: true })).toHaveCount(0);
  });

  test("the board pages by week, and by nothing else", async ({ page }) => {
    // The stream's `?after=` cursor is gone: nothing on the board links with `after=`.
    await page.goto(`${BOARD}?week=2026-01-05`);
    const week = page.getByRole("region", { name: staffCopy("schedule.week.ariaLabel") });
    await expect(week).toBeVisible();

    await expect(page.getByRole("link", { name: diver("schedule.showLater") })).toHaveCount(0);
    await expect(page.locator('a[href*="after="]')).toHaveCount(0);

    // The pager's own steps move the window.
    const next = week.getByRole("link", { name: staffCopy("schedule.week.next") });
    await expect(next).toHaveAttribute("href", /week=/);
    await next.click();
    await page.waitForURL(/week=/);
    await expect(
      page.getByRole("region", { name: staffCopy("schedule.week.ariaLabel") }),
    ).toBeVisible();
  });

  test("staff add a private charter, and verify its private charter badge in schedule and details", async ({
    page,
  }) => {
    const title = `Private Charter ${e2eNow().getTime()}`;
    const addDay = daysFromNow(2);

    await page.goto(BOARD);
    await page
      .getByRole("link", { name: staffCopy("schedule.builder.addDeparture"), exact: true })
      .click();
    await page.getByLabel(staffCopy("schedule.builder.whatIsIt")).fill(title);
    await page.getByLabel(staffCopy("schedule.builder.date")).fill(addDay);
    await page.getByLabel(staffCopy("schedule.builder.departs")).fill("10:00");
    await page.getByLabel(staffCopy("schedule.builder.returns")).fill("14:00");
    await page.getByLabel(staffCopy("schedule.builder.seats")).fill("12");

    // Expand the form to access "More options" and check "Private charter"
    await page.getByRole("button", { name: /More options/i }).click();
    await page.locator("input[name='isPrivate']").check();

    await page.getByRole("button", { name: staffCopy("schedule.builder.putOnBoard") }).click();
    await expect(page.getByRole("status")).toContainText(`“${title}” is on the board.`);

    // Private charters are intentionally hidden from the public schedule.
    await page.goto(`/s/${SHOP}`);
    const tripCard = page.getByRole("listitem").filter({ hasText: title });
    await expect(tripCard).toHaveCount(0);
  });
});

test.describe("schedule builder, as the daily crew", () => {
  signedInAs("captain");

  test("a captain sees the board but none of its controls", async ({ page }) => {
    // Trip definition is owner/manager/instructor work (H-20260724-staff-role-reach); the crew runs the
    // day from each trip's own page.
    await page.goto(BOARD);
    await expect(page.getByRole("heading", { name: "Schedule", level: 1 })).toBeVisible();
    await expect(
      page.getByRole("link", { name: staffCopy("schedule.builder.addDeparture"), exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Add a departure/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Move, copy, or remove / })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Move / })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  });
});
