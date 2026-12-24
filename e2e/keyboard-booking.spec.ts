import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { instance } from "../src/test/narrow";
import { expect, signedInAsOwner, test } from "./fixtures";
import { e2eNow } from "./helpers";

const staff = staffTranslator("en-US");

declare global {
  interface Window {
    __kbPrev?: HTMLElement | null;
    __announced?: string[];
    __announcer?: MutationObserver;
  }
}

/**
 * One booking, seated end to end with Tab, Shift+Tab, Enter and typing only: no `click()`.
 * It is the only automated keyboard check, and it walks the global Add-a-booking door because
 * that path crosses a dialog (the `⌘K` palette, src/components/useFocusTrap.ts). Tab order, focus
 * rings and focus containment are invisible to a static scan. The outcome must also be
 * announced: a `MutationObserver` installed before the submit tells a live-region change from a
 * sentence the server render merely included.
 */

signedInAsOwner();

/** What a keyboard user can actually tell about the element that has focus. */
type FocusStop = {
  /** The element, its name and where it goes, e.g. `a "Two-Tank Reef…" → /shop/…?add=1`; inputs use their `<label>`. */
  readonly label: string;
  readonly keyboardFocused: boolean;
  readonly hasFocusRing: boolean;
  readonly perceivable: boolean;
  readonly followsPrevious: boolean;
  readonly insideDialog: boolean;
};

/**
 * A client-side navigation keeps the `window`, so the previous stop must be forgotten. After one,
 * the staff shell moves focus to the new page's `h1` (`RouteFocus`, #2638),
 * so the first Tab is the first control after the heading.
 */
async function beginWalk(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__kbPrev = null;
  });
}

/** Press Tab once and describe where focus landed; a landing on `<body>` is a finding, not a quirk. */
async function tab(page: Page, direction: "forward" | "back" = "forward"): Promise<FocusStop> {
  const key = direction === "forward" ? "Tab" : "Shift+Tab";
  await page.keyboard.press(key);
  const stop = await snapshotFocus(page, direction);
  if (!stop) {
    const previous = await page.evaluate(() => {
      const prev = window.__kbPrev;
      if (!prev) return null;
      return (prev.getAttribute("aria-label") ?? prev.textContent ?? prev.tagName)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 60);
    });
    throw new Error(
      previous === null
        ? `${key} moved focus to the document body — the tab order ran out`
        : `${key} moved focus to the document body after "${previous}" — focus was taken away or the tab order ran out mid-walk`,
    );
  }
  return stop;
}

async function snapshotFocus(
  page: Page,
  direction: "forward" | "back" = "forward",
): Promise<FocusStop | null> {
  return page.evaluate((direction) => {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || el === document.body) return null;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const prev =
      window.__kbPrev && el.ownerDocument.contains(window.__kbPrev) ? window.__kbPrev : null;
    const followsPrevious =
      prev === null ||
      prev === el ||
      Boolean(
        prev.compareDocumentPosition(el) &
          (direction === "forward"
            ? Node.DOCUMENT_POSITION_FOLLOWING
            : Node.DOCUMENT_POSITION_PRECEDING),
      );
    window.__kbPrev = el;
    // `closest`, not a document-wide `querySelector`: the question is whether
    // *this* element sits inside a modal, and the staff chrome can have more
    // than one dialog in the tree at a time.
    const insideDialog = el.closest('[role="dialog"], [role="alertdialog"]') !== null;
    const role = el.getAttribute("role");
    const labelled =
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
        ? (el.labels?.[0]?.textContent ?? el.getAttribute("placeholder") ?? "")
        : "";
    const name = (el.getAttribute("aria-label") ?? (labelled || el.textContent) ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const url = el instanceof HTMLAnchorElement && el.href ? new URL(el.href) : null;
    const target = url ? `${url.pathname}${url.search}` : null;
    return {
      label: `${el.tagName.toLowerCase()}${role ? `[${role}]` : ""} "${name.slice(0, 60)}"${
        target ? ` → ${target}` : ""
      }`,
      // A date box's calendar button is a stop in its shadow tree: :focus-within, never :focus-visible.
      keyboardFocused:
        el.matches(":focus-visible") || (el.matches(":focus-within") && !el.matches(":focus")),
      hasFocusRing:
        style.outlineStyle !== "none" && (Number.parseFloat(style.outlineWidth) || 0) > 0,
      perceivable:
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== "hidden" &&
        el.closest('[aria-hidden="true"]') === null,
      followsPrevious,
      insideDialog,
    };
  }, direction);
}

/** What must hold at every stop, checked as one so a failure names the control. */
function expectUsableStop(stop: FocusStop, where: string): void {
  expect(stop.perceivable, `${where}: focus landed on something invisible — ${stop.label}`).toBe(
    true,
  );
  expect(stop.keyboardFocused, `${where}: not :focus-visible — ${stop.label}`).toBe(true);
  expect(stop.hasFocusRing, `${where}: no focus ring drawn — ${stop.label}`).toBe(true);
  expect(stop.followsPrevious, `${where}: tab order reversed direction at ${stop.label}`).toBe(
    true,
  );
}

/** Tab until a stop's label matches, checking every stop; returns the path so a caller can assert how far. */
async function tabUntil(
  page: Page,
  match: RegExp,
  {
    limit,
    where,
    direction = "forward",
  }: { limit: number; where: string; direction?: "forward" | "back" },
): Promise<FocusStop[]> {
  const path: FocusStop[] = [];
  const trail = () => path.map((stop, i) => `  ${i + 1}. ${stop.label}`).join("\n");
  for (let i = 0; i < limit; i++) {
    let stop: FocusStop;
    try {
      stop = await tab(page, direction);
    } catch (error) {
      throw new Error(`${where}: ${instance(error, Error).message}. Path was:\n${trail()}`);
    }
    expectUsableStop(stop, `${where} (stop ${i + 1})`);
    path.push(stop);
    if (match.test(stop.label)) return path;
  }
  throw new Error(`${where}: never reached ${match} in ${limit} tabs. Path was:\n${trail()}`);
}

/** Record text that lands in a live region from now on: text already present is not an announcement. */
async function recordAnnouncements(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__announcer?.disconnect();
    window.__announced = [];
    const LIVE = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"]';
    // Looks up (a text change inside an existing region) and down (a route change grafting in a
    // wrapper whose descendant is the banner).
    const regionsTouchedBy = (node: Node): HTMLElement[] => {
      const el = node instanceof HTMLElement ? node : node.parentElement;
      if (!el) return [];
      const found: HTMLElement[] = [];
      const ancestor = el.closest<HTMLElement>(LIVE);
      if (ancestor) found.push(ancestor);
      for (const inner of el.querySelectorAll<HTMLElement>(LIVE)) found.push(inner);
      return found;
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const touched: Node[] =
          record.type === "characterData" ? [record.target] : [...record.addedNodes];
        for (const node of touched) {
          for (const region of regionsTouchedBy(node)) {
            const text = (region.textContent ?? "").replace(/\s+/g, " ").trim();
            if (text) window.__announced?.push(text);
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    window.__announcer = observer;
  });
}

/** Everything a live region has received since `recordAnnouncements`. */
async function announcements(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__announced ?? []);
}

test("a booking can be seated with the keyboard alone, and says so out loud", async ({ page }) => {
  // About 60 Tab presses, each an `evaluate` round trip.
  test.setTimeout(120_000);

  const diver = `Keyboard Kelly ${e2eNow().getTime()}`;

  // Reach the search from a cold page; the dialog must be escapable.
  await page.goto("/shop/blue-mantis");
  await expect(page.getByRole("button", { name: "Search" })).toBeVisible();
  await beginWalk(page);

  // Today opens on its arrival lookup: walk back to the skip link first.
  const arrival = page.locator("#arrival-search");
  await expect(arrival).toHaveAttribute("data-hydrated", "true");
  await expect(arrival).toBeFocused();
  await tabUntil(page, /Skip to main content/i, {
    limit: 20,
    where: "shop home, back from arrival lookup",
    direction: "back",
  });

  const toSearch = await tabUntil(page, /"Search"/, { limit: 20, where: "shop home" });
  // Search opens every destination without a mouse, so it must be reachable early.
  expect(
    toSearch.length,
    `Search took ${toSearch.length} tabs from the top of the page`,
  ).toBeLessThanOrEqual(12);

  await page.keyboard.press("Enter");
  const palette = page.getByRole("dialog");
  await expect(palette).toBeVisible();

  const entered = await page.evaluate(() => {
    const el = document.activeElement;
    const dialog = document.querySelector('[role="dialog"]');
    return {
      inside: Boolean(el && dialog?.contains(el)),
      role: el instanceof HTMLElement ? el.getAttribute("role") : null,
    };
  });
  expect(entered.inside, "opening the palette did not move focus into it").toBe(true);
  expect(entered.role, "focus should land on the palette's own combobox").toBe("combobox");

  // Six presses is more than the trap has focusable children.
  for (let i = 0; i < 6; i++) {
    const stop = await tab(page);
    expect(stop.insideDialog, `Tab ${i + 1} escaped the palette to ${stop.label}`).toBe(true);
  }
  for (let i = 0; i < 6; i++) {
    const stop = await tab(page, "back");
    expect(stop.insideDialog, `Shift+Tab ${i + 1} escaped the palette to ${stop.label}`).toBe(true);
  }

  // Closing must return focus to the trigger, or a correct trap is still a dead end.
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  const restored = await page.evaluate(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement.getAttribute("aria-label")
      : null,
  );
  expect(restored, "Escape did not return focus to the trigger").toBe("Search");

  await recordAnnouncements(page);
  await page.keyboard.press("Enter");
  await expect(palette).toBeVisible();
  await page.keyboard.type("Add a booking");
  await expect(
    palette.getByRole("option", { name: staff("divers.bookActivity.bookDeparture") }),
  ).toBeVisible();

  // The live counter is the only way a screen-reader user learns the list changed.
  expect(
    (await announcements(page)).join(" | "),
    "typing in the palette announced nothing into its live region",
  ).toMatch(/\(\d+\)/);

  await page.keyboard.press("Enter");
  await page.waitForURL(/\/shop\/blue-mantis\?call=1$/);
  await expect(
    page.getByRole("heading", { level: 2, name: staff("divers.bookActivity.bookDeparture") }),
  ).toBeVisible();

  await beginWalk(page);
  // A date input is four stops in Chromium (three segments and the calendar button).
  await tabUntil(page, /→ \/shop\/blue-mantis\/trips\/[^?]+\?add=1/, {
    limit: 64,
    where: "departure picker",
  });
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/trips\/[^/?]+\?add=1/);
  await expect(
    page.getByRole("searchbox", { name: staff("trips.addDiver.findLabel") }),
  ).toBeFocused();

  await beginWalk(page);
  await tabUntil(page, /"Add a guest"/, { limit: 25, where: "diver search" });
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/divers\?add=1&/);
  await expect(
    page.getByRole("heading", { level: 2, name: staff("divers.page.newDiverTitle") }),
  ).toBeFocused();

  await beginWalk(page);
  await recordAnnouncements(page);
  await tabUntil(page, /"Full name"/, { limit: 25, where: "diver form" });
  await expect(page.getByLabel("Full name")).toBeFocused();
  await page.keyboard.type(diver);

  const email = await tab(page);
  expectUsableStop(email, "diver form");
  expect(email.label).toMatch(/Email/);
  await page.keyboard.type(`kelly-${e2eNow().getTime()}@example.com`);

  const phone = await tab(page);
  expectUsableStop(phone, "diver form");
  expect(phone.label).toMatch(/Phone/);

  // Family rows sit between the phone and the submit, so the submit is found, not assumed.
  const submit = await tabUntil(page, /"Add to trip"/, { limit: 12, where: "diver form" });
  expect(submit.at(-1)?.label).toMatch(/Add to trip/);

  await page.keyboard.press("Enter");

  await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
  await expect(
    page.locator("#roster").getByRole("button", { name: diver, exact: true, expanded: true }),
  ).toBeVisible();

  // Announced, not merely rendered: the sentence must arrive as a live-region mutation.
  // The e2e fleet
  // configures no email provider, so seating always resolves to the
  // waiver-undelivered wording (`SEAT_SURFACES.departure` →
  // `trips.notices.diverAddedWaiverUndelivered`).
  await expect
    .poll(async () => (await announcements(page)).join(" | "), {
      message: "seating the diver never reached a live region",
      timeout: 10_000,
    })
    .toMatch(/Diver added to the trip/);
});
