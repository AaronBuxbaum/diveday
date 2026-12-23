import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { z } from "zod";
import { BROWSER_CLOCK_COOKIE, pinBrowserClock } from "../../e2e/browser-clock";
import { makeActivitySafe } from "../../e2e/fixtures";
import {
  offlineCopySaved,
  openDeckDetails,
  openDeckPerson,
  openManifestPerson,
  openThreadStep,
  rosterRow,
  STAFF_DAY_HEADING,
  signInAs,
  threadStatus,
  tripPathByTitle,
} from "../../e2e/helpers";
import { E2E_CRON_SECRET, E2E_TEST_ROUTE_SECRET } from "../../e2e/servers";
import { DEMO_SHOP_TIMEZONE, demoTodayDepartureStart } from "../../src/db/seed/clock";
import { diverTranslator } from "../../src/i18n/messages";
import { staffTranslator } from "../../src/i18n/staff-messages";
import { DAY_STATES, dayTimeline, renderTranscript, screenshotName } from "./lib.mjs";
import {
  SIMULATION_BASE_URL,
  SIMULATION_DAY_START,
  SIMULATION_OUT_DIR,
  SIMULATION_SHOP_SLUG,
} from "./topology";

/**
 * **One dive day, rehearsed end to end** (N-60; V-04's rehearsal, run by a
 * machine every night).
 *
 * A fresh shop is minted, its clock set to six in the morning, and the day is
 * then driven as the people in it would drive it: a diver books a seat on the
 * public page and signs the waiver from their link; the counter checks them
 * in; the crew say the boat is boarding, run roll call before departure, tap
 * *Underway*, count heads after every dive, say *Heading in* and *Home*; the
 * shop closes the day; the recap pass runs after its floor; the diver reads
 * the recap. Between each state the frozen clock is moved forward through
 * `/api/test/clock`, so every stamp — a stage word, a signature, a close-out —
 * lands at the hour it would on a real day.
 *
 * The states are `DAY_STATES` in `lib.mjs`, in order, one `test` each and
 * serial: the first state the day cannot reach fails by name and stops the
 * run, and the transcript (`simulation/day.md`) records what was reached, when
 * on the shop's clock, how long it really took, and the screenshot each state
 * left.
 *
 * Written against the same surfaces and the same helpers as the e2e fleet —
 * it *is* the fleet's server, browser and helpers under a config of its own —
 * so a surface that changes fails here the way it fails there.
 */

/** The seeded departure's length: `seed/trips.ts` fixes it at 3.5 hours dock to dock. */
const SEEDED_DEPARTURE_MS = 3.5 * 60 * 60 * 1000;
const SEEDED_DEPARTURE_TITLE = "Two-Tank Reef — Molasses & French";
const DIVER_NAME = "Sam Simulation";
const CARD_NUMBER = "SIM-2026-0721";
const diverCopy = diverTranslator("en-US");
const staffCopy = staffTranslator("en-US");

type StateResult = {
  id: string;
  label: string;
  status: "reached" | "failed" | "not-attempted";
  simulatedAt?: Date;
  realMs?: number;
  screenshots?: string[];
  note?: string;
  error?: string;
};

type Timeline = ReturnType<typeof dayTimeline>;

const mintedShop = z.object({ slug: z.string(), ownerEmail: z.string(), password: z.string() });
const recapPass = z.object({ recaps: z.record(z.string(), z.number()).nullable() });

/** Everything the states hand each other. Module-level because the run is serial in one worker. */
const day: {
  startedAt: Date;
  results: Map<string, StateResult>;
  timeline: Timeline | null;
  tripId: string;
  readyPath: string;
  boardedNames: string[];
  crewNames: string[];
} = {
  startedAt: new Date(),
  results: new Map<string, StateResult>(),
  timeline: null,
  tripId: "",
  readyPath: "",
  /** The divers recorded aboard at departure — the only ones counted after a dive. */
  boardedNames: [],
  crewNames: [],
};

let browser: Browser;
let diverContext: BrowserContext;
let staffContext: BrowserContext;
let diver: Page;
let staff: Page;
let api: APIRequestContext;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser: launched, playwright }) => {
  browser = launched;
  mkdirSync(SIMULATION_OUT_DIR, { recursive: true });
  api = await playwright.request.newContext({
    baseURL: SIMULATION_BASE_URL,
    extraHTTPHeaders: { authorization: `Bearer ${E2E_TEST_ROUTE_SECRET}` },
  });
  diverContext = await newActorContext();
  staffContext = await newActorContext();
  diver = makeActivitySafe(await diverContext.newPage());
  staff = makeActivitySafe(await staffContext.newPage());
  writeTranscript();
});

test.afterAll(async () => {
  writeTranscript();
  await diverContext?.close();
  await staffContext?.close();
  await api?.dispose();
});

for (const [index, state] of DAY_STATES.entries()) {
  test(state.label, async () => {
    const started = Date.now();
    const result: StateResult = { id: state.id, label: state.label, status: "failed" };
    day.results.set(state.id, result);
    try {
      const outcome = await runState(state.id, index);
      result.status = "reached";
      result.note = outcome?.note;
      result.screenshots = outcome?.screenshots;
      result.simulatedAt = await serverNow();
    } catch (error) {
      // The message, not the call log: the transcript names what could not be
      // reached, and Playwright's trace and screenshot hold the rest.
      result.error = (error instanceof Error ? error.message : String(error)).split(
        "\nCall log",
      )[0];
      result.simulatedAt = await serverNow().catch(() => undefined);
      throw error;
    } finally {
      result.realMs = Date.now() - started;
      writeTranscript();
    }
  });
}

type Outcome = { note?: string; screenshots?: string[] };

async function runState(id: string, index: number): Promise<Outcome | undefined> {
  const at = (id: string, occurrence = 0) => {
    const state = day.timeline?.find((entry) => entry.id === id);
    if (!state) throw new Error(`no timeline entry for ${id}`);
    return state.at[occurrence];
  };

  switch (id) {
    case "shop-open": {
      const dayStart = new Date(SIMULATION_DAY_START);
      await advanceClock(dayStart);
      // The first request pays the one-time migrate + seed, then a whole shop of
      // this run's own is minted on top of it, as the fleet's `privateShop`
      // fixture does (ADR 20260815-per-test-private-shops).
      const reset = await api.post("/api/test/reset", { timeout: 120_000 });
      if (!reset.ok()) throw new Error(`reset failed: ${reset.status()} ${await reset.text()}`);
      await api.delete(`/api/test/shop?slug=${SIMULATION_SHOP_SLUG}`).catch(() => {});
      const mint = await api.post("/api/test/shop", {
        data: { mint: { slug: SIMULATION_SHOP_SLUG } },
        timeout: 60_000,
      });
      if (!mint.ok()) throw new Error(`mint failed: ${mint.status()} ${await mint.text()}`);
      const minted = mintedShop.parse(await mint.json());
      await signInAs(staff, { email: minted.ownerEmail, password: minted.password });

      await staff.goto(shopPath());
      // The day is named by its date (the greeting it once opened with is gone).
      await expect(staff.getByRole("heading", { level: 1, name: STAFF_DAY_HEADING })).toBeVisible();
      const shots = [await snap(staff, index, id)];

      // The morning read of the board: find the departure and open its manifest
      // once, to learn how many dives it plans — which is how many head counts
      // the day will hold.
      day.tripId = tripIdFromPath(
        await tripPathByTitle(staff, SIMULATION_SHOP_SLUG, SEEDED_DEPARTURE_TITLE),
      );
      await staff.goto(manifestPath());
      await offlineCopySaved(staff);
      await openDeckDetails(staff);
      const plannedDives = await staff.getByRole("link", { name: /^After dive \d+$/ }).count();
      expect(plannedDives).toBeGreaterThan(0);
      const sailAt = demoTodayDepartureStart(dayStart, DEMO_SHOP_TIMEZONE);
      const endsAt = new Date(sailAt.getTime() + SEEDED_DEPARTURE_MS);
      day.timeline = dayTimeline({ dayStart, sailAt, endsAt, plannedDives });
      shots.push(await snap(staff, index, id, "manifest"));
      return {
        note: `${SEEDED_DEPARTURE_TITLE}: sails ${shopTime(sailAt)}, home ${shopTime(endsAt)}, ${plannedDives} dives`,
        screenshots: shots,
      };
    }

    case "seat-booked": {
      await advanceClock(at(id));
      await diver.goto(`/s/${SIMULATION_SHOP_SLUG}/trips/${day.tripId}`);
      await expect(
        diver.getByLabel(diverCopy("party.numberOfDivers"), { exact: true }),
      ).toHaveAttribute("data-hydrated", "true");
      const shots = [await snap(diver, index, id, "trip-page")];
      await diver.getByLabel("Name", { exact: true }).fill(DIVER_NAME);
      await diver.getByLabel("Email", { exact: true }).fill("sam.simulation@example.com");
      // The booking form's own submit: the demo banner's "Book a seat as a diver" start (a
      // button outside the form) also begins with "Book".
      await diver.locator("form").getByRole("button", { name: /^Book/ }).click();
      await expect(diver).toHaveURL(/\/ready\//);
      await expect(status()).toBeVisible();
      day.readyPath = new URL(diver.url()).pathname;
      shots.push(await snap(diver, index, id));
      return { note: `${DIVER_NAME}, one seat; thread: ${await statusText()}`, screenshots: shots };
    }

    case "waiver-signed": {
      await advanceClock(at(id));
      await diver.goto(day.readyPath);
      await diver.getByRole("button", { name: "Sign your waiver" }).click();
      // The thread signs its own release in place (ADR 20261105-waiver-folds-into-the-thread).
      await expect(diver).toHaveURL(/\/ready\/[^/]+\/waiver$/);
      await expect(
        diver.getByRole("heading", { name: "A quick step before the dock" }),
      ).toBeVisible();
      await diver.getByLabel("Type your full name").fill(DIVER_NAME);
      await diver.getByLabel("I have read this waiver, understand it, and agree to it.").check();
      const noRadios = diver.getByRole("radio", { name: "No" });
      await noRadios.first().waitFor();
      const questions = await noRadios.count();
      for (let i = 0; i < questions; i += 1) await noRadios.nth(i).check();
      const shots = [await snap(diver, index, id, "form")];
      await diver.getByRole("button", { name: "Sign waiver" }).click();
      await expect(diver).toHaveURL(/\/ready\//);
      await expect(status()).toBeVisible();
      shots.push(await snap(diver, index, id));
      return {
        note: `${questions} medical questions answered; thread: ${await statusText()}`,
        screenshots: shots,
      };
    }

    case "card-added": {
      // The counter refuses a diver with no certification on file for this
      // departure, and the thread says so as the next step — so the diver
      // files their card from the link, the one place a diver can (ADR
      // 20260820-attested-at-booking-verified-at-boarding, amended).
      await advanceClock(at(id));
      await diver.goto(day.readyPath);
      const step = await openThreadStep(diver, "certification");
      const entry = step
        .locator("details")
        .filter({ has: diver.getByText("Add your certification", { exact: true }) });
      await entry.getByText("Add your certification", { exact: true }).click();
      await entry.getByLabel("Training agency").selectOption({ label: "PADI" });
      await entry
        .getByLabel("Level", { exact: true })
        .selectOption({ label: "Advanced Open Water" });
      await entry.getByLabel("Certification number").fill(CARD_NUMBER);
      const shots = [await snap(diver, index, id, "form")];
      await entry.getByRole("button", { name: "Add my certification" }).click();
      await expect(
        diver.getByRole("status").filter({ hasText: "Certification added" }),
      ).toBeVisible();
      shots.push(await snap(diver, index, id));
      return {
        note: `PADI Advanced Open Water ${CARD_NUMBER}, self-declared; thread: ${await statusText()}`,
        screenshots: shots,
      };
    }

    case "card-verified": {
      // A diver-typed card clears nothing until a staffer reads the agency and
      // number off the plastic — which is what the counter does when the diver
      // arrives with it.
      await advanceClock(at(id));
      await staff.goto(`${shopPath()}/divers`);
      await staff.getByRole("searchbox", { name: "Search divers" }).fill(DIVER_NAME);
      await staff.getByRole("link", { name: new RegExp(DIVER_NAME) }).click();
      const card = staff
        .locator("li")
        .filter({ hasText: CARD_NUMBER })
        .filter({ visible: true })
        .last();
      await expect(card).toContainText("Self-declared");
      await card.locator("summary").filter({ hasText: "Verify certification record" }).click();
      await card.getByLabel("Agency").selectOption({ label: "PADI" });
      await card.getByLabel("Certification number").fill(CARD_NUMBER);
      const shots = [await snap(staff, index, id, "record")];
      await card.getByRole("button", { name: "Mark certified" }).click();
      await expect(
        staff.locator("li").filter({ hasText: CARD_NUMBER }).filter({ visible: true }).last(),
      ).not.toContainText("Self-declared");
      shots.push(await snap(staff, index, id));
      return { screenshots: shots };
    }

    case "checked-in": {
      await advanceClock(at(id));
      // The departure's own Divers tab is the counter for this boat once its
      // arrivals open: the count leads, and a cleared row ends in its tap.
      await staff.goto(`${shopPath()}/trips/${day.tripId}`);
      await expect(staff.getByText(/^\d+ of \d+ here\b/)).toBeVisible();
      const card = await rosterRow(staff, DIVER_NAME);
      await expect(card).toHaveCount(1);
      const checkIn = card.getByRole("button", { name: `Check in ${DIVER_NAME}` });
      if ((await checkIn.count()) === 0) {
        throw new Error(
          `the counter cannot check ${DIVER_NAME} in — the row reads: ${(await card.innerText()).replace(/\s+/g, " ")}`,
        );
      }
      const shots = [await snap(staff, index, id, "queue")];
      await checkIn.click();
      // The row's own tap turns into its undo; it sinks into "Checked in" only
      // when nothing else on the seat is outstanding, so the tap is the wait.
      await expect(
        staff.getByRole("button", { name: `Undo check-in for ${DIVER_NAME}` }),
      ).toBeVisible({ timeout: 30_000 });
      shots.push(await snap(staff, index, id));
      return { screenshots: shots };
    }

    case "boarding":
    case "underway":
    case "heading-in":
    case "home": {
      const word = {
        boarding: "Boarding",
        underway: "Underway",
        "heading-in": "Heading in",
        home: "Home",
      }[id];
      await advanceClock(at(id));
      await staff.goto(manifestPath());
      await offlineCopySaved(staff);
      // The five stage taps live under the Deck's Details.
      await openDeckDetails(staff);
      const tap = staff
        .getByRole("button", { name: word, exact: true })
        .and(staff.locator("[aria-pressed]"));
      await tap.click();
      await expect(tap).toHaveAttribute("aria-pressed", "true");
      const shots = [await snap(staff, index, id)];
      // The word reaches the diver's own link — the point of saying it. The
      // diver reads it as a sentence (`tripStage.*` in diver.json), not the
      // crew's one-word tap.
      const sentence = {
        boarding: /is boarding\./,
        underway: /is out on /,
        "heading-in": /is heading in\./,
        home: /is back at the dock\./,
      }[id];
      await diver.goto(day.readyPath);
      await expect(diver.getByText(sentence).first()).toBeVisible();
      shots.push(await snap(diver, index, id, "diver"));
      if (id === "home") {
        // The shop home's station for this boat, read rather than asserted:
        // at the scheduled end the station still says "Still out" for the
        // standing one-hour late-arrival buffer, whatever the crew tapped, and
        // the transcript records what a staffer would see at that moment.
        await staff.goto(shopPath());
        // A station is a `SectionCard as="li"` (DayStation.tsx).
        const station = staff.locator("li").filter({ hasText: SEEDED_DEPARTURE_TITLE }).first();
        await expect(station).toBeVisible();
        const reading = (await station.locator("p").nth(1).innerText()).replace(/\s+/g, " ").trim();
        shots.push(await snap(staff, index, id, "shop-home"));
        return { note: `shop home station reads: ${reading}`, screenshots: shots };
      }
      return { screenshots: shots };
    }

    case "roll-call-departure": {
      await advanceClock(at(id));
      await staff.goto(`${manifestPath()}?checkpoint=departure`);
      await offlineCopySaved(staff);
      const counted = await countEveryone(staff, { checkpoint: "departure" });
      expect(counted.boarded).toContain(DIVER_NAME);
      expect(counted.crewNames.length).toBeGreaterThan(0);
      day.boardedNames = counted.boarded;
      day.crewNames = counted.crewNames;
      await expect(staff.getByText(/^(\d+) of \1 people accounted for$/)).toBeVisible();
      return {
        note: `${counted.boarded.length} divers boarded, ${counted.notBoarded.length} recorded not boarded (${counted.notBoarded.join(", ") || "none"}), ${counted.crew} crew aboard`,
        screenshots: [await snap(staff, index, id)],
      };
    }

    case "roll-call-after-dives": {
      const shots: string[] = [];
      const notes: string[] = [];
      const checkpoints = day.timeline?.find((entry) => entry.id === id)?.at ?? [];
      for (const [dive, instant] of checkpoints.entries()) {
        await advanceClock(instant);
        await staff.goto(`${manifestPath()}?checkpoint=after_dive_${dive + 1}`);
        await offlineCopySaved(staff);
        // Between dives the crew say where the boat is — the one word with no
        // state of its own on the timeline.
        if (dive === 0) {
          await openDeckDetails(staff);
          const surface = staff.getByRole("button", { name: "Surface", exact: true });
          await surface.click();
          await expect(surface).toHaveAttribute("aria-pressed", "true");
        }
        const counted = await countEveryone(staff, {
          checkpoint: `after_dive_${dive + 1}`,
          onlyNames: day.boardedNames,
        });
        expect(counted.boarded).toEqual(expect.arrayContaining(day.boardedNames));
        expect(counted.crewNames).toEqual(expect.arrayContaining(day.crewNames));
        await expect(staff.getByText(/^(\d+) of \1 people accounted for$/)).toBeVisible();
        shots.push(await snap(staff, index, id, `dive-${dive + 1}`));
        notes.push(
          `after dive ${dive + 1}: ${counted.boarded.length} divers and ${counted.crew} crew back aboard`,
        );
      }
      return { note: notes.join("; "), screenshots: shots };
    }

    case "evening": {
      await advanceClock(at(id));
      await staff.goto(shopPath());
      // Station identity is its departure link; the export moved to Safety.
      // The completed roll call on the driven boat does not bring the seeded
      // dawn boat home. Have that crew report Home before claiming all boats.
      const stations = staff.getByRole("listitem").filter({
        has: staff.locator(`h3 a[href^="${shopPath()}/trips/"]`),
      });
      const driven = stations.filter({
        has: staff.locator(`a[href="${shopPath()}/trips/${day.tripId}"]`),
      });
      await expect(driven.getByText("All home", { exact: true })).toBeVisible();
      const otherBoats = await stations
        .filter({ hasText: /Still out/ })
        .locator("h3 a")
        .evaluateAll((links) =>
          links
            .map((link) => link.getAttribute("href"))
            .filter((href): href is string => href !== null),
        );
      for (const href of otherBoats) {
        if (tripIdFromPath(href) === day.tripId) continue;
        await staff.goto(`${href}/manifest`);
        await offlineCopySaved(staff);
        await openDeckDetails(staff);
        const home = staff
          .getByRole("button", { name: "Home", exact: true })
          .and(staff.locator("[aria-pressed]"));
        await home.click();
        await expect(home).toHaveAttribute("aria-pressed", "true");
      }
      await staff.goto(shopPath());
      await expect(stations.filter({ hasText: /All home/ }).first()).toBeVisible();
      await expect(stations.filter({ hasNotText: /All home/ })).toHaveCount(0);
      return {
        note: `${await stations.count()} departure station(s), every one "All home"`,
        screenshots: [await snap(staff, index, id)],
      };
    }

    case "recap-sent": {
      await advanceClock(at(id));
      const pass = await api.get("/api/cron/shop-tick?scan=recaps", {
        headers: { authorization: `Bearer ${E2E_CRON_SECRET}` },
        timeout: 60_000,
      });
      if (!pass.ok()) throw new Error(`recap pass failed: ${pass.status()} ${await pass.text()}`);
      const summary = recapPass.parse(await pass.json()).recaps;
      // A null scan is one that threw: the tick isolates it, so the 200 alone proves nothing.
      if (!summary) throw new Error("the recap scan failed inside the tick");
      if (!(summary.scanned >= 1)) {
        throw new Error(`the recap pass found nothing due: ${JSON.stringify(summary)}`);
      }
      // The simulation has no email provider, so the delivery row records
      // `not_configured` rather than a send; what the pass proves is that the
      // booking became due at its floor and was handled.
      return {
        note: `recap pass: ${Object.entries(summary)
          .map(([k, v]) => `${k} ${v}`)
          .join(
            ", ",
          )} (no email provider in the simulation, so delivery is recorded as not configured)`,
      };
    }

    case "recap-read": {
      await advanceClock(at(id));
      await diver.goto(day.readyPath);
      await expect(diver.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
      return { screenshots: [await snap(diver, index, id)] };
    }

    default:
      throw new Error(`no driver for state ${id}`);
  }
}

/**
 * Record everybody at one checkpoint on the Deck, the way the crew does: each
 * diver with a record control is recorded aboard; at departure a diver
 * *without* one (blocked, still on the dock) is recorded not boarded from
 * their own panel under "Not aboard…" — the two-step the manifest
 * insists on; then every crew member is recorded aboard. After a dive only the
 * divers who boarded are counted — a straggler who never got on the boat is
 * not "back aboard" because somebody's thumb slipped.
 */
async function countEveryone(
  page: Page,
  options: { checkpoint: string; onlyNames?: string[] },
): Promise<{ boarded: string[]; notBoarded: string[]; crew: number; crewNames: string[] }> {
  const find = page.locator('[data-deck-screen="find"]');
  const people = async (role: "Guest" | "Crew"): Promise<string[]> => {
    await page.getByRole("button", { name: "Find a person", exact: true }).click();
    await expect(find).toBeVisible();
    return find
      .locator("li")
      .filter({ hasText: role })
      .getByRole("button")
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") ?? ""));
  };
  const record = async (name: string): Promise<boolean> => {
    await openDeckPerson(page, name);
    const aboard = page.getByRole("button", { name: `Record ${name} aboard`, exact: true });
    if ((await aboard.count()) === 0) {
      return (
        (await page.getByRole("button", { name: `Undo ${name}’s record`, exact: true }).count()) > 0
      );
    }
    await aboard.click();
    await expect(
      page.locator('[data-deck-screen="receipt"]').getByRole("heading", { name, exact: true }),
    ).toBeVisible();
    return true;
  };
  const boarded: string[] = [];
  const notBoarded: string[] = [];
  const guests = await people("Guest");
  const crewNames = await people("Crew");
  for (const name of guests) {
    if (options.onlyNames && !options.onlyNames.includes(name)) continue;
    if (await record(name)) {
      boarded.push(name);
      continue;
    }
    if (options.checkpoint === "departure") {
      await page
        .getByRole("button", { name: staffCopy("manifest.deck.exception"), exact: true })
        .click();
      const row = page
        .locator("#roll-call-list > ul > li")
        .filter({ has: page.locator('button[aria-haspopup="dialog"]', { hasText: name }) })
        .filter({ visible: true });
      await openManifestPerson(row);
      const dialog = page.getByRole("dialog");
      const notBoard = dialog.getByRole("button", { name: "Mark not boarded" });
      await notBoard.evaluate((button) => button.scrollIntoView({ block: "center" }));
      await notBoard.click();
      const receipt = page.locator('[data-deck-screen="receipt"]');
      await expect(receipt.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(receipt.getByText("Staying ashore recorded", { exact: true })).toBeVisible();
      notBoarded.push(name);
    }
  }
  let crew = 0;
  for (const name of crewNames) {
    expect(await record(name)).toBe(true);
    crew += 1;
  }
  // The boat's own "Home" word (under Details) is a pressed-state toggle; the
  // Deck's way back to its home screen is the one that is not.
  await page
    .getByRole("button", { name: "Home", exact: true })
    .and(page.locator(":not([aria-pressed])"))
    .click();
  return { boarded, notBoarded, crew, crewNames };
}

/**
 * The thread's one status line, visible only. The diver's page lives for the
 * whole day, and React's `<Activity>` keeps the previous render of `/ready`
 * in the DOM for instant back-navigation — so the fleet's unfiltered
 * `threadStatus` (which counts) would see two of them here.
 */
function status(): Locator {
  return threadStatus(diver).filter({ visible: true });
}

async function statusText(): Promise<string> {
  return (await status().innerText()).replace(/\s+/g, " ").trim();
}

/** Move the server's clock and the browsers' clocks to `instant`, together. */
async function advanceClock(instant: Date): Promise<void> {
  const response = await api.post("/api/test/clock", { data: { now: instant.toISOString() } });
  if (!response.ok()) {
    throw new Error(
      `could not move the clock to ${instant.toISOString()}: ${response.status()} ${await response.text()}`,
    );
  }
  for (const context of [diverContext, staffContext]) {
    await context.addCookies([
      { name: BROWSER_CLOCK_COOKIE, value: instant.toISOString(), url: SIMULATION_BASE_URL },
    ]);
  }
}

async function serverNow(): Promise<Date> {
  const response = await api.get("/api/test/clock");
  const body = z.object({ now: z.string() }).parse(await response.json());
  return new Date(body.now);
}

/**
 * A browser context whose `Date` follows the simulated clock. The fleet pins
 * one instant in an init script (`e2e/fixtures.ts`); here the instant has to
 * move, so the script reads it from a cookie `advanceClock` rewrites on every
 * step — the same cookie-at-document-start pattern the fleet's offline switch
 * uses. Only argless `new Date()` / `Date.now()` are pinned; parsing and every
 * Date method are untouched. Third-party requests are answered the way the
 * fleet answers them, so no state waits on the outside world.
 */
async function newActorContext(): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: SIMULATION_BASE_URL,
    extraHTTPHeaders: { authorization: `Bearer ${E2E_TEST_ROUTE_SECRET}` },
    timezoneId: "America/New_York",
    colorScheme: "light",
    viewport: { width: 1279, height: 720 },
  });
  await pinBrowserClock(context, SIMULATION_DAY_START);
  // As `e2e/fixtures.ts` answers it: an empty page, never an aborted frame.
  await context.route("https://maps.google.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title></title>",
    }),
  );
  await context.route("https://fonts.googleapis.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "text/css", body: "" }),
  );
  await context.route("https://fonts.gstatic.com/**", (route) => route.abort());
  return context;
}

async function snap(page: Page, index: number, id: string, suffix = ""): Promise<string> {
  const name = screenshotName(index, id, suffix);
  await page.mouse.move(0, 0);
  // Put the window back at the top first. A state that clicked its way down the
  // page leaves it scrolled — a roll-call row scrolled into centre — and a `fullPage` shot of a scrolled page
  // renders every `position: sticky` element at the offset it is stuck at
  // rather than at rest. The staff header then lands in the middle of the
  // transcript's screenshot, lying across the content it was taken to show
  // (`13-day-closed.png` had it over the 11:00 station). `e2e/visual-harness.ts`
  // scrolls to the top for exactly this reason, and warns when a page scrolls
  // itself away again.
  await page.evaluate(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  });
  // One painted frame, not a sleep: the shot must not race the scroll it just
  // asked for, and a frame is the bound that says the scroll has been rendered.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await page.screenshot({
    path: path.join(SIMULATION_OUT_DIR, name),
    fullPage: true,
    animations: "disabled",
  });
  return name;
}

function writeTranscript(): void {
  const results = DAY_STATES.map(
    (state) =>
      day.results.get(state.id) ?? {
        id: state.id,
        label: state.label,
        status: "not-attempted" as const,
      },
  );
  writeFileSync(
    path.join(SIMULATION_OUT_DIR, "day.md"),
    renderTranscript({
      shopSlug: SIMULATION_SHOP_SLUG,
      timeZone: DEMO_SHOP_TIMEZONE,
      dayStart: SIMULATION_DAY_START,
      startedAt: day.startedAt,
      finishedAt: new Date(),
      results,
    }),
  );
}

function shopPath(): string {
  return `/shop/${SIMULATION_SHOP_SLUG}`;
}

function manifestPath(): string {
  return `${shopPath()}/trips/${day.tripId}/manifest`;
}

function tripIdFromPath(href: string): string {
  const id = href.match(/\/trips\/([0-9a-f-]+)/i)?.[1];
  if (!id) throw new Error(`could not read a trip id from "${href}"`);
  return id;
}

const shopClock = new Intl.DateTimeFormat("en-US", {
  timeZone: DEMO_SHOP_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
function shopTime(instant: Date): string {
  return shopClock.format(instant);
}
