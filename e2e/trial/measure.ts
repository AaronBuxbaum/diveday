import { appendFileSync } from "node:fs";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { DEMO_TODAY_TRIP_ID } from "../../src/db/seed/identifiers";
import { signInAsOwner, staff } from "../helpers";
import { createTrip } from "../trip-page-helpers";

const ORIGIN = process.env.TRIAL_ORIGIN ?? "";
const KEY = process.env.TRIAL_ACCESS_KEY ?? "";
const QUIET_MINUTES = (process.env.TRIAL_QUIET_MINUTES ?? "2,10,20").split(",").map(Number);
const MANIFEST = `/shop/blue-mantis/trips/${DEMO_TODAY_TRIP_ID}/manifest?checkpoint=after_dive_1`;
const PAGES = ["/", "/product", "/pricing", "/s/blue-mantis", "/sign-in"];

const report: string[] = [];
const ms = (value: number) => `${Math.round(value)} ms`;
const middle = (values: readonly number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;

async function visit(path: string) {
  const started = performance.now();
  const response = await fetch(ORIGIN + path, { headers: { cookie: `diveday-trial=${KEY}` } });
  const decoder = new TextDecoder();
  let text = "";
  let first = 0;
  let heading = 0;
  for await (const chunk of response.body ?? []) {
    first ||= performance.now() - started;
    text += decoder.decode(chunk, { stream: true });
    if (!heading && text.includes("<h1")) heading = performance.now() - started;
  }
  return { status: response.status, text, first, heading, whole: performance.now() - started };
}

async function opened(browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  await context.addCookies([{ name: "diveday-trial", value: KEY, url: ORIGIN }]);
  return context.newPage();
}

test.describe.configure({ mode: "default" });

test.afterAll(() => {
  const text = `${report.join("\n")}\n`;
  process.stdout.write(`\n${text}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
});

test("everyday pages", async () => {
  report.push(
    "### Everyday pages, ten visits each",
    "| Page | First byte, middle | Heading, middle | Heading, slowest |",
    "| --- | ---: | ---: | ---: |",
  );
  for (const path of PAGES) {
    await visit(path);
    const visits = [];
    for (let i = 0; i < 10; i += 1) visits.push(await visit(path));
    expect(visits.map(({ status }) => status)).toEqual(visits.map(() => 200));
    expect(Math.min(...visits.map(({ heading }) => heading))).toBeGreaterThan(0);
    const headings = visits.map(({ heading }) => heading);
    report.push(
      `| ${path} | ${ms(middle(visits.map(({ first }) => first)))} | ${ms(middle(headings))} | ${ms(Math.max(...headings))} |`,
    );
  }
});

test("a burst, and a new trip on every copy", async ({ browser }) => {
  const page = await opened(browser);
  await signInAsOwner(page);
  const title = `Trial reef ${Date.now()}`;
  await createTrip(page, {
    title,
    date: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10),
    departsAt: "09:00",
    returnsAt: "12:00",
    capacity: 6,
  });
  const visits = await Promise.all(Array.from({ length: 60 }, () => visit("/s/blue-mantis")));
  const showing = visits.filter(({ text }) => text.includes(title)).length;
  const answered = visits.filter(({ status }) => status === 200).length;
  const slowest = Math.max(...visits.map(({ whole }) => whole));
  report.push(
    "### Sixty visits at once, straight after adding a trip",
    `${answered} of 60 answered, ${showing} of 60 showed the new trip, slowest ${ms(slowest)}.`,
  );
  await page.context().close();
});

test("roll call on two screens", async ({ browser }) => {
  const [recording, watching] = [await opened(browser), await opened(browser)];
  for (const page of [recording, watching]) {
    await signInAsOwner(page);
    await page.goto(MANIFEST);
  }
  const live = await watching.request.get(`/api/trips/${DEMO_TODAY_TRIP_ID}/manifest-live`);
  const waits: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    await recording.goto(MANIFEST);
    const record = recording.getByRole("button", { name: /^Record .+ aboard$/ }).first();
    await recording.getByRole("button", { name: staff("manifest.deck.find"), exact: true }).click();
    await recording.locator("#deck-flow ul").getByRole("button").nth(i).click();
    if (!(await record.isVisible())) continue;
    const reread = watching.waitForRequest(
      (request) => request.url().includes("/manifest?") && request.headers().rsc === "1",
      { timeout: 30_000 },
    );
    const tapped = performance.now();
    await record.click();
    await reread;
    waits.push(performance.now() - tapped);
  }
  report.push(
    "### One phone records a person; how long until the other re-reads",
    `Live messages ${live.status() === 200 ? "on" : `off (${live.status()})`}. ${waits.map(ms).join(", ") || "nobody left to record"}.`,
  );
  expect(live.status()).toBe(200);
  for (const page of [recording, watching]) await page.context().close();
});

for (const minutes of QUIET_MINUTES) {
  test(`first visit after ${minutes} quiet minutes`, async () => {
    test.setTimeout((minutes + 3) * 60_000);
    await new Promise((resolve) => setTimeout(resolve, minutes * 60_000));
    const marketing = await visit("/pricing");
    const shop = await visit("/s/blue-mantis");
    report.push(
      `### First visit after ${minutes} quiet minutes`,
      `/pricing heading in ${ms(marketing.heading)}, then /s/blue-mantis heading in ${ms(shop.heading)}.`,
    );
    expect([marketing.status, shop.status]).toEqual([200, 200]);
    expect(shop.heading).toBeGreaterThan(0);
  });
}
