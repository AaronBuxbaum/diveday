import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import { seedFacts } from "./shop-facts";

const staff = staffTranslator("en-US");

/**
 * A trip leader's group list end to end, through the real pages and actions:
 * the leader starts it, two divers join by the shared link and answer, the
 * leader sends it to the boat, and the boat's link shows both, prints, and
 * downloads. The real links travel only by email, so the `groupListLinks`
 * fact mints fresh ones for the list the browser started.
 */
const copy = diverTranslator("en-US");

test.use({ storageState: { cookies: [], origins: [] } });

test("a leader gets two divers ready and sends the boat their list", async ({ page, request }) => {
  test.setTimeout(120_000);
  const leaderEmail = `leader.${Date.now()}@example.com`;
  // The fleet's clock is frozen in July 2026 (`E2E_FROZEN_CLOCK`).
  const tripDate = "2026-08-15";

  await page.goto("/groups");
  await page.getByLabel(copy("groupList.start.name")).fill("Reef Rats");
  await page.getByLabel(copy("groupList.start.leaderName")).fill("Maya Chen");
  await page.getByLabel(copy("groupList.start.leaderEmail")).fill(leaderEmail);
  await page.getByLabel(copy("groupList.start.tripDate")).fill(tripDate);
  await page.getByLabel(copy("groupList.start.place")).fill("Key Largo");
  await page.getByRole("button", { name: copy("groupList.start.submit") }).click();
  await expect(page.getByRole("heading", { name: copy("groupList.sent.title") })).toBeVisible();

  const { joinPath, leaderPath } = factValue(
    await seedFacts(request, [{ name: "groupListLinks", leaderEmail }]),
    "groupListLinks",
  );

  // The first diver answers everything the boat asks.
  await page.goto(joinPath);
  await page.getByLabel(copy("groupList.join.fullName")).fill("Ana Ruiz");
  await page.getByLabel(copy("groupList.join.email")).fill(`ana.${Date.now()}@example.com`);
  await page.getByRole("button", { name: copy("groupList.join.submit") }).click();
  await expect(page).toHaveURL(/\/answers\//);
  await page.getByLabel(copy("groupList.answers.cardAgency")).selectOption("padi");
  await page.getByLabel(copy("groupList.answers.cardLevel")).selectOption("advanced_open_water");
  await page.getByLabel(copy("groupList.answers.cardNumber")).fill("1803A2291");
  await page.getByLabel(copy("groupList.answers.nitroxYes")).check();
  await page.getByLabel(copy("groupList.answers.lastDive")).fill("2026-05");
  await page.getByLabel(copy("groupList.answers.gearOwn")).check();
  await page.locator("input[name=emergencyName]").fill("Luis Ruiz");
  await page.locator("input[name=emergencyPhone]").fill("+1 305 555 0142");
  await page.getByRole("button", { name: copy("groupList.answers.submit") }).click();
  await expect(page.getByText(copy("groupList.answers.savedReady"))).toBeVisible();

  // The second saves only part of it.
  await page.goto(joinPath);
  await page.getByLabel(copy("groupList.join.fullName")).fill("Ben Okafor");
  await page.getByLabel(copy("groupList.join.email")).fill(`ben.${Date.now()}@example.com`);
  await page.getByRole("button", { name: copy("groupList.join.submit") }).click();
  await expect(page).toHaveURL(/\/answers\//);
  await page.getByLabel(copy("groupList.answers.nitroxNo")).check();
  await page.getByRole("button", { name: copy("groupList.answers.submit") }).click();
  await expect(page.getByText(/^Saved\. Still missing:/)).toBeVisible();

  // The leader sees one ready of two, and sends the list.
  await page.goto(leaderPath);
  await expect(page.getByTestId("group-ready-count")).toHaveText(
    copy("groupList.leader.readyCount", { ready: 1, total: 2 }),
  );
  await expect(page.getByTestId("group-diver-row")).toHaveCount(2);
  await page.getByLabel(copy("groupList.leader.boatEmail")).fill("trips@blueheron.example.com");
  await page.getByRole("button", { name: copy("groupList.leader.boatSubmit") }).click();
  await expect(page.getByText(copy("groupList.leader.done.sent"))).toBeVisible();

  // The boat's link shows both divers, prints, and downloads.
  const { boatPath } = factValue(
    await seedFacts(request, [{ name: "groupListLinks", leaderEmail }]),
    "groupListLinks",
  );
  await page.goto(boatPath);
  await expect(page.getByTestId("boat-diver-row")).toHaveCount(2);
  await expect(
    page.getByRole("rowheader", { name: staff("settings.diverMessages.sample.diverName") }),
  ).toBeVisible();
  await expect(page.getByRole("rowheader", { name: "Ben Okafor" })).toBeVisible();
  await expect(page.getByRole("button", { name: copy("groupList.boat.print") })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".paper-sheet")).toBeVisible();
  await page.emulateMedia({ media: "screen" });
  const csv = await request.get(`${boatPath}/csv`);
  expect(csv.ok()).toBe(true);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  const body = await csv.text();
  expect(body).toContain("Ana Ruiz");
  expect(body).toContain("Ben Okafor");
});

test("a boat's link after its trip shows the dead-link card", async ({ page, request }) => {
  const { boatPath } = factValue(
    await seedFacts(request, [
      { name: "groupListScene", leaderEmail: `old.${Date.now()}@example.com`, daysOut: -20 },
    ]),
    "groupListScene",
  );
  await page.goto(boatPath);
  await expect(page.getByRole("heading", { name: copy("common.deadLinkHeading") })).toBeVisible();
  expect((await request.get(`${boatPath}/csv`)).status()).toBe(404);
});
