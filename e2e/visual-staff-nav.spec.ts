/**
 * Captures the staff section navigation at normal scale and with enlarged text.
 * The tab bar can scroll within its own viewport; the page itself stays fixed
 * to the device width. The capture matrix includes phone and desktop.
 */

import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAsOwner, test } from "./fixtures";
import { seededTripId } from "./trip-page-helpers";
import { SURFACE_TIMEOUT_MS, VISUAL_STEP_BOUNDS } from "./visual-budgets";
import { capture, installVisualBuildGuard, SPANISH } from "./visual-harness";

const spanish = staffTranslator(SPANISH);

async function expectNavigationDoesNotExpandPage(page: Parameters<typeof capture>[0]) {
  const widths = await page.evaluate(() => {
    const nav = document.querySelector<HTMLElement>("[data-staff-tabbar]");
    if (!nav) throw new Error("phone nav is missing");
    const withNavigation = document.documentElement.scrollWidth;
    nav.style.display = "none";
    // Reading scrollWidth forces layout. Restore the bar in this same turn:
    // yielding a frame lets its ResizeObserver remove the scroll cue, which
    // widens the rail and then clips the focused tab when the cue returns.
    const withoutNavigation = document.documentElement.scrollWidth;
    nav.style.removeProperty("display");
    return { withNavigation, withoutNavigation };
  });
  expect(widths.withNavigation).toBeLessThanOrEqual(widths.withoutNavigation);
}

async function expectPageWithinViewport(page: Parameters<typeof capture>[0]) {
  const widths = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const wideElements = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => !element.closest("[data-staff-tab-scroll]"))
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(
        ({ element, rect }) =>
          getComputedStyle(element).display !== "none" && rect.right > viewport + 1,
      )
      .sort((a, b) => b.rect.right - a.rect.right)
      .slice(0, 5)
      .map(({ element, rect }) => ({
        tag: element.tagName.toLowerCase(),
        className: typeof element.className === "string" ? element.className : "",
        right: Math.round(rect.right),
        text: element.textContent?.trim().slice(0, 48),
      }));
    return {
      document: document.documentElement.scrollWidth,
      viewport,
      wideElements,
    };
  });
  expect(widths.document, JSON.stringify(widths)).toBeLessThanOrEqual(widths.viewport);
}

async function expectPrepContent(page: Parameters<typeof capture>[0]) {
  await expect(
    page.getByRole("heading", { name: spanish("tripPrep.tanksHeading"), exact: true }),
  ).toBeVisible();
}

async function expectScrollCueMatchesRail(page: Parameters<typeof capture>[0]) {
  let lastMeasurement = "unmeasured";
  try {
    await expect
      .poll(async () => {
        const measurement = await page.evaluate(() => {
          const nav = document.querySelector<HTMLElement>("[data-staff-tabbar]");
          const rail = nav?.querySelector<HTMLElement>("[data-staff-tab-scroll]");
          if (!nav || !rail || getComputedStyle(nav).display === "none") return { hidden: true };
          const maxScroll = rail.scrollWidth - rail.clientWidth;
          const expected =
            maxScroll <= 1
              ? null
              : rail.scrollLeft <= 1
                ? "right"
                : rail.scrollLeft >= maxScroll - 1
                  ? "left"
                  : "both";
          return {
            viewport: innerWidth,
            clientWidth: rail.clientWidth,
            scrollWidth: rail.scrollWidth,
            scrollLeft: rail.scrollLeft,
            expected,
            rendered: nav.getAttribute("data-staff-tab-scroll-state"),
          };
        });
        lastMeasurement = JSON.stringify(measurement);
        return "hidden" in measurement || measurement.rendered === (measurement.expected ?? "none");
      })
      .toBe(true);
  } catch (error) {
    throw new Error(`scroll cue did not match rail: ${lastMeasurement}`, { cause: error });
  }
}

/** The focused tab lies wholly inside the rail that scrolls it (#3433). */
async function expectFocusedTabWithinRail(page: Parameters<typeof capture>[0]) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const focused = document.activeElement;
        const rail = focused?.closest<HTMLElement>("[data-staff-tab-scroll]");
        if (!focused || !rail) return "no focused tab in the rail";
        const tab = focused.getBoundingClientRect();
        const box = rail.getBoundingClientRect();
        return tab.left >= box.left - 0.5 && tab.right <= box.right + 0.5
          ? "whole"
          : `tab ${tab.left}-${tab.right} outside rail ${box.left}-${box.right}`;
      }),
    )
    .toBe("whole");
}

async function tabPlaceInRail(page: Parameters<typeof capture>[0], label: string) {
  return page.locator("[data-staff-tab-scroll]").evaluate((rail, text) => {
    const tab = [...rail.querySelectorAll("a")].find((link) => link.textContent?.includes(text));
    if (!tab) throw new Error(`${text} tab is missing`);
    if (rail.clientWidth === 0) return null;
    const box = rail.getBoundingClientRect();
    const { left, right } = tab.getBoundingClientRect();
    return { left: left - box.left, right: right - box.left, railWidth: box.width };
  }, label);
}

async function scrollTabToRailStart(page: Parameters<typeof capture>[0], label: string) {
  await expectScrollCueMatchesRail(page);
  const place = await tabPlaceInRail(page, label);
  if (!place) return;
  await page.locator("[data-staff-tab-scroll]").evaluate((rail, by) => {
    rail.scrollLeft += by;
  }, place.left);
  await expectTabAtRailStart(page, label);
}

async function expectTabAtRailStart(page: Parameters<typeof capture>[0], label: string) {
  await expectScrollCueMatchesRail(page);
  await expect
    .poll(async () => {
      const place = await tabPlaceInRail(page, label);
      if (!place) return "whole at start";
      const { left, right, railWidth } = place;
      return Math.abs(left) <= 0.5 && right <= railWidth + 0.5
        ? "whole at start"
        : `tab ${left} to ${right} in a rail of ${railWidth}`;
    })
    .toBe("whole at start");
}

async function expectTabletTabsFillRail(page: Parameters<typeof capture>[0]) {
  const geometry = await page.evaluate(() => {
    if (innerWidth !== 820) return null;
    const nav = document.querySelector<HTMLElement>("[data-staff-tabbar]");
    const rail = nav?.querySelector<HTMLElement>("[data-staff-tab-scroll]");
    if (!nav || !rail || getComputedStyle(nav).display === "none") return null;
    const boxes = [...rail.querySelectorAll<HTMLAnchorElement>("a")].map((link) =>
      link.getBoundingClientRect(),
    );
    return {
      clientWidth: rail.clientWidth,
      scrollWidth: rail.scrollWidth,
      railRight: rail.getBoundingClientRect().right,
      lastTabRight: boxes.at(-1)?.right ?? 0,
      targetsMeet44px:
        boxes.length === 4 && boxes.every((box) => box.width >= 44 && box.height >= 44),
    };
  });
  if (!geometry) return;
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth + 1);
  expect(geometry.lastTabRight).toBeGreaterThanOrEqual(geometry.railRight - 1);
  expect(geometry.targetsMeet44px).toBe(true);
}

installVisualBuildGuard();
test.describe.configure({ timeout: SURFACE_TIMEOUT_MS });
test.use({ colorScheme: "light", viewport: { width: 1280, height: 800 }, ...VISUAL_STEP_BOUNDS });

test.describe("staff navigation", () => {
  signedInAsOwner();

  test.describe("touch", () => {
    test.use({ hasTouch: true });

    test("More remains open after a phone tap", async ({ page }) => {
      await page.goto("/shop/blue-mantis/safety-checklist");
      await capture(page, "staff-navigation-more", "light", {
        beforeShot: async () => {
          const tabs = page.locator("[data-staff-tabbar]");
          if (!(await tabs.isVisible())) return;
          const more = tabs.getByRole("button", { name: "More", exact: true });
          if ((await more.getAttribute("aria-expanded")) !== "true") await more.tap();
          await expect(more).toHaveAttribute("aria-expanded", "true");
          await expect(tabs.getByRole("link", { name: "Money", exact: true })).toBeVisible();
        },
      });
    });
  });

  test("English section names render at phone and desktop widths", async ({ page }) => {
    await page.goto("/shop/blue-mantis/safety-checklist");
    await expect(page.locator("[data-staff-nav][data-hydrated=true]")).toHaveCount(2);
    await capture(page, "staff-navigation-english", "light", {
      beforeShot: async () => {
        await expectNavigationDoesNotExpandPage(page);
        await expectScrollCueMatchesRail(page);
      },
    });
  });

  test.describe("Spanish", () => {
    test.use({ locale: SPANISH });

    test("full section names render at phone and desktop widths", async ({ page }) => {
      await page.goto("/shop/blue-mantis/safety-checklist");
      const nav = page.getByRole("navigation", { name: "Principal", exact: true });
      await expect(nav).toHaveAttribute("data-hydrated", "true");
      await expect(nav.getByRole("link", { name: "Agenda", exact: true })).toBeVisible();
      await expect(nav.getByRole("link", { name: "Buceadores", exact: true })).toBeVisible();
      await expect(nav.getByRole("link", { name: "Mensajes", exact: true })).toBeVisible();
      await capture(page, "staff-navigation-spanish", "light", {
        locale: SPANISH,
        beforeShot: async () => {
          await expectNavigationDoesNotExpandPage(page);
          await expectScrollCueMatchesRail(page);
          await expectTabletTabsFillRail(page);
        },
      });
    });

    test("full section names render at 200% root text size", async ({ page }) => {
      await page.goto("/shop/blue-mantis/safety-checklist");
      const nav = page.getByRole("navigation", { name: "Principal", exact: true });
      await expect(nav).toHaveAttribute("data-hydrated", "true");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await capture(page, "staff-navigation-spanish-enlarged-text", "light", {
        locale: SPANISH,
        beforeShot: async () => {
          if (page.viewportSize()?.width === 390) {
            const geometry = await page.evaluate(async () => {
              const heading = document.querySelector<HTMLElement>("main h1");
              const tabbar = document.querySelector<HTMLElement>("[data-staff-tabbar]");
              if (!heading || !tabbar)
                throw new Error("checklist heading or phone tab bar is missing");
              const title = heading.getBoundingClientRect();
              const navTop = tabbar.getBoundingClientRect().top;
              window.scrollBy(0, Math.max(0, title.bottom - navTop + 8));
              await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
              const visibleTitle = heading.getBoundingClientRect();
              const nav = tabbar.getBoundingClientRect();
              return {
                scrollY: window.scrollY,
                viewportHeight: window.innerHeight,
                documentWidth: document.documentElement.scrollWidth,
                viewportWidth: document.documentElement.clientWidth,
                title: { top: visibleTitle.top, bottom: visibleTitle.bottom },
                tabbar: { top: nav.top, bottom: nav.bottom },
              };
            });
            expect(geometry.documentWidth, JSON.stringify(geometry)).toBe(geometry.viewportWidth);
            expect(geometry.title.top, JSON.stringify(geometry)).toBeGreaterThanOrEqual(0);
            expect(geometry.title.bottom, JSON.stringify(geometry)).toBeLessThanOrEqual(
              geometry.tabbar.top,
            );
          }
          await expectNavigationDoesNotExpandPage(page);
          await expectScrollCueMatchesRail(page);
        },
      });
    });

    test("the prep route keeps its original 390px page width at 200% text", async ({ page }) => {
      const tripId = await seededTripId(page, "blue-mantis", "Wreck Trip — Spiegel Grove");
      await page.goto(`/shop/blue-mantis/trips/${tripId}/prep`);
      const nav = page.getByRole("navigation", { name: "Principal", exact: true });
      await expect(nav).toHaveAttribute("data-hydrated", "true");
      await expectPrepContent(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      const widths = await page.evaluate(async () => {
        const nav = document.querySelector<HTMLElement>("[data-staff-tabbar]");
        if (!nav) throw new Error("phone nav is missing");
        const withNav = document.documentElement.scrollWidth;
        nav.style.display = "none";
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const withoutNav = document.documentElement.scrollWidth;
        nav.style.removeProperty("display");
        return {
          route: location.pathname,
          viewportWidth: innerWidth,
          clientWidth: document.documentElement.clientWidth,
          withNav,
          withoutNav,
          rail: (() => {
            const rail = nav.querySelector<HTMLElement>("[data-staff-tab-scroll]");
            return rail ? { clientWidth: rail.clientWidth, scrollWidth: rail.scrollWidth } : null;
          })(),
          wideElements: [...document.querySelectorAll<HTMLElement>("body *")]
            .map((element) => ({ element, rect: element.getBoundingClientRect() }))
            .filter(
              ({ element, rect }) =>
                getComputedStyle(element).display !== "none" && rect.right > innerWidth + 1,
            )
            .sort((a, b) => b.rect.right - a.rect.right)
            .slice(0, 5)
            .map(({ element, rect }) => ({
              tag: element.tagName.toLowerCase(),
              className: typeof element.className === "string" ? element.className : "",
              right: Math.round(rect.right),
              text: element.textContent?.trim().slice(0, 48),
            })),
        };
      });
      await test.info().attach("prep-spanish-200-percent-widths", {
        body: JSON.stringify(widths, null, 2),
        contentType: "application/json",
      });
      expect(widths.withNav, JSON.stringify(widths)).toBe(widths.viewportWidth);
      expect(widths.withoutNav, JSON.stringify(widths)).toBe(widths.viewportWidth);
      expect(widths.withNav).toBeLessThanOrEqual(widths.withoutNav);

      // The differential width probe temporarily hides the fixed bar. Reload
      // before capturing so the product state and the probe state stay apart.
      await page.reload();
      await expect(nav).toHaveAttribute("data-hydrated", "true");
      await expectPrepContent(page);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await expectPageWithinViewport(page);
      await expectScrollCueMatchesRail(page);
      await capture(page, "staff-navigation-prep-spanish-enlarged-text", "light", {
        locale: SPANISH,
        beforeShot: async () => {
          await expectPageWithinViewport(page);
          await expectScrollCueMatchesRail(page);
        },
      });
    });

    test("More stays clear and usable at 200% text size", async ({ page }) => {
      await page.goto("/shop/blue-mantis/safety-checklist");
      const nav = page.getByRole("navigation", { name: "Principal", exact: true });
      await expect(nav).toHaveAttribute("data-hydrated", "true");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });

      const more = nav.getByRole("button", { name: "Más", exact: true });
      await expect(more).toBeVisible();
      await more.click();
      const settings = nav.locator('a[href="/shop/blue-mantis/settings"]');
      await expect(settings).toBeVisible();
      await capture(page, "staff-navigation-spanish-enlarged-text-more", "light", {
        locale: SPANISH,
        beforeShot: async () => {
          await expectNavigationDoesNotExpandPage(page);
          await expectScrollCueMatchesRail(page);
        },
      });
    });

    test("Buceadores remains whole when reached by scrolling at 200% text size", async ({
      page,
    }) => {
      await page.goto("/shop/blue-mantis/safety-checklist");
      const nav = page.getByRole("navigation", { name: "Principal", exact: true });
      await expect(nav).toHaveAttribute("data-hydrated", "true");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await capture(page, "staff-navigation-spanish-enlarged-text-divers", "light", {
        locale: SPANISH,
        beforeShot: async () => {
          await scrollTabToRailStart(page, "Buceadores");
          await expectNavigationDoesNotExpandPage(page);
        },
        beforeScreenshot: () => expectTabAtRailStart(page, "Buceadores"),
      });
    });

    test("Mensajes remains whole on keyboard focus at 200% text size", async ({ page }) => {
      await page.goto("/shop/blue-mantis/safety-checklist");
      const nav = page.getByRole("navigation", { name: "Principal", exact: true });
      await expect(nav).toHaveAttribute("data-hydrated", "true");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await capture(page, "staff-navigation-spanish-enlarged-text-inbox", "light", {
        locale: SPANISH,
        // Check the actual captured state too: the width probe and document
        // paint happen after focus and must not clip the focused tab again.
        beforeScreenshot: async () => {
          const inbox = page.locator("[data-staff-tab-scroll] a").filter({ hasText: "Mensajes" });
          if (await inbox.isVisible()) await expectFocusedTabWithinRail(page);
          await expectScrollCueMatchesRail(page);
        },
        beforeShot: async () => {
          const inbox = page.locator("[data-staff-tab-scroll] a").filter({ hasText: "Mensajes" });
          if (await inbox.isVisible()) {
            await inbox.focus();
            await expectFocusedTabWithinRail(page);
          }
          await expectNavigationDoesNotExpandPage(page);
          await expectScrollCueMatchesRail(page);
        },
      });
    });
  });
});
