import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { exposeDeviceBody } from "./device-text-size-fixture";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";
import { holdClientChunk } from "./hold-client-chunk";
import { mintOnboardFormPath } from "./setup-link";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

declare global {
  interface Window {
    heldFrames: { held: FrameRequestCallback[]; release: () => void };
  }
}

/**
 * **The nav is the shop's sections, by name, always on screen** (ADR 20261001-logbook): a sidebar
 * from `lg`, a tab bar below it. **A gated section is absent rather than shown and refused** (ADR
 * 20260724-role-gated-surfaces-hide-not-explain).
 */

test.describe("owner", () => {
  signedInAsOwner();

  test.describe("phone navigation with enlarged text", () => {
    test.use({ locale: "es-ES", viewport: { width: 390, height: 844 } });

    test("spaces the Spanish labels evenly at normal text size", async ({ page }, testInfo) => {
      await page.goto("/shop/blue-mantis/inbox");
      const nav = page.getByRole("navigation", { name: "Principal", exact: true });
      await expect(nav).toHaveAttribute("data-hydrated", "true");
      const centers = await nav
        .locator("[data-staff-tab-scroll] a, :scope > div > div > button")
        .evaluateAll((targets) =>
          targets.map((target) => {
            const box = target.getBoundingClientRect();
            return box.left + box.width / 2;
          }),
        );
      expect(centers).toHaveLength(5);
      const gaps = centers.slice(1).map((center, index) => center - centers[index]);
      expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(2);
      await nav.screenshot({ path: testInfo.outputPath("navigation-es.png") });
    });

    test("keeps full labels keyboard-visible without widening the page", async ({ page }) => {
      await page.goto("/shop/blue-mantis/safety-checklist");
      const nav = page.getByRole("navigation", { name: "Principal", exact: true });
      await expect(nav).toHaveAttribute("data-hydrated", "true");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });

      const schedule = nav.getByRole("link", { name: "Agenda", exact: true });
      const divers = nav.getByRole("link", { name: "Buceadores", exact: true });
      const inbox = nav.getByRole("link", { name: "Mensajes", exact: true });
      const cue = nav.locator("[data-staff-tab-scroll-cue]");
      await expect(nav).not.toHaveAttribute("data-staff-tab-scroll-state", "none", {
        timeout: 1_000,
      });
      await expect(cue).toBeVisible();
      await expect(schedule).toBeVisible();
      await expect(divers).toBeVisible();
      await expect(inbox).toBeVisible();
      await expect(
        nav.getByRole("button", { name: "Más", exact: true }).locator("span").first(),
      ).toHaveClass(/text-primary/);
      await expect(schedule).toHaveAttribute("href", "/shop/blue-mantis/schedule/board");
      await expect(divers).toHaveAttribute("href", "/shop/blue-mantis/divers");
      await expect(inbox).toHaveAttribute("href", "/shop/blue-mantis/inbox");

      await nav.getByRole("link", { name: /^Hoy/ }).focus();
      await page.keyboard.press("Tab");
      await expect(schedule).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(divers).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(inbox).toBeFocused();

      const geometry = await page.evaluate(async () => {
        const tabbar = document.querySelector<HTMLElement>("[data-staff-tab-scroll]");
        const nav = document.querySelector<HTMLElement>("[data-staff-tabbar]");
        const documentWidth = document.documentElement.scrollWidth;
        const focused = document.activeElement?.getBoundingClientRect();
        const bounds = tabbar?.getBoundingClientRect();
        if (!nav) throw new Error("phone nav is missing");
        nav.style.display = "none";
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const widthWithoutNav = document.documentElement.scrollWidth;
        nav.style.removeProperty("display");
        const targetBoxes = [
          ...document.querySelectorAll<HTMLElement>(
            "[data-staff-tab-scroll] a, [data-staff-tabbar] button",
          ),
        ].map((target) => target.getBoundingClientRect());
        return {
          navOverflowDelta: documentWidth - widthWithoutNav,
          navScrolled: (tabbar?.scrollLeft ?? 0) > 0,
          focusedInsideNav: Boolean(
            focused &&
              bounds &&
              focused.left >= bounds.left - 1 &&
              focused.right <= bounds.right + 1,
          ),
          minimumTargetHeight: document.activeElement?.getBoundingClientRect().height ?? 0,
          targetsMeet44px:
            targetBoxes.length > 0 &&
            targetBoxes.every((box) => box.width >= 44 && box.height >= 44),
        };
      });
      expect(geometry.navOverflowDelta).toBeLessThanOrEqual(0);
      expect(geometry.navScrolled).toBe(true);
      expect(geometry.focusedInsideNav).toBe(true);
      expect(geometry.minimumTargetHeight).toBeGreaterThanOrEqual(44);
      expect(geometry.targetsMeet44px).toBe(true);

      const rail = nav.locator("[data-staff-tab-scroll]");
      const cueBounds = await cue.boundingBox();
      const moreBounds = await nav.getByRole("button", { name: "Más", exact: true }).boundingBox();
      await rail.evaluate((element) => {
        element.scrollLeft = element.scrollWidth;
      });
      const scrolledCueBounds = await cue.boundingBox();
      expect(cueBounds).not.toBeNull();
      expect(moreBounds).not.toBeNull();
      expect(scrolledCueBounds).not.toBeNull();
      expect(cueBounds?.x).toBe(scrolledCueBounds?.x);
      expect((cueBounds?.x ?? 0) + (cueBounds?.width ?? 0)).toBeLessThanOrEqual(moreBounds?.x ?? 0);
    });

    // The bar measures its scroll cue in a frame after a resize; a tab focused before that frame must
    // stay whole once the cue arrives.
    test("keeps a focused tab whole when the scroll cue arrives after it", async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/shop/blue-mantis/safety-checklist");
      await expect(
        page.getByRole("navigation", { name: "Principal", exact: true }),
      ).toHaveAttribute("data-hydrated", "true");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
        const original = window.requestAnimationFrame.bind(window);
        const held: FrameRequestCallback[] = [];
        window.requestAnimationFrame = (callback) => held.push(callback);
        window.heldFrames = {
          held,
          release: () => {
            window.requestAnimationFrame = original;
            for (const callback of held.splice(0)) callback(performance.now());
          },
        };
      });
      await page.setViewportSize({ width: 390, height: 844 });
      const rail = page.locator("[data-staff-tab-scroll]");
      const inbox = rail.getByRole("link", { name: "Mensajes", exact: true });
      await inbox.focus();
      const tabbar = page.locator("[data-staff-tabbar]");
      await expect(tabbar).toHaveAttribute("data-staff-tab-scroll-state", "none");
      await page.evaluate(() => window.heldFrames.release());
      await expect(tabbar).not.toHaveAttribute("data-staff-tab-scroll-state", "none");
      await expect(inbox).toBeFocused();
      await expect
        .poll(() =>
          inbox.evaluate((tab) => {
            const box = tab.getBoundingClientRect();
            const bounds = tab.closest("[data-staff-tab-scroll]")?.getBoundingClientRect();
            if (!bounds) return "no rail";
            return box.left >= bounds.left - 0.5 && box.right <= bounds.right + 0.5
              ? "whole"
              : `tab ${box.left}-${box.right} outside rail ${bounds.left}-${bounds.right}`;
          }),
        )
        .toBe("whole");
    });
  });

  test("removes the scroll cue when large-text tabs fit after a tablet resize", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await exposeDeviceBody(page, 53);
    await page.goto("/shop/blue-mantis/settings/profile");
    const nav = page.getByRole("navigation", {
      name: staff("shared.shopSections.navAriaLabel"),
      exact: true,
    });
    await expect(nav).toHaveAttribute("data-staff-tab-scroll-state", "right");
    await page.setViewportSize({ width: 820, height: 1180 });
    await expect(nav).toHaveAttribute("data-staff-tab-scroll-state", "none");
    const rail = nav.locator("[data-staff-tab-scroll]");
    const dimensions = await rail.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);
    const inbox = nav.getByRole("link", { name: staff("shared.shopSections.inbox"), exact: true });
    await inbox.focus();
    await expect(inbox).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      nav.getByRole("button", { name: staff("shared.shopSections.more"), exact: true }),
    ).toBeFocused();
  });

  /**
   * How far down the board the scroll test reads before clicking a row. Next's router leaves the scroll
   * alone while the destination's first element is inside the usable viewport (below
   * `scroll-padding-top`), so from about 101px up a departure must land at its own top. 157 sits well
   * clear of the band around 100.
   */
  const BOARD_SCROLL_PX = 157;

  test("the sidebar names every section, and the one you are on is lit", async ({ page }) => {
    await page.goto("/shop/blue-mantis");

    const nav = page.getByRole("navigation", {
      name: staff("shared.shopSections.navAriaLabel"),
      exact: true,
    });
    await expect(nav.getByRole("link")).toHaveText([
      /^Today/,
      staff("shared.shopSections.schedule"),
      staff("shared.shopSections.divers"),
      staff("shared.shopSections.inbox"),
      staff("shared.shopSections.money"),
      staff("shared.shopSections.safety"),
      staff("shared.shopSections.courses"),
      "Dive sites",
      staff("shared.shopSections.gear"),
      staff("shared.shopSections.settings"),
    ]);
    // Not `exact`: Today's blocked-count badge is part of its accessible name.
    await expect(nav.getByRole("link", { name: /^Today/ })).toHaveAttribute("aria-current", "page");

    // **The sidebar owns its own hydration**: it streams apart from the Search trigger the fixture waits
    // on, and a row pressed before React redraws it can be lost.
    await expect(nav).toHaveAttribute("data-hydrated", "true");
    const divers = nav.getByRole("link", {
      name: staff("shared.shopSections.divers"),
      exact: true,
    });
    await divers.click();
    await expect(page).toHaveURL(/\/divers$/);
    await expect(divers).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: /^Today/ })).not.toHaveAttribute("aria-current");
  });

  test.describe("before the sidebar wakes", () => {
    test.use({ serviceWorkers: "block" });

    test("a departure lights Schedule, because the board claims it", async ({ page }) => {
      // The sidebar's script is held until the click, so it always wakes after the address moved: it
      // must not keep the board's `aria-current`.
      const chunk = await holdClientChunk(page, "data-staff-nav");
      await page.goto("/shop/blue-mantis/schedule/board", { waitUntil: "commit" });
      await expect(page.locator("[data-staff-session-lock]")).toHaveCount(0);
      const nav = page.getByRole("navigation", {
        name: staff("shared.shopSections.navAriaLabel"),
        exact: true,
      });
      const door = page.locator("[data-week-board] a[data-departure-door]").first();
      const title = (await door.getAttribute("aria-label")) ?? "";
      await door.click();
      chunk.release();
      await expect(page).toHaveURL(/\/trips\//);
      // The address moves before the page commits; the nav can still read the board.
      await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
      // `"true"` rather than `"page"`: the board claims `/trips`, but its link does not open this URL.
      await expect(
        nav.getByRole("link", { name: staff("shared.shopSections.schedule") }),
      ).toHaveAttribute("aria-current", "true");
    });
  });

  /**
   * **A row click opens a departure at the departure, not partway down it.** Without
   * `scroll-padding-top` on `html`, Next's router counted the destination as already in view and kept
   * the board's offset, the masthead under the staff bar. `chrome.test.ts` holds the stylesheet's half.
   */
  test("a departure opened from a scrolled board starts at its own top", async ({ page }) => {
    await page.goto("/shop/blue-mantis/schedule/board");
    const departure = page.locator("[data-week-board] a[data-departure-door]").first();
    await expect(departure).toBeVisible();

    // **Open the departure once and come back, as a staffer does**: the bug needs a warm route. Cold, the
    // shell is too short to hold the inherited offset, and the page looks right for the wrong reason. The
    // return is a click: a document load would empty the router cache.
    await departure.click();
    await expect(page).toHaveURL(/\/trips\//);
    await expect(page.locator("#roster")).toBeVisible();
    await page
      .getByRole("navigation", { name: staff("shared.shopSections.navAriaLabel"), exact: true })
      .getByRole("link", { name: staff("shared.shopSections.schedule") })
      .click();
    await expect(page).toHaveURL(/\/schedule\/board$/);
    await expect(departure).toBeVisible();

    // The offset has to be one the bug reaches: far enough down, Next scrolls to the top regardless.
    // See `BOARD_SCROLL_PX`.
    await page.evaluate((y) => window.scrollTo(0, y), BOARD_SCROLL_PX);
    await expect
      .poll(() => page.evaluate(() => window.scrollY), {
        message: "the board did not scroll, so this test had nothing to prove",
      })
      .toBe(BOARD_SCROLL_PX);
    // Playwright scrolls an out-of-view target before clicking, and that scroll would be what the
    // navigation inherited.
    await expect(departure).toBeInViewport();

    await departure.click();
    await expect(page).toHaveURL(/\/trips\//);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // **Settled first, then read once, never polled**: until the roster lands the document is short and
    // the offset is clamped to 0, then restored as the page grows. A poll would find that transient.
    await expect(page.locator("#roster")).toBeVisible();
    // The departure's top is the top of `main`: the router may scroll the demo banner out of view and
    // land at its height. It must never land below `main`.
    const { scrollY, mainTop, bar } = await page.evaluate(() => ({
      scrollY: window.scrollY,
      mainTop: (document.querySelector("main")?.getBoundingClientRect().top ?? 0) + window.scrollY,
      bar: document.querySelector("[data-chrome-bar]")?.getBoundingClientRect().height ?? 0,
    }));
    expect(scrollY, "the departure opened partway down itself").toBeLessThanOrEqual(
      Math.max(0, Math.round(mainTop - bar)),
    );

    // The masthead must also stay readable below the fixed staff bar.
    const clearance = await page.evaluate(() => {
      const bar = document.querySelector("[data-chrome-bar]")?.getBoundingClientRect();
      const heading = document.querySelector("main h1")?.getBoundingClientRect();
      return bar && heading ? Math.round(heading.top - bar.bottom) : null;
    });
    expect(clearance, "the departure heading was left under the staff bar").not.toBeNull();
    expect(clearance ?? -1).toBeGreaterThanOrEqual(0);
  });

  test("a delayed warm departure does not restore the board scroll", async ({ page }) => {
    await page.goto("/shop/blue-mantis/schedule/board");
    const departure = page.locator("[data-week-board] a[data-departure-door]").first();
    await expect(departure).toBeVisible();
    const href = await departure.getAttribute("href");
    const tripId = href?.split("/").at(-1);
    if (!tripId) throw new Error("The departure link has no trip ID");

    // Warm the client route cache without replacing the document.
    await departure.click();
    await expect(page.locator("#roster")).toBeVisible();
    await page
      .getByRole("navigation", { name: staff("shared.shopSections.navAriaLabel"), exact: true })
      .getByRole("link", { name: staff("shared.shopSections.schedule") })
      .click();
    await expect(departure).toBeVisible();
    await page.evaluate((y) => window.scrollTo(0, y), BOARD_SCROLL_PX);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(BOARD_SCROLL_PX);
    await expect(departure).toBeInViewport();

    // Pause the server's dynamic read, not its Flight response: Next can stream the loading boundary first.
    const armed = await page.request.post("/api/test/navigation-gate", {
      data: { tripId, action: "arm" },
    });
    expect(armed.ok()).toBe(true);
    const click = departure.click();
    try {
      await expect(page).toHaveURL(/\/trips\//);
      await expect(page.locator("[data-trip-loading]:visible")).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate((boardOffset) => {
            const max = document.documentElement.scrollHeight - window.innerHeight;
            // Before the fix the fallback is clamped to max; after it the router may already have scrolled to 0.
            return max > 0 && max < boardOffset && (window.scrollY === max || window.scrollY === 0);
          }, BOARD_SCROLL_PX),
        )
        .toBe(true);
    } finally {
      const released = await page.request.post("/api/test/navigation-gate", {
        data: { tripId, action: "release" },
      });
      expect(released.ok()).toBe(true);
    }
    await click;
    await expect(page.locator("#roster")).toBeVisible();
    const landing = await page.evaluate(() => {
      const main = document.querySelector("main");
      const bar = document.querySelector("[data-chrome-bar]")?.getBoundingClientRect();
      const heading = document.querySelector("main h1")?.getBoundingClientRect();
      return {
        scrollY: window.scrollY,
        maxTop: Math.max(
          0,
          Math.round(
            (main?.getBoundingClientRect().top ?? 0) + window.scrollY - (bar?.height ?? 0),
          ),
        ),
        clearance: bar && heading ? Math.round(heading.top - bar.bottom) : null,
      };
    });
    expect(landing.scrollY, "the departure opened partway down itself").toBeLessThanOrEqual(
      landing.maxTop,
    );
    expect(landing.clearance, "the departure heading was left under the staff bar").not.toBeNull();
    expect(landing.clearance ?? -1).toBeGreaterThanOrEqual(0);

    // The forward scroll must not overwrite the board's history entry.
    await page.goBack();
    await expect(page).toHaveURL(/\/schedule\/board$/);
    await expect(departure).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(BOARD_SCROLL_PX);
    await page.goForward();
    await expect(page).toHaveURL(/\/trips\//);
    await expect(page.locator("#roster")).toBeVisible();
    expect(await page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(landing.maxTop);
  });

  for (const [suffix, section, current] of [
    ["/dive-sites", "Dive sites", "page"],
    ["/settings/team", "Settings", "true"],
    ["/requests", "Inbox", "true"],
    ["/reviews", "Inbox", "true"],
    ["/reports", "Money", "true"],
  ] as const) {
    test(`${suffix} lights ${section}`, async ({ page }) => {
      const nav = page.getByRole("navigation", {
        name: staff("shared.shopSections.navAriaLabel"),
        exact: true,
      });
      await page.goto(`/shop/blue-mantis${suffix}`);
      await expect(nav.getByRole("link", { name: section }), suffix).toHaveAttribute(
        "aria-current",
        current,
      );
      await expect(nav.locator("[aria-current]"), suffix).toHaveCount(1);
    });
  }

  test("the search is a shortcut to the same places", async ({ page }) => {
    await page.goto("/shop/blue-mantis");
    await page.locator("header").getByRole("button", { name: "Search" }).click();
    await page.getByRole("combobox").fill("Orders");
    await page
      .getByRole("option", { name: /Orders/ })
      .first()
      .click();
    await expect(page).toHaveURL(/\/orders$/);
  });

  test("a diver the search finds opens their record", async ({ page }) => {
    await page.goto("/shop/blue-mantis");
    await page.locator("header").getByRole("button", { name: "Search" }).click();
    await page.getByRole("combobox").fill("Priya");
    // `exact`: a person's name is also the text of every seat they hold.
    await page.getByRole("option", { name: "Priya Sharma", exact: true }).first().click();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/divers\/[0-9a-f-]+$/);
    await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();
  });

  test("the shop's name holds the reader's own things (Account settings), not a second Settings", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis");
    await page.locator("header [data-identity-menu]").click();
    const header = page.locator("header[data-chrome-bar]");
    await expect(
      header.getByRole("button", { name: staff("shared.shopNav.signOut") }),
    ).toBeVisible();
    await expect(header.getByRole("link", { name: "Settings", exact: true })).toHaveCount(0);
    // The reader's own things are one row, Account settings; Boat mode stays in the menu for every role.
    await expect(
      header.getByRole("button", { name: staff("shared.shopNav.boatMode") }),
    ).toBeVisible();
    await header.getByRole("link", { name: staff("shared.shopNav.accountSettings") }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: staff("shared.shopNav.accountSettings") }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: staff("shared.shopNav.accountSettings") })
        .getByRole("link"),
    ).toHaveText([
      staff("shared.shopNavLinks.calendarFeed"),
      staff("shared.shopNavLinks.emailSettings"),
    ]);
  });

  test("keeps the Inbox title and tabs mounted across tab navigation and back", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/inbox");
    const main = page.getByRole("main");
    const title = main.getByRole("heading", { level: 1, name: staff("shared.shopSections.inbox") });
    const tabs = main.getByRole("navigation", { name: staff("shared.shopSections.inbox") });
    await expect(title).toBeVisible();
    await expect(
      tabs.getByRole("link", { name: staff("shared.shopNavLinks.inbox") }),
    ).toHaveAttribute("aria-current", "page");
    await title.evaluate((node) => node.setAttribute("data-navigation-probe", "title"));
    await tabs.evaluate((node) => node.setAttribute("data-navigation-probe", "tabs"));
    await tabs.getByRole("link", { name: staff("shared.shopNavLinks.requests") }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/requests$/);
    await expect(
      tabs.getByRole("link", { name: staff("shared.shopNavLinks.requests") }),
    ).toHaveAttribute("aria-current", "page");
    await expect(title).toHaveAttribute("data-navigation-probe", "title");
    await expect(tabs).toHaveAttribute("data-navigation-probe", "tabs");
    await page.goBack();
    await expect(page).toHaveURL(/\/inbox$/);
    await expect(
      tabs.getByRole("link", { name: staff("shared.shopNavLinks.inbox") }),
    ).toHaveAttribute("aria-current", "page");
    await expect(title).toHaveAttribute("data-navigation-probe", "title");
    await expect(tabs).toHaveAttribute("data-navigation-probe", "tabs");
  });

  test("Inbox and Money are one place each, its parts as tabs under the title", async ({
    page,
  }) => {
    // Every page in the section wears the section's name; the tab says which part (ADR 20261001-logbook).
    for (const [suffix, title, tab, tabs] of [
      ["/inbox", "Inbox", "Messages", ["Messages", "Date requests", "Reviews"]],
      ["/requests", "Inbox", "Date requests", ["Messages", "Date requests", "Reviews"]],
      ["/orders", "Money", "Orders", ["Orders", "Discounts", "Reports"]],
      ["/reports", "Money", "Reports", ["Orders", "Discounts", "Reports"]],
    ] as const) {
      await page.goto(`/shop/blue-mantis${suffix}`);
      await expect(page.getByRole("heading", { level: 1, name: title }), suffix).toBeVisible();
      const strip = page.getByRole("main").getByRole("navigation", { name: title });
      await expect(strip.getByRole("link"), suffix).toHaveText([...tabs]);
      await expect(strip.getByRole("link", { name: tab }), suffix).toHaveAttribute(
        "aria-current",
        "page",
      );
    }
    // A tab is a page: Discounts opens the codes.
    await page
      .getByRole("main")
      .getByRole("navigation", { name: staff("shared.shopSections.money") })
      .getByRole("link", { name: staff("shared.shopNavLinks.promoCodes") })
      .click();
    await expect(page).toHaveURL(/\/promos$/);
  });
});

test.describe("captain", () => {
  signedInAs("captain");

  test("a section the role cannot open is absent, not shown and refused", async ({ page }) => {
    await page.goto("/shop/blue-mantis");
    const nav = page.getByRole("navigation", {
      name: staff("shared.shopSections.navAriaLabel"),
      exact: true,
    });
    // Settings is gated for a captain; Money stays: Orders is open to every staff role.
    await expect(
      nav.getByRole("link", { name: staff("shared.shopSections.settings") }),
    ).toHaveCount(0);
    await expect(nav.getByRole("link", { name: staff("shared.shopSections.money") })).toBeVisible();
  });

  test("the search offers a captain only what their role can open", async ({ page }) => {
    await page.goto("/shop/blue-mantis");
    await page.locator("header").getByRole("button", { name: "Search" }).click();
    // Named one by one, so each gate is asserted rather than implied.
    for (const gated of ["Waivers", "Reports", "Team", "Discounts", "Settings"]) {
      await page.getByRole("combobox").fill(gated);
      await expect(page.getByRole("option", { name: gated, exact: true })).toHaveCount(0);
    }
    // Date requests and messages are open to every staff role (H-20260724-staff-role-reach).
    for (const open of ["Date requests", "Messages"]) {
      await page.getByRole("combobox").fill(open);
      await expect(page.getByRole("option", { name: open, exact: true }).first()).toBeVisible();
    }
  });
});

test.describe("the phone", () => {
  signedInAsOwner();
  test.use({ viewport: { width: 390, height: 844 } });

  test("carries four sections and More in a tab bar at the foot", async ({ page }) => {
    await page.goto("/shop/blue-mantis");
    const tabs = page.getByRole("navigation", {
      name: staff("shared.shopSections.navAriaLabel"),
      exact: true,
    });
    await expect(tabs.getByRole("link")).toHaveText([
      /^Today/,
      staff("shared.shopSections.schedule"),
      staff("shared.shopSections.divers"),
      staff("shared.shopSections.inbox"),
    ]);
    await expect(
      tabs.getByRole("button", { name: staff("shared.shopSections.more") }),
    ).toBeVisible();

    // Fixed to the foot of the screen.
    const box = await tabs.boundingBox();
    if (!box) throw new Error("the tab bar has no box");
    expect(Math.round(box.y + box.height)).toBeGreaterThanOrEqual(844 - 1);

    await tabs.getByRole("link", { name: staff("shared.shopSections.schedule") }).click();
    await expect(page).toHaveURL(/\/schedule\/board$/);
    await expect(
      tabs.getByRole("link", { name: staff("shared.shopSections.schedule") }),
    ).toHaveAttribute("aria-current", "page");
  });

  test("spaces phone navigation targets evenly at normal text size", async ({ page }) => {
    await page.goto("/shop/blue-mantis/inbox");
    const nav = page.getByRole("navigation", {
      name: staff("shared.shopSections.navAriaLabel"),
      exact: true,
    });
    await expect(nav).toHaveAttribute("data-hydrated", "true");
    const centers = await nav
      .locator("[data-staff-tab-scroll] a, :scope > div > div > button")
      .evaluateAll((targets) =>
        targets.map((target) => {
          const box = target.getBoundingClientRect();
          return box.left + box.width / 2;
        }),
      );
    expect(centers).toHaveLength(5);
    const gaps = centers.slice(1).map((center, index) => center - centers[index]);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(2);
  });

  test("keeps the rest one tap behind More, and lights More when you are there", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis");
    const tabs = page.getByRole("navigation", {
      name: staff("shared.shopSections.navAriaLabel"),
      exact: true,
    });
    await tabs.getByRole("button", { name: staff("shared.shopSections.more") }).click();
    await expect(tabs.getByRole("link")).toHaveText([
      /^Today/,
      staff("shared.shopSections.schedule"),
      staff("shared.shopSections.divers"),
      staff("shared.shopSections.inbox"),
      staff("shared.shopSections.money"),
      staff("shared.shopSections.safety"),
      staff("shared.shopSections.courses"),
      "Dive sites",
      staff("shared.shopSections.gear"),
      staff("shared.shopSections.settings"),
      // The boats saved on this phone, outside any one shop's routes.
      staff("shared.shopSections.savedBoats"),
    ]);
    await tabs.getByRole("link", { name: staff("shared.shopSections.money") }).click();
    await expect(page).toHaveURL(/\/orders$/);
    await expect(
      tabs
        .getByRole("button", { name: staff("shared.shopSections.more") })
        .locator("span")
        .first(),
    ).toHaveClass(/text-primary/);
  });

  /**
   * **A page left behind is still in the document**, hidden under `<Activity>`, and the rule hiding the
   * chrome on the live manifest found the roll call by a `:has()` that cannot see visibility.
   */
  test("comes back after the manifest, without a reload", async ({ page }) => {
    await page.goto("/shop/blue-mantis");
    const tabs = page.getByRole("navigation", {
      name: staff("shared.shopSections.navAriaLabel"),
      exact: true,
    });
    await expect(tabs).toBeVisible();

    await page.locator("ol li h3 a").first().click();
    await page.getByRole("link", { name: "Roll call", exact: true }).click();
    await expect(page).toHaveURL(/\/manifest/);
    // The roll call owns the phone: no tab bar while it is open.
    await expect(tabs).toBeHidden();

    await page.getByRole("link", { name: "Trip", exact: true }).click();
    await expect(page).toHaveURL(/\/trips\/[a-f0-9-]+$/);
    await expect(tabs).toBeVisible();

    await tabs.getByRole("link", { name: staff("shared.shopSections.schedule") }).click();
    await expect(page).toHaveURL(/\/schedule\/board$/);
    await expect(tabs).toBeVisible();
  });
});

/**
 * On a phone header the shop's name gets whatever the row has left: no width cap. Asserted as no
 * idle space beside a truncated name, not that any one name fits. A freshly onboarded long name,
 * because the demo shop's fits either way.
 */
test.describe("a long shop name on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("keeps the header one row, however long the shop calls itself", async ({ page }) => {
    const unique = `long-name-${Date.now()}`;
    await page.goto(await mintOnboardFormPath(page));
    await page
      .locator('input[name="shopName"]')
      .filter({ visible: true })
      .fill("Blue Horizon Dive Charters");
    await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
    await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Nour Haddad");
    await page
      .locator('input[name="ownerEmail"]')
      .filter({ visible: true })
      .fill(`${unique}@example.com`);
    await page
      .locator('input[name="ownerPassword"]')
      .filter({ visible: true })
      .fill("owner-pass-123");
    await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
    await expect(page).toHaveURL(new RegExp(`/shop/${unique}$`));

    const name = page
      .locator("header [data-identity-menu] span")
      .filter({ hasText: /Blue Horizon/ });
    await expect(name).toHaveText("Blue Horizon Dive Charters");
    // At rest: the name gives way as the page scrolls, and this page lands at a restored 24px offset.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect
      .poll(() =>
        page
          .locator("[data-chrome-shop-name]")
          .first()
          .evaluate((el) => Number(getComputedStyle(el).opacity)),
      )
      .toBe(1);
    // Wider than the 10rem clamp that used to cut it.
    const width = await name.evaluate((el) => ({
      shown: el.clientWidth,
      wants: el.scrollWidth,
    }));
    expect(width.shown).toBeGreaterThan(160);

    // Past the point the name runs out of room it truncates; the row never wraps the search under it.
    const trigger = page.locator("header [data-identity-menu]");
    const search = page.locator("header").getByRole("button", { name: "Search" });
    const [triggerBox, searchBox] = await Promise.all([
      trigger.boundingBox(),
      search.boundingBox(),
    ]);
    if (!triggerBox || !searchBox) throw new Error("header controls have no box");

    // Nothing held back: a truncated name with empty header beside it is a cap's signature. Measured
    // from the identity control (its caret is not idle space); what remains is the row's two 8px gaps.
    // Only asked of a name that did not fit.
    if (width.wants > width.shown) {
      const idle = searchBox.x - (triggerBox.x + triggerBox.width);
      expect(idle).toBeLessThan(24);
    }
    expect(Math.abs(triggerBox.y - searchBox.y)).toBeLessThan(triggerBox.height);
    expect(triggerBox.x + triggerBox.width).toBeLessThanOrEqual(searchBox.x);
    // And nothing spilled sideways off the phone.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });
});

/**
 * **The title folds into the bar** (ADR 20260907-nothing-from-nowhere). The capture photographs it;
 * these check what a photograph cannot: the words announced once, and a page that fills no slot.
 */
test.describe("the folding title", () => {
  signedInAsOwner();

  const PHONE = { width: 390, height: 844 };
  /** Twice the fold's 120px `animation-range`, so the page can be a little shorter without landing mid-fold. */
  const FOLD_SCROLL_PX = 240;
  /** More than three times the range: a bar still at rest here was stilled by the rule. */
  const REDUCED_MOTION_SCROLL_PX = 400;
  // `.first()`: the attribute marks the name and its caret, which fold together.
  const opacityOf = (page: import("@playwright/test").Page, selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => Number(getComputedStyle(node).opacity));

  test("hands the bar the page's name without saying it twice", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/shop/blue-mantis/divers");
    await page.getByRole("heading", { level: 1, name: "Divers" }).waitFor();
    // The portal fills the slot after mount; its text is what the fold reveals.
    await expect(page.locator("[data-chrome-title-slot]")).toHaveText("Divers");

    // **At rest the bar is what it has always been.** Polled: a scroll timeline attaches when the
    // animation does, not when the markup parses, and read in between the name computes at the other
    // keyframe. Still no duration anywhere in this test.
    await expect
      .poll(() => opacityOf(page, "[data-chrome-shop-name]"), {
        message: "the shop’s name never settled at rest",
      })
      .toBe(1);
    expect(await opacityOf(page, "[data-chrome-title-slot]")).toBe(0);

    // **The page has to be able to scroll before a scroll means anything**: the list streams behind its
    // own `loading.tsx`, and a skeleton shorter than the viewport makes `scrollTo` a no-op.
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight), {
        message: "the page never grew tall enough for the fold to have a clock",
      })
      .toBeGreaterThanOrEqual(FOLD_SCROLL_PX);

    await page.evaluate((y) => window.scrollTo(0, y), FOLD_SCROLL_PX);
    // The scroll is the clock, so a scroll that did not move is the failure, said here.
    await expect
      .poll(() => page.evaluate(() => Math.round(window.scrollY)), {
        message: "the page did not scroll, so the fold had no clock to run on",
      })
      .toBe(FOLD_SCROLL_PX);

    await expect
      .poll(() => opacityOf(page, "[data-chrome-title-slot]"), {
        message: "the page’s title never folded into the bar",
      })
      .toBe(1);
    expect(await opacityOf(page, "[data-chrome-shop-name]")).toBe(0);

    // The label is `aria-hidden`, so the shop's name still names the menu button and the heading is the
    // only "Divers" a screen reader meets.
    await expect(page.getByRole("button", { name: /Blue Mantis Divers/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Divers", exact: true })).toHaveCount(1);
  });

  /**
   * **The one exemption the global reduced-motion kill-switch could not deliver**: it overrides
   * durations, and a scroll-timeline animation takes no progress from time. The preference is a
   * context option, not `page.emulateMedia()`, which can reach the page after its style resolved.
   */
  test.describe("a reduced-motion reader", () => {
    test.use({ reducedMotion: "reduce" });

    test("gets the bar exactly as it ships", async ({ page }) => {
      await page.setViewportSize(PHONE);
      await page.goto("/shop/blue-mantis/divers");
      await page.getByRole("heading", { level: 1, name: "Divers" }).waitFor();

      // The premise, stated so a failure says which half broke.
      expect(
        await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches),
        "the page was not in reduced motion, so this test had nothing to prove",
      ).toBe(true);

      // The fold's rule must be live here: it is gated on a filled slot, which the portal fills after mount.
      await expect(page.locator("[data-chrome-title-slot]")).toHaveText("Divers");

      // A scroll means nothing until the page can scroll, as above.
      await expect
        .poll(
          () => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
          { message: "the page never grew tall enough for the fold to have a clock" },
        )
        .toBeGreaterThanOrEqual(REDUCED_MOTION_SCROLL_PX);
      await page.evaluate((y) => window.scrollTo(0, y), REDUCED_MOTION_SCROLL_PX);
      await expect
        .poll(() => page.evaluate(() => Math.round(window.scrollY)), {
          message: "the page did not scroll, so the fold had no clock to run on",
        })
        .toBe(REDUCED_MOTION_SCROLL_PX);

      // Well past the 120px range, and nothing has folded.
      expect(await opacityOf(page, "[data-chrome-shop-name]")).toBe(1);
      expect(await opacityOf(page, "[data-chrome-title-slot]")).toBe(0);
      expect(await opacityOf(page, "[data-chrome-fold-title]")).toBe(1);
    });
  });

  /**
   * The departure surfaces carry their own `TripPageHeader` and fill no slot; the `:not(:empty)` gate
   * keeps the shop's name from fading out there.
   */
  test("leaves the bar alone on a page that fills no slot", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto("/shop/blue-mantis/schedule/board");
    // Clicked from the board, by the row's door: a row's flags come first and link elsewhere.
    const departure = await page
      .locator("[data-week-board] a[data-departure-door]")
      .first()
      .getAttribute("href");
    if (!departure) throw new Error("the board listed no departure to open");
    await page.goto(departure);
    await page.getByRole("heading", { level: 1 }).first().waitFor();
    // Empty, not absent: the bar always renders the slot. `toBeEmpty`, since the slot is deliberately
    // zero-width and transparent.
    await expect(page.locator("[data-chrome-title-slot]")).toBeEmpty();

    await page.evaluate(() => window.scrollTo(0, 240));
    await expect
      .poll(() => opacityOf(page, "[data-chrome-shop-name]"), {
        message: "the shop’s name gave way to a label that was never there",
      })
      .toBe(1);
  });
});
