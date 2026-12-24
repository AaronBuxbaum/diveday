import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";

const staff = staffTranslator("en-US");

/**
 * **The paper day** (N-54): one printable document holding every departure of
 * today, so a dead tablet costs a printer rather than the day.
 *
 * What is worth driving in a browser here is not the assembly — `TripPacket`
 * is the same component the per-trip packet prints, and `e2e/trips.spec.ts`
 * already pins its three sections — but the two things only a real page can
 * answer: that the day's own door reaches it, and that widening one departure
 * to several did not put a control back on paper. The packet is sheets
 * (issue #2745) that render no control at all, so this asks the document.
 */
test.describe("the paper day", () => {
  signedInAsOwner();

  test("the morning end of the day spine prints every departure of today", async ({ page }) => {
    // Composing the manifest and prep readers once per departure is still the
    // slowest staff render in the app, and it is a document nobody navigates
    // twice — the budget belongs to the printer, not to the 15s default. It no
    // longer belongs at ninety seconds, though: the page now composes three
    // departures at a time instead of all of them at once (issue #1598), and
    // measured here at one worker on an idle machine the whole test is 6.5s.
    // Forty-five is about seven times that, which covers a four-shard runner
    // with room to spare and still fails a genuinely stuck render inside a
    // minute rather than inside two.
    test.setTimeout(45_000);

    await page.goto("/shop/blue-mantis");
    // The day's own stations, by the heading each one wears. Read before the
    // packet so the assertion below compares two independent renders of the
    // same day rather than the packet against itself.
    const stationHeadings = page
      .getByRole("heading", { level: 3 })
      .and(page.locator(".device-text-station h3"))
      .filter({ has: page.locator('a[href*="/trips/"]') });
    // The spine streams its stations in behind the route's own `loading.tsx`,
    // so wait for the first one the page actually renders. `allInnerTexts`
    // resolves against whatever is in the DOM at the moment it is called and
    // never retries, so reading it straight after `goto` raced the stream and
    // returned an empty list — the page was still fetching when it answered.
    await expect(stationHeadings.first()).toBeVisible();
    // Needs-you groups may name older departures with unresolved work. They
    // are not today's stations. Read each station's actual linked title,
    // excluding its badges and any CSS text-transform applied to a heading.
    const stations = await stationHeadings.evaluateAll((headings) =>
      headings.map((heading) => {
        const link = heading.querySelector<HTMLAnchorElement>('a[href*="/trips/"]');
        return {
          tripId: link?.getAttribute("href")?.match(/\/trips\/([^/?#]+)(?:[?#]|$)/)?.[1] ?? "",
          title: link?.textContent?.trim() ?? "",
        };
      }),
    );
    expect(stations.length).toBeGreaterThan(0);
    for (const station of stations) {
      expect(station.tripId).toMatch(/^[0-9a-f-]{36}$/);
      expect(station.title).not.toBe("");
    }

    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("link", { name: staff("shared.printPacket.dayDoor") }).click();
    const popup = await popupPromise;
    await popup.waitForLoadState("domcontentloaded");
    await expect(popup).toHaveURL(/\/shop\/blue-mantis\/print$/);
    await expect(
      popup.getByRole("heading", { level: 1, name: staff("shared.printPacket.dayTitle") }),
    ).toBeVisible();

    // Three sections per departure, and the same three the single-trip packet
    // prints: the dive plan rendered as words, the manifest (which carries the
    // roster's waiver state and the shop's emergency card), and the morning
    // packing list.
    // Wait for the document's own completion marker before counting anything.
    // `PacketReady` renders after the last sheet and is what `AutoPrint` waits
    // on before opening the dialog, so it is the app's own answer to "the
    // document is whole" rather than a timing guess. Counting before it lands
    // would read a partial number, and the `toHaveCount(departures)` lines
    // below would then auto-wait to that wrong number and pass.
    await expect(popup.locator("[data-packet-ready]")).toBeAttached();
    const divePlans = popup.getByRole("heading", {
      name: staff("shared.printPacket.divesHeading"),
      exact: true,
    });
    const departures = await divePlans.count();
    expect(departures).toBeGreaterThan(0);
    await expect(
      popup.getByRole("heading", { name: staff("trips.surfaces.manifest"), exact: true }),
    ).toHaveCount(departures);
    await expect(popup.getByRole("heading", { name: "Prep", exact: true })).toHaveCount(departures);

    // Every boat the day spine showed is on the paper. The packet can hold
    // more — a departure that sailed an hour ago has left the spine's
    // forward-looking stations and is still very much on today's sheet — so
    // this is containment, not equality.
    for (const station of stations) {
      const plan = popup.locator(
        `[data-packet-section][aria-labelledby="print-dives-${station.tripId}"]`,
      );
      await expect(plan).toHaveCount(1);
      await expect(plan.locator("[data-packet-departure]")).toHaveText(station.title);
      await expect(plan.locator("[data-packet-departure]")).toBeVisible();
    }

    // The sheet says which day it is: paper outlives the morning it left the
    // printer, and a captain holding page seven has no other way to tell.
    await expect(popup.getByText(/\d{4}/).first()).toBeVisible();

    // Each departure's two sheets own different named pages: the dive plan
    // and manifest share the first, the packing list has the second. The name
    // transition creates the physical break. Verify the browser's resolved
    // ownership, then the actual paginated PDF.
    await popup.emulateMedia({ media: "print" });
    const sectionPages = await popup.locator("[data-packet-section]").evaluateAll((elements) =>
      elements.map((element) => {
        const owner = element.closest("[data-departure-paper]");
        return {
          headingId: element.getAttribute("aria-labelledby"),
          page: owner ? getComputedStyle(owner).page : null,
        };
      }),
    );
    expect(sectionPages).toHaveLength(departures * 3);
    const sectionNames = ["dives", "manifest", "prep"];
    for (const [index, section] of sectionPages.entries()) {
      const name = sectionNames[index % sectionNames.length];
      const prefix = `print-${name}-`;
      expect(section.headingId).toMatch(new RegExp(`^${prefix}`));
      const tripId = section.headingId?.slice(prefix.length).toLowerCase();
      const paperName = name === "manifest" ? "dives" : name;
      expect(section.page).toBe(`departure-${tripId}-${paperName}`);
    }
    const sheetCount = new Set(sectionPages.map((section) => section.page)).size;
    expect(sheetCount).toBe(departures * 2);
    await popup.evaluate(() => document.fonts.ready);
    // Returning to the packet rechecks its staff session. Exercise that check
    // and wait for it: printing while it is pending correctly prints the lock.
    await popup.bringToFront();
    await Promise.all([
      popup.waitForResponse(
        (response) =>
          response.url().includes("/api/staff-activity") && response.request().method() === "GET",
      ),
      popup.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))),
    ]);
    await expect(popup.locator("[data-staff-session-lock]")).toHaveCount(0);
    const pdf = await popup.pdf({ format: "Letter", preferCSSPageSize: true });
    // Every sheet starts its own page; a long one may continue on more.
    const sheets = pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? [];
    expect(sheets.length).toBeGreaterThanOrEqual(sheetCount);
    await popup.emulateMedia({ media: "screen" });

    // **No element id is emitted twice.** The manifest and prep pages carry
    // fixed ids, and this document renders both once per departure: a repeat
    // means every `aria-labelledby` and every `#roll-call-list` jump after the
    // first departure silently points at the *first* boat's element, on the
    // two sections that say whether a boat is safe to leave.
    const duplicateIds = await popup.evaluate(() => {
      const seen = new Map<string, number>();
      for (const element of document.querySelectorAll("[id]")) {
        seen.set(element.id, (seen.get(element.id) ?? 0) + 1);
      }
      return [...seen.entries()].filter(([, count]) => count > 1).map(([id]) => id);
    });
    expect(duplicateIds, JSON.stringify(duplicateIds)).toEqual([]);

    // Not one control on paper, however many departures the day holds — the
    // same claim `e2e/trips.spec.ts` makes of the single-trip packet, made
    // again here because widening it is exactly the change that could put one
    // back. Named rather than counted, for the reason that spec gives.
    await popup.emulateMedia({ media: "print" });
    const controls = await popup.evaluate(() => {
      const visible = (element: Element) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          box.width > 0 &&
          box.height > 0
        );
      };
      return [...document.querySelectorAll("button, select, textarea, input")]
        .filter(visible)
        .map((element) => {
          const fieldName = element.getAttribute("name");
          return `${element.tagName.toLowerCase()}: ${(element.textContent ?? "").trim().slice(0, 30) || fieldName || "(unnamed)"}`;
        });
    });
    expect(controls).toEqual([]);

    // **And every roll-call name is on it.** The person's name line
    // (`data-roll-call-name`, a plain line since the packet renders its paper,
    // B03; a button once): while a backstop hid buttons the day's two
    // departures printed 8 + 2 and 9 + 2 roster rows with no name in any of
    // them. Every person the sheet carries is on paper
    // and says who they are.
    const people = await popup
      .locator(".paper-sheet [data-roll-call-name]")
      .evaluateAll((elements) =>
        elements.map((element) => ({
          onPaper:
            getComputedStyle(element).display !== "none" &&
            element.getBoundingClientRect().height > 0,
          text: element instanceof HTMLElement ? element.innerText.trim() : "",
        })),
      );
    expect(people.length).toBeGreaterThan(0);
    expect(people.filter((person) => !person.onPaper || !/\p{L}/u.test(person.text))).toEqual([]);

    // **And each name is one line on paper, not the deck's 76px row.** The
    // person button's floor and inset are its 56px mark's, and the mark does
    // not print: carried to paper they made every name a 16mm band, and a full
    // boat's roll call ran to extra sheets of the packet a captain counts
    // pages on. On paper the line is its content and 4px a side.
    const slack = await popup
      .locator(".paper-sheet [data-roll-call-name]")
      .evaluateAll((elements) =>
        elements.map((element) => {
          const tallest = Math.max(
            0,
            ...[...element.children].map((child) => child.getBoundingClientRect().height),
          );
          return {
            text: element instanceof HTMLElement ? element.innerText.trim().slice(0, 30) : "",
            slack: Math.round(element.getBoundingClientRect().height - tallest),
          };
        }),
      );
    expect(slack.filter((person) => person.slack > 10)).toEqual([]);
    await popup.emulateMedia({ media: "screen" });
    await popup.close();
  });
});

test("the paper day is staff-only", async ({ page }) => {
  // Signed out, and so refused at the door rather than handed a document
  // holding every diver's emergency contact for the day.
  await page.goto("/shop/blue-mantis/print");
  await expect(page).toHaveURL(/\/sign-in/);
});
