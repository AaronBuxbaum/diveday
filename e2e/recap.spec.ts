import sharp from "sharp";
import { z } from "zod";
import { AFTER_STATE_TEST_IDS } from "../src/app/(token)/ready/[token]/_components/after-state-test-ids";
import { DEMO_RECAP_BOOKING_ID } from "../src/db/seed/identifiers";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { signRecapToken } from "../src/lib/after-the-dive/recap-links";
import { text } from "../src/test/narrow";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import { openRecapDoor, openSettingsRow, signOut } from "./helpers";
import { guestAction, openBookingActions, rosterRow } from "./roster-helpers";
import { seedFacts } from "./shop-facts";

const diver = diverTranslator("en-US");
const staffCopy = staffTranslator("en-US");

const photoUnsupportedCopy = diverTranslator("en-US")("recap.photoUnsupported");

const savedPendingCopy = diverTranslator("en-US")("reviews.savedPending");
const didNotDiveBodyCopy = diverTranslator("en-US")("recap.didNotDiveBody");

// A public signed-token surface: it must fail closed on a bad or forged token.
// Happy-path rendering is covered by src/features/after-the-dive/recap/store.test.ts.
test("a tampered recap token reveals nothing", async ({ page }) => {
  await page.goto("/recap/not-a-real-token");
  await expect(page.getByRole("heading", { name: /This link no longer works/ })).toBeVisible();
});

test("an oversize recap photo is rejected client-side before it ever reaches the server (CR-011)", async ({
  page,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();

  await openRecapDoor(page, "photos");
  const photoInput = page.locator('input[name="photo"]').filter({ visible: true });
  await photoInput.setInputFiles({
    name: "recap.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.alloc(6 * 1024 * 1024), // over the 5 MB recap-photo limit
  });
  await expect(page.getByRole("alert").filter({ hasText: "over 5 MB" })).toBeVisible();
  // The picker itself is cleared, so a submit right after cannot carry the oversize file.
  await expect(photoInput).toHaveValue("");
});

test.describe("as owner", () => {
  signedInAsOwner();

  // story: RECAP-01
  test("the external review ask appears once, right after any on-page rating (task 57, #2095)", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings");
    await openSettingsRow(page, "Review link");
    await page
      .getByLabel("Review link (optional)", { exact: true })
      .fill("https://g.page/r/blue-mantis/review");
    await page.getByRole("button", { name: staffCopy("settings.main.reviewLink.submit") }).click();
    await expect(page.getByText(staffCopy("settings.main.notice.reviewUrlSaved"))).toBeVisible();
    await signOut(page);

    // A review link is configured, but nothing was just submitted.
    await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
    await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
    await expect(page.getByRole("link", { name: diver("recap.externalReviewCta") })).toHaveCount(0);

    // Any rating gets the ask: offering it only after a good rating is review
    // gating, which Google's review policy forbids.
    await page.getByRole("radio", { name: "3 out of 5 stars" }).check();
    await page.getByRole("button", { name: diver("reviews.submit") }).click();
    await expect(page.getByText(diver("reviews.savedPublished"))).toBeVisible();
    await expect(page.getByText(diver("recap.externalReviewHeading"))).toBeVisible();
    const reviewLink = page.getByRole("link", { name: diver("recap.externalReviewCta") });
    await expect(reviewLink).toBeVisible();
    await expect(reviewLink).toHaveAttribute("href", "https://g.page/r/blue-mantis/review");
    await expect(reviewLink).toHaveAttribute("target", "_blank");

    // A one-time follow-up: a reload drops it.
    await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
    await expect(page.getByRole("link", { name: diver("recap.externalReviewCta") })).toHaveCount(0);
  });
});

test("the recap link hands out no share affordance, and its unfurl card reveals nothing for a bad token (task 59)", async ({
  page,
  request,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
  // No share button: this surface also answers on `/ready`, whose URL is a bearer
  // capability that can cancel the booking.
  await expect(page.getByRole("button", { name: /Share this recap|Link copied/ })).toHaveCount(0);

  // The e2e build runs `images.unoptimized` because sharp's re-encodes are not
  // bit-reproducible; an optimizer answering here means every photo baseline is a coin flip.
  const optimized = await request.get(
    "/_next/image?url=%2Fdive-sites%2FAtlanticGoliathGrouper.jpg&w=640&q=75",
  );
  expect(
    optimized.status(),
    "the e2e build serves originals — an answering optimizer means images.unoptimized was lost",
  ).toBe(404);

  // The card renders even for a dead token. Its URL is read from the page: a
  // route-group file gets a hashed `opengraph-image-<hash>` name, so the bare path 404s.
  const advertised = await page.locator('meta[property="og:image"]').getAttribute("content");
  expect(advertised, "the recap page advertises its unfurl card").toBeTruthy();
  const cardPath = new URL(text(advertised), "http://x").pathname.replace(
    /\/recap\/[^/]+\//,
    "/recap/not-a-real-token/",
  );
  const res = await request.get(cardPath);
  expect(res.ok()).toBe(true);
  expect(res.headers()["content-type"]).toContain("image/png");
  // A severed stream can still arrive as a 200 with an empty body, so the bytes
  // are the assertion that actually distinguishes a rendered card.
  expect((await res.body()).length).toBeGreaterThan(1000);
});

/** Moderation is disclosed by the post-submit notice, not a standing hint. */
test("comment moderation is disclosed when the words land (task 54)", async ({ page }) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await page.getByRole("radio", { name: "5 out of 5 stars" }).check();
  await page
    .getByLabel(diver("reviews.commentLabel"))
    .fill("Third time out with this crew and the best one yet.");
  await page.getByRole("button", { name: diver("reviews.submit") }).click();

  await expect(page.getByText(savedPendingCopy)).toBeVisible();
});

test("a booking canceled after the recap page loaded gets an honest notice, not a lie about a bad rating or a bad file (task 56)", async ({
  page,
  request,
  staffStorageState,
  workerBaseURL,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();

  // Staff cancel from a separate context; the diver's open tab does not know yet.
  const staffContext = await page
    .context()
    .browser()
    ?.newContext({ baseURL: workerBaseURL, storageState: await staffStorageState("owner") });
  if (!staffContext) throw new Error("could not open a second browser context");
  const staffPage = makeActivitySafe(await staffContext.newPage());
  // A guarded read-only fixture endpoint, instead of walking the directory to find the trip.
  const fixture = await request.get("/api/test/demo-recap-trip");
  expect(fixture.status()).toBe(200);
  const { tripId } = z.object({ tripId: z.string() }).parse(await fixture.json());
  expect(tripId).toMatch(/^[0-9a-f-]{36}$/i);
  await staffPage.goto(`/shop/blue-mantis/trips/${tripId}`);
  const diverRow = await rosterRow(staffPage, "Priya Sharma");
  // Two-tap InlineConfirm, not a native dialog: the first tap only arms it.
  await openBookingActions(diverRow);
  await guestAction(diverRow, "Cancel booking");
  await diverRow
    .getByRole("button", { name: staffCopy("trips.roster.removeBookingConfirmButton") })
    .click();
  await expect(staffPage).toHaveURL(
    (url) =>
      url.pathname === `/shop/blue-mantis/trips/${tripId}` &&
      url.searchParams.get("notice") === "booking-removed",
  );
  await expect(staffPage.getByRole("status")).toContainText(
    staffCopy("divers.file.sentKind.booking_cancelled"),
  );
  await staffContext.close();

  // The page fails closed but still says something true ("didn't sail"), not
  // "pick a rating and try again".
  await page.getByRole("radio", { name: "5 out of 5 stars" }).check();
  await page.getByRole("button", { name: diver("reviews.submit") }).click();
  await expect(
    // For a no-show the boat did sail, without them.
    page.getByText(didNotDiveBodyCopy),
  ).toBeVisible();

  // Opened cold: a recap token is signed, not stored, so there is no fresh link
  // to ask the shop for.
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.getByText(diver("recap.noRecapBody"))).toBeVisible();
  await expect(page.getByText(/fresh link/i)).toHaveCount(0);
  await expect(page.getByText("Blue Mantis")).toBeVisible();
});

test("a whole pick of photos submits in one request, not one page reload per photo (task 55)", async ({
  page,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await openRecapDoor(page, "photos");
  const photoInput = page.locator('input[name="photo"]').filter({ visible: true });
  await expect(photoInput).toHaveAttribute("multiple", "");

  // The reveal is CSS off the input's own `:valid`, so only a real browser can prove it.
  await expect(page.getByRole("button", { name: diver("recap.addToMyRecap") })).toBeHidden();
  await expect(page.getByPlaceholder(diver("recap.captionLabel"))).toBeHidden();

  // Real JPEGs: the server validates content, and a fake buffer dies on a format
  // rejection before the no-blob-storage branch.
  const jpeg = async (rgb: { r: number; g: number; b: number }) =>
    sharp({ create: { width: 20, height: 15, channels: 3, background: rgb } })
      .jpeg()
      .toBuffer();
  await photoInput.setInputFiles([
    { name: "one.jpg", mimeType: "image/jpeg", buffer: await jpeg({ r: 20, g: 90, b: 160 }) },
    { name: "two.jpg", mimeType: "image/jpeg", buffer: await jpeg({ r: 160, g: 90, b: 20 }) },
  ]);
  await expect(page.getByPlaceholder(diver("recap.captionLabel"))).toBeVisible();
  await page.getByRole("button", { name: diver("recap.addToMyRecap") }).click();
  // The e2e fleet has no blob storage, so even a real photo lands here; the point
  // is one submit, one notice for the whole batch.
  await expect(page.getByText(photoUnsupportedCopy)).toBeVisible();
});

test("the day's facts render once, inside the one record a diver keeps", async ({ page }) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  const record = page.getByTestId("dive-record");
  await expect(record.getByRole("heading", { name: diver("recap.logbookHeading") })).toBeVisible();
  await expect(record.getByRole("button", { name: /Print log entry/i })).toBeVisible();
  // "Recorded by", never "Verified": DiveDay verifies nothing about the dive, so
  // the card states no dive count or depth.
  await expect(page.getByText(/Recorded by/i).filter({ visible: true })).toBeVisible();
  await expect(page.getByText(/dives? logged/i)).toHaveCount(0);
  await expect(record.getByText(/Max depth/i)).toHaveCount(0);
  await expect(record.getByTestId(AFTER_STATE_TEST_IDS.computerDives)).toHaveCount(0);
  const recordings = page.getByTestId(AFTER_STATE_TEST_IDS.computerDives);
  const t = diverTranslator("en-US");
  await expect(recordings.getByRole("heading", { name: t("recap.profile.heading") })).toBeVisible();
  await expect(recordings.getByText(t("recap.profile.unlinked"))).toBeVisible();
  await expect(recordings.getByText(/Max depth/i)).toHaveCount(1);
  await expect(recordings.getByRole("heading", { level: 3 })).toContainText(/\d{4}/);

  // ADR 20260827-the-divers-thread, decision 4: conditions and sites show once.
  await expect(page.getByTestId("dive-record-conditions").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByTestId("dive-record-sites").filter({ visible: true })).toHaveCount(1);
  await expect(record.getByTestId("dive-record-conditions")).toHaveCount(1);
  await expect(record.getByTestId("dive-record-sites")).toHaveCount(1);

  // What prints is the logbook sheet, never the screen.
  await page.evaluate(() => {
    window.print = () => {};
  });
  await record.getByRole("button", { name: /Print log entry/i }).click();
  const sheet = page.locator(".paper-sheet");
  // A signature line where the shop has evidence the diver came, "Not yet
  // confirmed" where it has none: never a bare clock-only line to sign.
  await expect(
    sheet
      .getByTestId("dive-record-print-signature")
      .or(sheet.getByTestId("dive-record-print-unconfirmed")),
  ).toBeVisible();
  await expect(sheet.getByTestId("dive-record-sites")).toHaveCount(1);
  await expect(sheet.getByTestId(AFTER_STATE_TEST_IDS.computerDives)).toHaveCount(0);
  await expect(sheet.getByText("Shearwater Perdix")).toHaveCount(0);
  await expect(sheet.locator("button, a, input, textarea, form")).toHaveCount(0);
  await expect(page.getByTestId("dive-record")).toHaveCount(0);
  await page.getByRole("button", { name: diver("recap.paperBack") }).click();
  await expect(page.getByTestId("dive-record")).toBeVisible();
  await expect(recordings).toBeVisible();
});

/**
 * Pinned exactly: every word is a claim about a diver's body. No line before
 * dives are logged; "minimum" because the preflight interval lowers DCS risk
 * without removing it; "with us" because only dives booked here are visible.
 */
test("the after-state names the earliest flight, once the crew has logged the day (N-04)", async ({
  page,
  request,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("heading", { name: diver("recap.logbookHeading") })).toBeVisible();
  await expect(page.getByTestId(AFTER_STATE_TEST_IDS.flySafe)).toHaveCount(0);

  await seedFacts(request, ["diveTimes"]);
  await page.reload();
  await expect(page.getByTestId(AFTER_STATE_TEST_IDS.flySafe)).toHaveText(
    "Blue Mantis Divers asks you to wait at least until Wednesday 6:10 PM before flying: 24 hours after your last dive with us, following DAN’s guidance.",
  );
});

/**
 * With a sentinel typed into the "stays on your phone" box, nothing the page
 * sends contains it. The download event says the save finished, so no timing guess.
 */
test("the line a diver writes for themselves never reaches the network (D33)", async ({ page }) => {
  const SENTINEL = "PrivateLineSentinel7742";
  const seen: string[] = [];
  page.on("request", (request) => {
    seen.push(request.url());
    seen.push(JSON.stringify(request.headers()));
    const body = request.postData();
    if (body) seen.push(body);
  });

  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
  await page.getByLabel(diver("recap.saveImage.lineLabel")).fill(SENTINEL);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: diver("recap.saveImage.save") }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.png$/);

  expect(seen.filter((entry) => entry.includes(SENTINEL))).toEqual([]);

  await page.reload();
  await expect(page.getByLabel(diver("recap.saveImage.lineLabel"))).toHaveValue("");
});

/**
 * A pulse reaches the owner's panel, not a captain's, appears on no public
 * surface, and withdrawing it takes it off the panel. The shop is read on a
 * disposable staff context so the diver page is never rendered to a session.
 */
test("a private pulse reaches the shop, appears nowhere public, and can be taken back (D40)", async ({
  page,
  browser,
  workerBaseURL,
  staffStorageState,
}) => {
  // Three contexts and six navigations; the default 15s is not enough.
  test.setTimeout(60_000);
  const NOTE = "PulseNoteSentinel8815";
  const staffContext = await browser.newContext({
    baseURL: workerBaseURL,
    storageState: await staffStorageState("owner"),
  });
  const staff = makeActivitySafe(await staffContext.newPage());

  try {
    await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
    await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
    await openRecapDoor(page, "pulse");
    // The chips wrap a visually-hidden checkbox, so the label is what a person taps.
    await page.getByText(diver("recap.pulseGear"), { exact: true }).click();
    await page.getByLabel(diver("recap.pulseNoteLabel")).fill(NOTE);
    await page.getByRole("button", { name: diver("recap.pulseSubmit") }).click();
    await expect(page.getByText("Blue Mantis Divers has it.")).toBeVisible();

    // A pulse is not a review: neither the schedule's review strip nor the archive shows it.
    await page.goto("/s/blue-mantis");
    await expect(page.getByText(NOTE)).toHaveCount(0);
    await page.goto("/s/blue-mantis/reviews");
    await expect(page.getByText(NOTE)).toHaveCount(0);

    await staff.goto("/shop/blue-mantis/reviews");
    await expect(
      staff.getByRole("heading", { name: staffCopy("reviews.pulseTitle") }),
    ).toBeVisible();
    await expect(staff.getByText(NOTE)).toBeVisible();

    // Asserted here because this is the only pass in the suite where an open pulse exists to hide.
    const captainContext = await browser.newContext({
      baseURL: workerBaseURL,
      storageState: await staffStorageState("captain"),
    });
    try {
      const captain = makeActivitySafe(await captainContext.newPage());
      await captain.goto("/shop/blue-mantis/reviews");
      await expect(
        captain.getByRole("heading", { level: 1, name: staffCopy("shared.shopSections.inbox") }),
      ).toBeVisible();
      await expect(
        captain.getByRole("heading", { name: staffCopy("reviews.pulseTitle") }),
      ).toHaveCount(0);
      await expect(captain.getByText(NOTE)).toHaveCount(0);
    } finally {
      await captainContext.close();
    }

    await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
    await page.getByRole("button", { name: diver("recap.pulseWithdraw") }).click();
    await expect(page.getByText(/Taken back/)).toBeVisible();
    // Withdrawal is a soft delete that only takes it off the panel, so the
    // confirmation must not claim the shop "can't see it".
    await expect(page.getByText(/can.t see it/)).toHaveCount(0);

    await staff.goto("/shop/blue-mantis/reviews");
    await expect(staff.getByRole("heading", { name: staffCopy("reviews.pulseTitle") })).toHaveCount(
      0,
    );
  } finally {
    await staffContext.close();
  }
});
