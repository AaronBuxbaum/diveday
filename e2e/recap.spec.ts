import sharp from "sharp";
import { AFTER_STATE_TEST_IDS } from "../src/app/(token)/ready/[token]/_components/after-state-test-ids";
import { DEMO_RECAP_BOOKING_ID } from "../src/db/seed/identifiers";
import { diverTranslator } from "../src/i18n/messages";
import { signRecapToken } from "../src/lib/after-the-dive/recap-links";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import {
  guestAction,
  openBookingActions,
  openRecapDoor,
  openSettingsRow,
  rosterRow,
  signOut,
} from "./helpers";
import { seedFacts } from "./shop-facts";

const photoUnsupportedCopy = diverTranslator("en-US")("recap.photoUnsupported");

const savedPendingCopy = diverTranslator("en-US")("reviews.savedPending");
const didNotDiveBodyCopy = diverTranslator("en-US")("recap.didNotDiveBody");

// The recap page (`/recap/[token]`) is a public, signed-token diver surface, the
// same shape as the readiness page: it must fail closed on a bad or forged
// token and reveal nothing. The happy-path rendering is covered by the
// getRecapPageData integration tests (src/features/after-the-dive/recap/store.test.ts); here we prove the
// route is wired and the fail-closed notice shows.
//
// Since slice 7d (ADR 20260827-the-divers-thread, decision 4) this URL renders
// the *thread's after-state* rather than a page of its own — the same surface
// `/ready` shows once the boat is home. So the greeting is the thread's
// welcome-home line, the day's facts render once inside the dive record, and
// photos and the tip sit behind quiet doors that have to be opened before
// their forms are reachable.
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
  // Rejected client-side: the picker itself is cleared, not just annotated —
  // a submit right after cannot silently carry the oversize file.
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
    await page.getByRole("button", { name: "Save review link" }).click();
    await expect(page.getByText("Review link saved")).toBeVisible();
    await signOut(page);

    // A review link is configured, but nothing was just submitted — no second
    // ask stacked underneath the on-page form.
    await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
    await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "Leave a public review" })).toHaveCount(0);

    // Any rating gets the one merged ask, folded into the success state: a
    // 3-star diver is offered the public review exactly as a 5-star one is.
    // Offering it only after a good rating is review gating, which Google's
    // review policy forbids (issue #2095).
    await page.getByRole("radio", { name: "3 out of 5 stars" }).check();
    await page.getByRole("button", { name: "Leave my review" }).click();
    await expect(page.getByText("Thanks. Your rating is up.")).toBeVisible();
    // Read as text, not as a heading: slice 7d folded this second ask into the
    // after-state's run of ledger doors, where the label is a `<p>` inside the
    // `<li>` rather than a heading of its own. The ask, its link and where the
    // link goes are all unchanged — the three assertions below still hold.
    await expect(page.getByText("Share it on Google too")).toBeVisible();
    const reviewLink = page.getByRole("link", { name: "Leave a public review" });
    await expect(reviewLink).toBeVisible();
    await expect(reviewLink).toHaveAttribute("href", "https://g.page/r/blue-mantis/review");
    await expect(reviewLink).toHaveAttribute("target", "_blank");

    // Reloading the page (nothing "just submitted" on this request) drops the
    // ask again — it is a one-time follow-up, not a durable section.
    await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
    await expect(page.getByRole("link", { name: "Leave a public review" })).toHaveCount(0);
  });
});

test("the recap link hands out no share affordance, and its unfurl card reveals nothing for a bad token (task 59)", async ({
  page,
  request,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
  // **No share-this-page button, deliberately** (slice 7d). This surface also
  // answers on `/ready`, whose URL is a bearer capability that can cancel the
  // booking and move its refund — so a control that hands the current page to
  // a group chat cannot exist on one of two URLs rendering one surface. The
  // keepsake's own shareable artifact, with no bearer URL in it, is issue
  // #1081.
  await expect(page.getByRole("button", { name: /Share this recap|Link copied/ })).toHaveCount(0);

  // This request used to *prime* the optimizer, deliberately: `next/image`'s
  // optimizer disables libvips' SVG loader process-wide the first time it runs,
  // and satori's output is SVG — so before src/features/public-site/og-rasterizer.ts that
  // ordering took the card down (ADR 20260804-og-svg-rasterizer), and forcing
  // it here removed the luck of which earlier test happened to optimize an
  // image. The e2e build now runs `images.unoptimized` (next.config.ts):
  // sharp's lossy re-encodes are not bit-reproducible between runs, so every
  // optimized photo was a permanent visual-regression coin flip. With no
  // optimizer there is no sharp-first ordering to force — the hazard itself is
  // production-only now, and `src/features/public-site/og-rasterizer.test.ts` (which was always
  // the deterministic guard; this prime skipped itself on a warm cache) is
  // what holds it. What this asserts instead is that the determinism flag is
  // actually on: an optimizer that starts answering here means the e2e build
  // lost `unoptimized` and every photo baseline is a coin flip again.
  const optimized = await request.get(
    "/_next/image?url=%2Fdive-sites%2FAtlanticGoliathGrouper.jpg&w=640&q=75",
  );
  expect(
    optimized.status(),
    "the e2e build serves originals — an answering optimizer means images.unoptimized was lost",
  ).toBe(404);

  // A generic-content unfurl card renders even for a token that verifies to
  // nothing — no distinguishing a dead link from a real one at the image
  // layer either.
  //
  // The card's URL is the one the page advertises, not a hand-built one: a file in
  // a route group (`src/app/(token)/`) gets a hashed `opengraph-image-<hash>` name
  // from Next, so the unhashed path 404s. Read it from the valid link's og:image
  // and put the bad token in its place.
  const advertised = await page.locator('meta[property="og:image"]').getAttribute("content");
  expect(advertised, "the recap page advertises its unfurl card").toBeTruthy();
  const cardPath = new URL(advertised as string, "http://x").pathname.replace(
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

/**
 * **Comment moderation is disclosed at the moment it becomes true** (task 54,
 * rewritten 2026-09-17).
 *
 * A standing hint above the box — "Ratings post right away; the shop reads
 * written words first." — said the mechanism before anything had happened, to
 * every diver, forever (copy-restraint #2 and #5). The outcome is what a
 * reader needs and `reviews.savedPending` already carries it, in the same
 * words, on the render that follows the submit. So this pins the sentence that
 * does the work rather than the one that described the rule.
 */
test("comment moderation is disclosed when the words land, not as a standing hint (task 54)", async ({
  page,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  // Nothing explains the rule before there is anything to apply it to.
  await expect(
    page.getByText("Ratings post right away; the shop reads written words first."),
  ).toHaveCount(0);

  await page.getByRole("radio", { name: "5 out of 5 stars" }).check();
  await page
    .getByLabel("Anything you’d tell another diver?")
    .fill("Third time out with this crew and the best one yet.");
  await page.getByRole("button", { name: "Leave my review" }).click();

  // A rating alone posts; written words wait, and the diver is told so here.
  await expect(page.getByText(savedPendingCopy)).toBeVisible();
});

test("a booking canceled after the recap page loaded gets an honest notice, not a lie about a bad rating or a bad file (task 56)", async ({
  page,
  request,
  staffStorageState,
  workerBaseURL,
}) => {
  // The diver's page loads while the booking is still active — the review
  // and photo forms render normally.
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();

  // Staff cancel the booking from a second, separately-authenticated
  // context — the diver's already-open tab (and its bound server actions)
  // has no idea yet, the exact race the code comments call out.
  const staffContext = await page
    .context()
    .browser()
    ?.newContext({ baseURL: workerBaseURL, storageState: await staffStorageState("owner") });
  if (!staffContext) throw new Error("could not open a second browser context");
  const staffPage = makeActivitySafe(await staffContext.newPage());
  // Resolve the seeded booking's canonical trip id through a guarded,
  // read-only fixture endpoint instead of spending the test budget walking
  // the diver directory and story to rediscover the same database relation.
  const fixture = await request.get("/api/test/demo-recap-trip");
  expect(fixture.status()).toBe(200);
  const { tripId } = (await fixture.json()) as { tripId: string };
  expect(tripId).toMatch(/^[0-9a-f-]{36}$/i);
  await staffPage.goto(`/shop/blue-mantis/trips/${tripId}`);
  const diverRow = await rosterRow(staffPage, "Priya Sharma");
  // Removing a seat is administrative rather than the work of the day, so it
  // sits behind the card's own "Details" disclosure.
  // Two-tap InlineConfirm, not a native dialog: the first tap only arms it.
  await openBookingActions(diverRow);
  await guestAction(diverRow, "Cancel booking");
  await diverRow.getByRole("button", { name: "Yes, cancel booking" }).click();
  await expect(staffPage).toHaveURL(
    (url) =>
      url.pathname === `/shop/blue-mantis/trips/${tripId}` &&
      url.searchParams.get("notice") === "booking-removed",
  );
  await expect(staffPage.getByRole("status")).toContainText("Booking canceled");
  await staffContext.close();

  // Back on the diver's still-open page: submitting the rating now hits a
  // booking that never sailed. `getRecapPageData` fails the whole page
  // closed the same way it does for a bad token — but this branch still
  // says something true ("didn't sail"), not "pick a rating and try again"
  // forever, and not a made-up file-format complaint either.
  await page.getByRole("radio", { name: "5 out of 5 stars" }).check();
  await page.getByRole("button", { name: "Leave my review" }).click();
  await expect(
    // Reworded deliberately, and the page says so at the branch: for a no-show
    // the boat *did* sail, without them, so the sentence stopped claiming
    // otherwise.
    page.getByText(didNotDiveBodyCopy),
  ).toBeVisible();

  // The same dead booking opened *cold*, with no `?review=`/`?photo=` on the
  // URL — the branch a diver reaches by tapping the recap link in an old
  // email rather than by submitting something. It used to say "Ask your dive
  // shop for a fresh link", which is advice nobody can act on: a recap token
  // is signed rather than stored and has deliberately no self-serve rescue
  // (issue #850), and for a booking that was cancelled or not boarded there is
  // no recap for the shop to send either (issue #1334).
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.getByText("There’s no recap for this booking.")).toBeVisible();
  await expect(page.getByText(/fresh link/i)).toHaveCount(0);
  // What replaced the dead advice: the shop's own name and contact, which is
  // what a diver who thinks this is wrong actually needs.
  await expect(page.getByText("Blue Mantis")).toBeVisible();
});

test("a whole pick of photos submits in one request, not one page reload per photo (task 55)", async ({
  page,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await openRecapDoor(page, "photos");
  const photoInput = page.locator('input[name="photo"]').filter({ visible: true });
  await expect(photoInput).toHaveAttribute("multiple", "");

  // **One standing control in the door** (2026-09-17 design review). The
  // caption and the submit can do nothing until a file exists, so they are not
  // on screen until one does. The reveal is CSS off the input's own `:valid`,
  // which is why only a real browser can prove it.
  await expect(page.getByRole("button", { name: "Add to my recap" })).toBeHidden();
  await expect(page.getByPlaceholder("Add a caption (optional)")).toBeHidden();

  // Real, decodable JPEGs — the server validates content, not just the
  // declared mime type (certifications.spec.ts's CR-012), so a fake/zero
  // buffer never reaches the "no blob storage configured" branch this test
  // means to exercise; it dies earlier on a format rejection instead.
  const jpeg = async (rgb: { r: number; g: number; b: number }) =>
    sharp({ create: { width: 20, height: 15, channels: 3, background: rgb } })
      .jpeg()
      .toBuffer();
  await photoInput.setInputFiles([
    { name: "one.jpg", mimeType: "image/jpeg", buffer: await jpeg({ r: 20, g: 90, b: 160 }) },
    { name: "two.jpg", mimeType: "image/jpeg", buffer: await jpeg({ r: 160, g: 90, b: 20 }) },
  ]);
  // The pick is what brings the rest of the form out.
  await expect(page.getByPlaceholder("Add a caption (optional)")).toBeVisible();
  await page.getByRole("button", { name: "Add to my recap" }).click();
  // The e2e fleet has no blob storage configured (see certifications.spec.ts's
  // CR-012 test) — even a real photo lands here rather than "added". The
  // point proven is that the whole multi-file batch round-trips through one
  // submit to one notice, not a per-file page reload.
  await expect(page.getByText(photoUnsupportedCopy)).toBeVisible();
});

test("the day's facts render once, inside the one record a diver keeps", async ({ page }) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  const record = page.getByTestId("dive-record");
  await expect(record.getByRole("heading", { name: "Dive log entry" })).toBeVisible();
  await expect(record.getByRole("button", { name: /Print log entry/i })).toBeVisible();
  // "Recorded by {shop}", never "Verified log entry from {shop}": this card
  // prints, under a divemaster signature rule, and DiveDay verifies nothing
  // about the dive itself. For the same reason it states no dive count and no
  // depth — both were numbers nobody observed (review, 2026-08-28). Personal
  // date-level recordings have their own section outside the logbook card.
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

  // The one rule this surface exists to keep (ADR 20260827-the-divers-thread,
  // decision 4): the page it replaced said the day's conditions and its sites
  // twice — a quiet stat row in its first act, then a keepsake card under it —
  // so a diver read the same two numbers in two typefaces one screen apart.
  // (The printer's sheet under the screen repeats them; it never shows here.)
  await expect(page.getByTestId("dive-record-conditions").filter({ visible: true })).toHaveCount(1);
  await expect(page.getByTestId("dive-record-sites").filter({ visible: true })).toHaveCount(1);
  // Nothing outside the record repeats them.
  await expect(record.getByTestId("dive-record-conditions")).toHaveCount(1);
  await expect(record.getByTestId("dive-record-sites")).toHaveCount(1);

  // **What prints is the logbook sheet, never the screen** (issue #2745).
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
  await page.getByRole("button", { name: "Back to your day" }).click();
  await expect(page.getByTestId("dive-record")).toBeVisible();
  await expect(recordings).toBeVisible();
});

/**
 * **"Earliest flight"** (issue #1425, N-04; lead-in reworded by #1433). The
 * line exists only once the record can honestly say: the demo reef boat is
 * still hours from sailing at the frozen clock and nobody has logged a dive,
 * so a cold recap carries no line at all. Once the crew logs both tanks with
 * their times out, the after-state names the instant in the shop's zone, the
 * repetitive hours, and who asks for them. The exact string is pinned
 * because every word of it is a claim about a diver's body: the weekday and
 * time come from the seeded departure plus the route's fixed dive shape, and
 * the 24 is DiveDay's fixed repetitive rule. The shop asks, and it asks for a minimum — DAN's
 * preflight surface interval is a consensus floor that lowers DCS risk without
 * removing it, so "fly-safe" promised more than the sentence behind it can
 * support and an unhedged time promised the rest. "With us" is the other
 * claim: the only dives DiveDay can see are the ones booked here.
 */
test("the after-state names the earliest flight, once the crew has logged the day (N-04)", async ({
  page,
  request,
}) => {
  await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
  await expect(page.getByRole("heading", { name: "Dive log entry" })).toBeVisible();
  await expect(page.getByTestId(AFTER_STATE_TEST_IDS.flySafe)).toHaveCount(0);

  await seedFacts(request, ["diveTimes"]);
  await page.reload();
  await expect(page.getByTestId(AFTER_STATE_TEST_IDS.flySafe)).toHaveText(
    "Blue Mantis Divers asks you to wait at least until Wednesday 6:10 PM before flying: 24 hours after your last dive with us, following DAN’s guidance.",
  );
});

/**
 * **D33's promise, swept end to end** (issue #1193).
 *
 * The row above the private line says it "stays on your phone".
 * `SavePostcard` makes that structurally true — no `name`, no enclosing form —
 * and `SavePostcard.test.tsx` asserts the shape. This asserts the
 * *consequence*, which is the only thing a diver actually cares about: with a
 * sentinel typed into that box, nothing the page sends anywhere contains it.
 *
 * Every request is collected through `page.on("request")` and the download
 * event is what says the work finished, so there is no timing guess here —
 * `pnpm check:e2e-hygiene` refuses one and would be right to.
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
  await page.getByLabel("A line for yourself").fill(SENTINEL);

  // The download event is the deterministic signal that the whole save path
  // ran — canvas drawn, PNG encoded, anchor clicked.
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Save as image" }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.png$/);

  // Nothing the page sent — url, header or body — carries what was typed.
  expect(seen.filter((entry) => entry.includes(SENTINEL))).toEqual([]);

  // And a reload proves it is stored nowhere either: the box is empty again,
  // because the only place that sentence ever lived was this tab.
  await page.reload();
  await expect(page.getByLabel("A line for yourself")).toHaveValue("");
});

/**
 * **The second door, and the shop is the only one who ever sees it** (D40,
 * issue #1200).
 *
 * Four things in one pass: a diver's pulse reaches the staff panel; it appears
 * on neither public reviews surface, which is the whole distinction between
 * this and a review; it reaches the owner's panel and not a captain's, which
 * is the distinction issue #1410 drew inside the page; and taking it back
 * takes it off the panel rather than leaving a shop answering a complaint that
 * has been withdrawn.
 *
 * `page` stays the anonymous diver throughout and the shop is read on a
 * disposable staff context — the CR-019 pattern — so the surface under test is
 * never rendered to a session that could not have reached it.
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
    // Shut at rest since 2026-09-17: a complaint is a minority act at a
    // minority moment, so it is the first quiet door under the review rather
    // than a standing section at the review's own weight.
    await openRecapDoor(page, "pulse");
    // The chips wrap a visually-hidden checkbox, so the label is what a person
    // taps and what this taps (`e2e/fixtures.ts` filters to visible nodes).
    await page.getByText("The gear", { exact: true }).click();
    await page.getByLabel("What happened? (optional)").fill(NOTE);
    await page.getByRole("button", { name: "Send it to the shop" }).click();
    await expect(page.getByText("Blue Mantis Divers has it.")).toBeVisible();

    // Nowhere an anonymous visitor can reach: not the schedule's review strip,
    // not the public archive. A pulse is not a review in either direction.
    await page.goto("/s/blue-mantis");
    await expect(page.getByText(NOTE)).toHaveCount(0);
    await page.goto("/s/blue-mantis/reviews");
    await expect(page.getByText(NOTE)).toHaveCount(0);

    // On the shop's own panel, above the ledger.
    await staff.goto("/shop/blue-mantis/reviews");
    await expect(staff.getByRole("heading", { name: "Asked us to fix" })).toBeVisible();
    await expect(staff.getByText(NOTE)).toBeVisible();

    // **And the owner's kind of reader only** (issue #1410). The gate is on the
    // panel, not the page: a captain still reaches the moderation queue,
    // because a review is public words the shop answers in public, and the
    // diver's private sentence is not on the screen they get. Asserted here
    // rather than in the captain lens of e2e/role-permissions.spec.ts because
    // this is the only pass in the suite where an open pulse exists to hide.
    const captainContext = await browser.newContext({
      baseURL: workerBaseURL,
      storageState: await staffStorageState("captain"),
    });
    try {
      const captain = makeActivitySafe(await captainContext.newPage());
      await captain.goto("/shop/blue-mantis/reviews");
      await expect(captain.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
      await expect(captain.getByRole("heading", { name: "Asked us to fix" })).toHaveCount(0);
      await expect(captain.getByText(NOTE)).toHaveCount(0);
    } finally {
      await captainContext.close();
    }

    // The diver's way back, and the panel goes with it.
    await page.goto(`/recap/${signRecapToken(DEMO_RECAP_BOOKING_ID, 0)}`);
    await page.getByRole("button", { name: "Take it back" }).click();
    await expect(page.getByText(/Taken back/)).toBeVisible();
    // And the confirmation says only what is true. It used to read "{shop}
    // can't see it", which a security pass over this slice caught as an
    // over-promise: a withdrawn row is deliberately kept in the shop's export
    // bundle, because the shop may already have read and acted on it
    // (src/lib/records/export.ts says so at the file note). What the withdrawal
    // actually does is take it off the panel below, which is what the next two
    // lines prove.
    await expect(page.getByText(/can.t see it/)).toHaveCount(0);

    await staff.goto("/shop/blue-mantis/reviews");
    await expect(staff.getByRole("heading", { name: "Asked us to fix" })).toHaveCount(0);
  } finally {
    await staffContext.close();
  }
});
