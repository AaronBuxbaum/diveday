import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";
import {
  daysFromNow,
  e2eNow,
  openNamedScheduleTrip,
  openThreadStep,
  saveDiveIntent,
  signInAsOwner,
  signOut,
} from "./helpers";
import { rosterRow } from "./roster-helpers";
import { createTrip, openTripFromBoard, openTripPhase } from "./trip-page-helpers";

const staff = staffTranslator("en-US");

// Sentences come from the bundles by key, so a rewording does not break the walk.
const diver = diverTranslator("en-US");

/**
 * **What the divers came for, and what one of them asked for** (ADR
 * 20260904-reef-all-the-way-down; issues #1172/D12, #1183/D23, #1178/D18).
 *
 * Two halves that cannot be proved from either side alone: a diver answers an
 * optional question on their own thread, and a divemaster reads a *count* on
 * the team builder that names nobody. Plus D18's window — the three offers go
 * once the shop can no longer act on one, and the question above them stays,
 * because a crew can read a count at any notice.
 *
 * Both questions were asked on the public booking form until 2026-09-06 and are
 * asked on `/ready/<token>` now, so every one of these books a seat first.
 */
test.describe("staff counts and intent", () => {
  signedInAsOwner();

  test("a diver's intent reaches the crew as a count, and names nobody", async ({ page }) => {
    // Two sign-ins, a booking and an answer between them.
    test.setTimeout(30_000);
    const title = `Macro Morning ${e2eNow().getTime()}`;
    await createTrip(page, {
      title,
      date: daysFromNow(4),
      departsAt: "08:00",
      returnsAt: "11:30",
      capacity: 6,
    });
    await signOut(page);

    await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
    await page.locator("li").filter({ hasText: title }).getByRole("link", { name: title }).click();
    await page.getByLabel("Name", { exact: true }).fill("Ines Marchetti");
    await page.getByLabel("Email", { exact: true }).fill(`ines-${e2eNow().getTime()}@example.com`);
    await page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }).click();
    await expect(page).toHaveURL(/\/ready\//);
    // The consent grammar the ADR's budget rule 6 asks for: who sees it. The
    // second half of that line — how to change it — is gone, because this page
    // is where it is changed.
    const dayOf = await openThreadStep(page, "dayof");
    await expect(dayOf.getByText(diver("booking.intent.audience"))).toBeVisible();
    await saveDiveIntent(page, "Small life and photos");

    await signInAsOwner(page);
    await page.goto("/shop/blue-mantis/schedule/board");
    await openTripFromBoard(page, title);
    await openTripPhase(page, "ready");
    await page.getByRole("region", { name: "Buddy teams" }).locator("summary").click();
    // The whole of what D23 gets: an aggregate on the team builder, with no
    // name in it and no suggested pairing.
    const aboard = page.getByText(/^On the list today:/);
    await expect(aboard).toBeVisible();
    await expect(aboard).toContainText("1 looking for small life");
    await expect(aboard).not.toContainText("Ines");
  });

  test("a diver easing back is offered help while the shop can still act", async ({ page }) => {
    // A trip, a booking, an answer, the offer it opens, and the crew reading it
    // back — two sign-ins with a whole booking flow between them.
    test.setTimeout(45_000);
    const title = `Easy Does It ${e2eNow().getTime()}`;
    await createTrip(page, {
      title,
      date: daysFromNow(4),
      departsAt: "09:00",
      returnsAt: "12:30",
      capacity: 6,
    });
    await signOut(page);

    await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
    await page.locator("li").filter({ hasText: title }).getByRole("link", { name: title }).click();
    await page.getByLabel("Name", { exact: true }).fill("Ruth Okafor");
    await page.getByLabel("Email", { exact: true }).fill(`ruth-${e2eNow().getTime()}@example.com`);
    await page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }).click();
    await expect(page).toHaveURL(/\/ready\//);

    // The offers mount on the *saved* answer, so they cannot be on screen
    // before it and cannot be posted without it — the action refuses an ask
    // with no `easing_back` intent behind it.
    await expect(page.getByText(diver("booking.reEntry.legend"))).toHaveCount(0);
    await saveDiveIntent(page, "Getting comfortable again");
    const dayOf = await openThreadStep(page, "dayof");
    await expect(dayOf.getByText(diver("booking.reEntry.legend"))).toBeVisible();
    await expect(dayOf.getByText(diver("booking.reEntry.noGate"))).toBeVisible();
    await dayOf.getByRole("radio", { name: diver("booking.reEntry.deck_word") }).check();
    await dayOf.getByRole("button", { name: diver("ready.dayOfSave") }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Saved. The crew will see your answers" }),
    ).toBeVisible();

    // **The ask reaches the crew as a fact beside the name.** This assertion
    // lived in the full-loop test above while the booking form recorded the
    // ask; it belongs here now, with the page that records it. Never a warning,
    // and only on the seat that made it.
    await signInAsOwner(page);
    await page.goto("/shop/blue-mantis/schedule/board");
    await openTripFromBoard(page, title);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    const ruth = await rosterRow(page, "Ruth Okafor");
    await expect(ruth).toBeVisible();
    await expect(ruth.getByText(staff("shared.reEntry.deck_word"))).toHaveCount(1);
  });

  test("a departure inside the day asks the question and offers nothing", async ({ page }) => {
    test.setTimeout(30_000);
    // Ninety minutes out on the frozen clock (09:30 in the shop's zone), so
    // D18's 24-hour window is shut: a deck-side word, an easy first dive and a
    // refresher course are all things nobody can arrange in time, and offering
    // them would be the shame the boundary exists to avoid.
    const title = `Last Light ${e2eNow().getTime()}`;
    await createTrip(page, {
      title,
      date: daysFromNow(0),
      departsAt: "11:00",
      returnsAt: "13:30",
      capacity: 6,
    });
    await signOut(page);

    await page.goto("/s/blue-mantis", { waitUntil: "domcontentloaded" });
    await page.locator("li").filter({ hasText: title }).getByRole("link", { name: title }).click();
    await page.getByLabel("Name", { exact: true }).fill("Tom Reyes");
    await page.getByLabel("Email", { exact: true }).fill(`tom-${e2eNow().getTime()}@example.com`);
    await page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }).click();
    await expect(page).toHaveURL(/\/ready\//);
    await saveDiveIntent(page, "Getting comfortable again");
    // The question stands; the offers do not.
    const dayOf = await openThreadStep(page, "dayof");
    await expect(dayOf.getByText(diver("booking.intent.audience"))).toBeVisible();
    await expect(page.getByText(diver("booking.reEntry.legend"))).toHaveCount(0);
  });
});

// H-20260724-one-person-per-email: a self-service booking that reuses an existing diver's email under a
// genuinely different name (a shared inbox — a spouse, a minor under a parent's
// email) must not silently inherit that diver's certs/waiver. It is held with an
// identity blocker until staff confirm it is the same person.
test.describe("as owner", () => {
  signedInAs("owner");

  test("a shared-inbox booking under a different name is its own diver, held for nobody", async ({
    page,
  }) => {
    // Signs in as staff (cached — see `signedInAs` above), creates a trip,
    // signs out, books as two divers, and signs back in as staff — several
    // full navigation cycles plus one genuine live re-authentication (the
    // sign-out/sign-back-in) chained in one test.
    // Same aggregate-cost reasoning as the visual specs' `test.setTimeout`: a
    // traced CI failure measured the total sequential cost at 19s against
    // the default 15s test timeout, every individual step resolving
    // successfully. Raised again with the activity-trail assertion at the end
    // (RFH-07): the chain measured 28.3s locally against the 30s it had, which
    // is a margin, not a budget.
    test.setTimeout(45_000);
    const email = `shared-${e2eNow().getTime()}@example.com`;
    const tripB = `H13 Shared Inbox ${e2eNow().getTime()}`;

    // Staff put a second bookable trip on the board, then sign out.
    await createTrip(page, {
      title: tripB,
      date: daysFromNow(7),
      departsAt: "19:00",
      returnsAt: "21:00",
    });
    // Waits for the sign-out redirect to land before booking as the public — a
    // signed-in staffer opening a trip gets the manage view, not the booking form.
    await signOut(page);

    // Nora books the seeded reef trip under her email.
    await page.goto("/s/blue-mantis");
    await openNamedScheduleTrip(page, "Two-Tank Reef — Christ of the Abyss");
    // The booking form is controlled, so wait for hydration before typing.
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByLabel("Name", { exact: true }).fill("Nora Quinn");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }).click();
    await expect(page.getByRole("heading", { name: /You’ve got a seat, Nora/ })).toBeVisible();

    // A different name on the same inbox books trip B: another diver
    // (Aaron 2026-11-06), on a record of their own.
    await page.goto("/s/blue-mantis");
    // Scoped to the trip list itself, the page's one stable anchor for
    // departures — day rules and other lists on the page never carry a
    // trip's title.
    const tripBItem = page
      .getByRole("list", { name: diver("schedule.tripListLabel") })
      .locator("li")
      .filter({ hasText: tripB });
    if ((await tripBItem.count()) === 0) {
      await page.getByRole("link", { name: diver("schedule.showLater") }).click();
    }
    await tripBItem.getByRole("link").click();
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page.getByLabel("Name", { exact: true }).fill("Ben Quinn");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }).click();
    await expect(page.getByRole("heading", { name: /You’ve got a seat, Ben/ })).toBeVisible();

    // Staff open trip B's roster: Ben is there under his own name, and
    // nothing asks the desk who he is.
    await signInAsOwner(page);
    await page.goto("/shop/blue-mantis/schedule/board");
    await openTripFromBoard(page, tripB);
    const row = (await rosterRow(page, "Ben Quinn")).filter({ visible: true }).first();
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: /^Same person as / })).toHaveCount(0);
    await expect((await rosterRow(page, "Nora Quinn")).filter({ visible: true })).toHaveCount(0);
  });
});
