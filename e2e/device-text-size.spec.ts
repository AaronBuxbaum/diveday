import type { Page } from "@playwright/test";
import { DEMO_TODAY_TRIP_TITLE } from "../src/db/seed/trips";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { manifestRow, openDeckDetails, openDeckPerson, openManifestPerson } from "./deck-helpers";
import { deckReceipt } from "./deck-receipt";
import { exposeDeviceBody } from "./device-text-size-fixture";
import { factValue } from "./fact-values";
import { expect, signedInAsOwner, test } from "./fixtures";
import { INSTALL_SAFARI_UA } from "./home-screen-install-helper";
import { openTripFromBoard, openTripTab } from "./trip-page-helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

declare global {
  interface Window {
    deviceTextPaints?: string[];
  }
}

async function measureOverflow(page: Page) {
  return page.evaluate(() => {
    const elements = [...document.querySelectorAll("body *")].flatMap((element) => {
      const box = element.getBoundingClientRect();
      return box.width && box.right + scrollX > innerWidth + 1
        ? [
            {
              tag: element.tagName,
              classes: String(element.className),
              text: element.textContent?.slice(0, 70),
              right: box.right + scrollX,
              width: box.width,
            },
          ]
        : [];
    });
    const text = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNode(node);
      const boxes = [...range.getClientRects()];
      if (boxes.some((box) => box.width && box.right + scrollX > innerWidth + 1))
        text.push({
          text: node.textContent.slice(0, 100),
          parent: node.parentElement?.className,
          boxes: boxes.map((box) => ({ right: box.right + scrollX, width: box.width })),
        });
    }
    return {
      scrollX,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      elements,
      text,
    };
  });
}

// Capability simulations exercise the real head script and the current UI.
// They are not evidence that an iPhone system setting changed.
test.describe("device body scaling", () => {
  test.use({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });

  test("serves the synchronous probe in the head before body content", async ({ request }) => {
    const response = await request.get("/sign-in");
    expect(response.ok()).toBe(true);
    const html = await response.text();
    const probe = html.indexOf('p.setAttribute("data-device-text-probe"');
    expect(probe).toBeGreaterThan(html.indexOf("<head>"));
    expect(probe).toBeLessThan(html.indexOf("</head>"));
    expect(probe).toBeLessThan(html.indexOf("<body"));
  });

  test("normalizes before content paints and preserves it across public navigation", async ({
    page,
  }) => {
    await exposeDeviceBody(page, 34);
    await page.goto("/s/blue-mantis/register");
    await expect(page.locator("html")).toHaveCSS("font-size", "32px");
    expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(
      true,
    );
    await expect.poll(() => page.evaluate(() => window.deviceTextPaints)).toEqual(["32px"]);
    await expect(page.getByRole("textbox").first()).toBeVisible();
    await expect(page.locator("[data-device-text-probe]")).toHaveCount(0);
    const metrics = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      family: getComputedStyle(document.body).fontFamily,
      viewportMeta: document.querySelector('meta[name="viewport"]')?.getAttribute("content"),
    }));
    expect(metrics.width).toBeLessThanOrEqual(metrics.viewport);
    expect(metrics.family).not.toContain("-apple-system-body");
    expect(metrics.viewportMeta).not.toMatch(/user-scalable=no|maximum-scale=1/);
    await page.getByRole("link", { name: "Schedule", exact: true }).first().click();
    await expect(page).toHaveURL(/\/s\/blue-mantis$/);
    await expect(page.locator("html")).toHaveCSS("font-size", "32px");
    await page.goBack();
    await expect(page.getByRole("textbox").first()).toBeVisible();
    await expect(page.locator("html")).toHaveCSS("font-size", "32px");
  });

  test("default and smaller device readings leave the 16px floor intact", async ({ page }) => {
    await exposeDeviceBody(page, 12);
    await page.goto("/sign-in");
    await expect(page.locator("html")).toHaveCSS("font-size", "16px");
    await expect(page.getByRole("textbox").first()).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute("style", /font-size/);
  });

  test("unsupported Chromium leaves text and the public form unchanged", async ({ page }) => {
    await page.goto("/s/blue-mantis/register");
    expect(await page.evaluate(() => CSS.supports("font", "-apple-system-body"))).toBe(false);
    await expect(page.locator("html")).toHaveCSS("font-size", "16px");
    await expect(page.getByRole("textbox").first()).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute("style", /font-size/);
  });
});

test.describe("53px body capability input on the working manifest", () => {
  signedInAsOwner();
  test.use({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });

  test("keeps blocked people, staff navigation and safety targets reachable", async ({ page }) => {
    await exposeDeviceBody(page, 53);
    await page.goto("/shop/blue-mantis/schedule/board");
    const nav = page.getByRole("navigation", {
      name: staff("shared.shopSections.navAriaLabel"),
      exact: true,
    });
    await expect(nav).toHaveAttribute("data-hydrated", "true");
    const divers = nav.getByRole("link", {
      name: staff("shared.shopSections.divers"),
      exact: true,
    });
    await divers.focus();
    await expect(divers).toBeFocused();
    const box = await divers.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
    await openTripFromBoard(page, DEMO_TODAY_TRIP_TITLE);
    await openTripTab(page, "Manifest");
    await expect(page.locator('[data-deck-screen="home"]')).toBeVisible();
    const blocked = await manifestRow(page, "Priya Sharma");
    await expect(blocked).toBeVisible();
    await expect(
      blocked.getByRole("button", { name: staff("shared.offlineManifest.single.markBoarded") }),
    ).toHaveCount(0);
    const root = await page
      .locator("html")
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
    expect(root).toBeCloseTo((53 / 17) * 16, 1);
    await test.info().attach("manifest-overflow", {
      contentType: "application/json",
      body: JSON.stringify(await measureOverflow(page), null, 2),
    });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    const nameGeometry = await blocked
      .getByText("Priya Sharma", { exact: true })
      .evaluate((element) => ({
        width: element.getBoundingClientRect().width,
        font: Number.parseFloat(getComputedStyle(element).fontSize),
      }));
    expect(nameGeometry.width).toBeGreaterThanOrEqual(nameGeometry.font * 3);
    await openDeckPerson(page, "Tom Okafor");
    const boarding = page.getByRole("button", { name: "Record Tom Okafor aboard", exact: true });
    await expect(boarding).toBeVisible();
    const boardingBox = await boarding.boundingBox();
    expect(boardingBox?.height).toBeGreaterThanOrEqual(44);
    expect(boardingBox?.width).toBeGreaterThanOrEqual(44);
    await expect(boarding).toBeEnabled();
    await boarding.focus();
    await expect(boarding).toBeFocused();
    await boarding.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        boarding.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return hit === element || element.contains(hit);
        }),
      )
      .toBe(true);
    await page.setViewportSize({ width: 1024, height: 844 });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const schedule = page.locator("[data-staff-sidebar]").getByRole("link", { name: /^Schedule/ });
    const labelLines = await schedule.evaluate((element) => {
      const word = [...element.childNodes].find((node) => node.textContent?.trim() === "Schedule");
      if (!word) return 0;
      const range = document.createRange();
      range.selectNodeContents(word);
      return range.getClientRects().length;
    });
    expect(labelLines).toBe(1);
    const navAir = await page
      .locator("[data-staff-sidebar]")
      .getByRole("link")
      .evaluateAll((links) =>
        links.every((link) => {
          const box = link.getBoundingClientRect();
          const icon = link.querySelector("svg")?.getBoundingClientRect();
          return !icon || (icon.top >= box.top + 4 && icon.bottom <= box.bottom - 4);
        }),
      );
    expect(navAir).toBe(true);
    await openDeckDetails(page);
    const stageFits = await page
      .getByRole("region", { name: staff("manifest.stage.legend"), exact: true })
      .getByRole("button")
      .evaluateAll((buttons) =>
        buttons.every((button) => {
          const box = button.getBoundingClientRect();
          return [...button.querySelectorAll("span")]
            .filter(
              (span) =>
                getComputedStyle(span).position !== "absolute" &&
                span.getBoundingClientRect().width > 1,
            )
            .every((span) => {
              const range = document.createRange();
              range.selectNodeContents(span);
              return [...range.getClientRects()].every(
                (ink) => ink.left >= box.left + 4 && ink.right <= box.right - 4,
              );
            });
        }),
      );
    expect(stageFits).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
  });

  test("keeps a person's name readable through repeated detail openings", async ({ page }) => {
    await exposeDeviceBody(page, 53);
    await page.goto("/shop/blue-mantis/schedule/board");
    await openTripFromBoard(page, DEMO_TODAY_TRIP_TITLE);
    await openTripTab(page, "Manifest");
    await expect(page.locator('[data-deck-screen="home"]')).toBeVisible();
    const row = await manifestRow(page, "Priya Sharma");
    const url = page.url();
    await openManifestPerson(row);
    const heading = row.getByRole("heading", { name: "Priya Sharma", exact: true });
    const geometry = await heading.evaluate((element) => ({
      width: element.getBoundingClientRect().width,
      font: Number.parseFloat(getComputedStyle(element).fontSize),
    }));
    expect(geometry.width).toBeGreaterThanOrEqual(geometry.font * 3);
    const facts = row.locator("details").first();
    const summary = facts.locator("> summary");
    await summary.press("Enter");
    await expect(facts).not.toHaveAttribute("open");
    await expect(summary).toBeFocused();
    await summary.press("Enter");
    await expect(facts).toHaveAttribute("open");
    expect(page.url()).toBe(url);
  });
});

test.describe("53px body capability on the public registration form", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark", reducedMotion: "reduce" });
  test("keeps form controls usable and browser pinch zoom available", async ({ page }) => {
    await exposeDeviceBody(page, 53);
    await page.goto("/s/blue-mantis/register");
    // A min-content flex item must reserve whole words, not one-letter columns.
    const recovery = page.getByRole("link", { name: diver("findMyBooking.link"), exact: true });
    const recoveryWords = await recovery.evaluate((element) => {
      const text = element.firstChild;
      if (!text) throw new Error("recovery text is missing");
      return [...(text.textContent ?? "").matchAll(/\S+/g)].map((word) => {
        const range = document.createRange();
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        return { word: word[0], lines: range.getClientRects().length };
      });
    });
    expect(recoveryWords).toEqual([
      { word: "Find", lines: 1 },
      { word: "my", lines: 1 },
      { word: "booking", lines: 1 },
    ]);
    const field = page.getByRole("textbox").first();
    await field.fill("Text size check");
    await expect(field).toHaveValue("Text size check");
    const root = await page
      .locator("html")
      .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
    expect(root).toBeCloseTo((53 / 17) * 16, 1);
    await page.evaluate(() => window.scrollTo({ left: 0 }));
    await test.info().attach("public-overflow", {
      contentType: "application/json",
      body: JSON.stringify(await measureOverflow(page), null, 2),
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await expect
      .poll(() =>
        field.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const header = document.querySelector("[data-chrome-natural]")?.getBoundingClientRect();
          const font = Number.parseFloat(getComputedStyle(element).fontSize);
          const centerY = box.y + box.height / 2;
          const hit = document.elementFromPoint(box.x + box.width / 2, centerY);
          const visibleHeight =
            Math.min(box.bottom, innerHeight) - Math.max(box.top, header?.bottom ?? 0);
          return (
            centerY - font / 2 >= Math.max(0, header?.bottom ?? 0) &&
            centerY + font / 2 <= innerHeight &&
            visibleHeight >= Math.max(44, font) &&
            hit === element
          );
        }),
      )
      .toBe(true);
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(2);
    await expect(field).toHaveValue("Text size check");
    await session.detach();
  });
});

test.describe("largest device body with the contextual install entry", () => {
  signedInAsOwner();
  test.use({
    userAgent: INSTALL_SAFARI_UA,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    reducedMotion: "reduce",
  });
  test("keeps the eligible Safari instructions and dismissal inside the phone", async ({
    page,
  }) => {
    await exposeDeviceBody(page, 53);
    await page.goto("/shop/blue-mantis");
    const entry = page.locator("[data-home-screen-install]");
    await expect(entry).toBeVisible();
    const dimensions = await entry.evaluate((element) => ({
      left: element.getBoundingClientRect().left,
      right: element.getBoundingClientRect().right,
      width: element.clientWidth,
      content: element.scrollWidth,
    }));
    expect(dimensions.left).toBeGreaterThanOrEqual(0);
    expect(dimensions.right).toBeLessThanOrEqual(391);
    expect(dimensions.content).toBeLessThanOrEqual(dimensions.width + 1);
    await test.info().attach("logbook-overflow", {
      contentType: "application/json",
      body: JSON.stringify(await measureOverflow(page), null, 2),
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await expect(entry.getByRole("button")).toHaveCount(2);
    await entry
      .getByRole("button", { name: staffTranslator("en-US")("shopHome.install.dismiss") })
      .click();
    await expect(entry).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 844 });
    const horizon = page.getByRole("heading", { name: /^Tomorrow/, level: 2 });
    const horizonGeometry = await horizon.evaluate((element) => ({
      width: element.getBoundingClientRect().width,
      font: Number.parseFloat(getComputedStyle(element).fontSize),
    }));
    expect(horizonGeometry.width).toBeGreaterThanOrEqual(horizonGeometry.font * 4.5);
    const summary = horizon.locator("..");
    const meta = summary.locator("[data-device-text-sentence]");
    const metaGeometry = await meta.evaluate((element) => ({
      width: element.getBoundingClientRect().width,
      font: Number.parseFloat(getComputedStyle(element).fontSize),
    }));
    expect(metaGeometry.width).toBeGreaterThanOrEqual(metaGeometry.font * 6);
    await summary.click();
    await expect(summary.locator("..")).toHaveAttribute("open", "");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
  });
});

test.describe("ordinary root with a reduced zoom viewport", () => {
  signedInAsOwner();
  test.use({
    privateShopSlug: "zoom-attention",
    privateShopFacts: [{ name: "causalRollCallConflict", role: "crew" }],
    storageState: { cookies: [], origins: [] },
    viewport: { width: 390, height: 400 },
    reducedMotion: "reduce",
  });
  test("2x pinch zoom releases an oversized count panel and restores pinning when it fits", async ({
    page,
    privateShop,
  }) => {
    const fact = factValue(privateShop.values, "causalRollCallConflict");
    await page.goto(
      `/shop/${privateShop.slug}/trips/${fact.tripId}/manifest?checkpoint=after_dive_1`,
    );
    const panel = page.locator("[data-roll-call-panel]");
    const review = async () => {
      await page
        .getByRole("button", { name: staff("manifest.deck.attention"), exact: true })
        .click();
      await expect(panel).toBeVisible();
      await expect(
        page.getByText(
          staffTranslator("en-US")("manifest.conflicts.heading", { name: fact.fullName }),
          { exact: true },
        ),
      ).toBeVisible();
    };
    // Detailed count geometry belongs to Review; routine Deck shows one person.
    await review();
    await expect(page.locator("html")).toHaveCSS("font-size", "16px");
    await expect(panel).toHaveCSS("position", "sticky");
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
    await expect.poll(() => page.evaluate(() => window.visualViewport?.scale)).toBe(2);
    await expect(page.locator("html")).toHaveCSS("font-size", "16px");
    const zoomGeometry = await panel.evaluate((element) => ({
      panel: element.getBoundingClientRect().height,
      viewport: window.visualViewport?.height ?? innerHeight,
    }));
    // The real visual viewport is200px, so this rendered panel and a boat target cannot fit.
    expect(zoomGeometry.panel + 4.5 * 16).toBeGreaterThan(zoomGeometry.viewport);
    await expect(panel).toHaveCSS("position", "static");
    // Keep navigation in keyboard modality while the visual viewport is zoomed.
    const find = page.getByRole("button", { name: staff("manifest.deck.find"), exact: true });
    await find.focus();
    await find.press("Enter");
    const list = page.locator('[data-deck-screen="find"]');
    await list.getByRole("searchbox").fill("Ari Vale");
    await list.getByRole("button", { name: "Ari Vale", exact: true }).press("Enter");
    const exception = page.getByRole("button", {
      name: staffTranslator("en-US")("manifest.deck.exception"),
      exact: true,
    });
    await exception.focus();
    await exception.press("Enter");
    const boarding = page.locator('[data-deck-screen="person"]').getByRole("button", {
      name: staff("shared.offlineManifest.single.markBoarded"),
      exact: true,
    });
    await boarding.focus();
    await expect(boarding).toBeFocused();
    const target = await boarding.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const viewport = window.visualViewport;
      return {
        box: box.toJSON(),
        viewport: {
          width: viewport?.width ?? innerWidth,
          height: viewport?.height ?? innerHeight,
          left: viewport?.offsetLeft ?? 0,
          top: viewport?.offsetTop ?? 0,
        },
        isHit: hit === element || element.contains(hit),
      };
    });
    expect(target.isHit).toBe(true);
    expect(target.box.left).toBeGreaterThanOrEqual(target.viewport.left);
    expect(target.box.right).toBeLessThanOrEqual(target.viewport.left + target.viewport.width);
    expect(target.box.top).toBeGreaterThanOrEqual(target.viewport.top);
    expect(target.box.bottom).toBeLessThanOrEqual(target.viewport.top + target.viewport.height);
    await test.info().attach("zoom-boarding-geometry", {
      contentType: "application/json",
      body: JSON.stringify(target, null, 2),
    });
    await boarding.press("Space");
    const receipt = page.locator("[data-deck-receipt]");
    await expect(deckReceipt(page, "Ari Vale")).toBeVisible();
    await expect(
      receipt.getByText(staffTranslator("en-US")("manifest.deck.savedAboard"), { exact: true }),
    ).toBeVisible();
    await expect(
      receipt.getByRole("button", {
        name: staffTranslator("en-US")("manifest.deck.undo", { name: "Ari Vale" }),
        exact: true,
      }),
    ).toBeVisible();
    await session.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await expect.poll(() => page.evaluate(() => window.visualViewport?.scale)).toBe(1);
    await expect.poll(() => page.evaluate(() => window.visualViewport?.height)).toBe(400);
    await review();
    await expect(panel.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    const restoredGeometry = await panel.evaluate((element) => ({
      height: Math.max(element.scrollHeight, element.getBoundingClientRect().height),
      top: Number.parseFloat(getComputedStyle(element).top),
      viewport: window.visualViewport?.height ?? innerHeight,
    }));
    await test.info().attach("restored-count-geometry", {
      contentType: "application/json",
      body: JSON.stringify(restoredGeometry),
    });
    // The recorded person adds a count row: the updated panel no longer fits 400px.
    expect(restoredGeometry.height + restoredGeometry.top + 4.5 * 16).toBeGreaterThan(
      restoredGeometry.viewport,
    );
    await expect(panel).toHaveCSS("position", "static");
    await page.setViewportSize({ width: 390, height: 600 });
    await expect.poll(() => page.evaluate(() => window.visualViewport?.height)).toBe(600);
    const fittingGeometry = await panel.evaluate((element) => ({
      height: Math.max(element.scrollHeight, element.getBoundingClientRect().height),
      top: Number.parseFloat(getComputedStyle(element).top),
      viewport: window.visualViewport?.height ?? innerHeight,
    }));
    expect(fittingGeometry.height + fittingGeometry.top + 4.5 * 16).toBeLessThanOrEqual(
      fittingGeometry.viewport,
    );
    await expect(panel).toHaveCSS("position", "sticky");
    await page.screenshot({ path: test.info().outputPath("restored-count.png") });
    await session.detach();
    // Desktop chrome returns above the phone breakpoint; wait for its resolved inset.
    await page.setViewportSize({ width: 1024, height: 240 });
    await expect
      .poll(() => panel.evaluate((element) => Number.parseFloat(getComputedStyle(element).top)))
      .toBeGreaterThan(0);
    await expect(panel).toHaveCSS("position", "static");
    const desktop = await panel.evaluate((element) => ({
      top: Number.parseFloat(getComputedStyle(element).top),
      height: element.getBoundingClientRect().height,
      viewport: innerHeight,
      width: innerWidth,
      desktop: matchMedia("(min-width: 1024px)").matches,
      chrome:
        document.querySelector('[data-staff-chrome="true"]')?.getBoundingClientRect().height ?? 0,
      chromeProperty: getComputedStyle(document.documentElement).getPropertyValue("--chrome-h"),
    }));
    expect(desktop.width).toBe(1024);
    expect(desktop.desktop).toBe(true);
    expect(desktop.top).toBeGreaterThan(0);
    expect(desktop.height + desktop.top + 4.5 * 16).toBeGreaterThan(desktop.viewport);
    const next = (await manifestRow(page, "Bea Quill")).getByRole("button", {
      name: staff("shared.offlineManifest.single.markBoarded"),
      exact: true,
    });
    await next.focus();
    await expect(next).toBeFocused();
    await next.scrollIntoViewIfNeeded();
    expect(
      await next.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return (
          box.top >= 0 && box.bottom <= innerHeight && (hit === element || element.contains(hit))
        );
      }),
    ).toBe(true);
    await test.info().attach("desktop-sticky-inset-budget", {
      contentType: "application/json",
      body: JSON.stringify(desktop),
    });
    await page.setViewportSize({ width: 1024, height: 844 });
    await review();
    await expect(panel).toHaveCSS("position", "sticky");
  });
});

test.describe("largest device body on a settings pane", () => {
  signedInAsOwner();
  test.use({ viewport: { width: 1024, height: 844 }, reducedMotion: "reduce" });
  test("keeps the checklist editor readable and its Add target uncovered", async ({ page }) => {
    await exposeDeviceBody(page, 53);
    await page.goto("/shop/blue-mantis/safety-checklist");
    const editor = page.locator("#checklist-new");
    await editor.locator("summary").click();
    const field = editor.getByRole("textbox", {
      name: staff("settings.safetyChecklist.addLabel"),
      exact: true,
    });
    await field.fill("Large type check");
    const geometry = await field.evaluate((element) => ({
      width: element.getBoundingClientRect().width,
      font: Number.parseFloat(getComputedStyle(element).fontSize),
    }));
    expect(geometry.width).toBeGreaterThanOrEqual(geometry.font * 4);
    const add = editor.getByRole("button", { name: "Add", exact: true });
    await add.focus();
    await expect(add).toBeFocused();
    await add.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        add.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return hit === element || element.contains(hit);
        }),
      )
      .toBe(true);
    await expect(field).toHaveValue("Large type check");
  });
});
