import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, READ_ONLY, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow, openNamedScheduleTrip } from "./helpers";
import { rosterRow } from "./roster-helpers";
import {
  addDiverFormPath,
  addFoundGuest,
  createTrip,
  openTripAbout,
  openTripAboutRow,
  seededTripId,
} from "./trip-page-helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const advancedRequirementCopy = diverTranslator("en-US")("trip.requirementNote", {
  list: diverTranslator("en-US")("trip.requirementLevel", { level: "Advanced Open Water" }),
});
const levelRefusalCopy = staffTranslator("en-US")("shared.tripAdmission.level", {
  level: "Advanced Open Water",
  held: "Open Water",
});
const deepCardRefusalCopy = staffTranslator("en-US")("shared.tripAdmission.cards", {
  count: 1,
  list: "Deep",
});
const diverTripPrerequisiteCopy = staffTranslator("en-US")("trips.notices.diverTripPrerequisite");
const oneDiverBlockedCopy = staffTranslator("en-US")("trips.notices.requirementsBlockingCount", {
  count: 1,
});
const spanish = diverTranslator("es-ES");
const spanishRequirementCopy = spanish("trip.requirementNote", {
  list: spanish("trip.requirementLevel", { level: "Open Water" }),
});

/**
 * **The boat's own cert gate, at the moment the seat is sold** (ADR
 * 20260803-trip-admission-at-booking): that the refusal reaches a human, and where it says so.
 *
 * The fixtures in `src/db/seed/cert-gates.ts` let each refusal be about exactly one thing:
 *
 * - **Advanced Drift — French Reef Wall**: Advanced Open Water only, at an ungated site: a level refusal.
 * - **Deep Adventure — USCGC Duane**: the site's Deep card, no nitrox demand: a specialty refusal.
 * - **Advanced Open Water Diver — two-day course**: a course session at that gated site, which must
 *   admit an Open Water student.
 *
 * **Diego Alvarez** holds a verified Open Water card and nothing more; **Odile Marchand** a verified
 * Instructor card and no specialty card, refused anyway.
 */

const ADVANCED_CHARTER = "Advanced Drift — French Reef Wall";
const DEEP_CHARTER = "Deep Adventure — USCGC Duane";
const AOW_COURSE = "Advanced Open Water Diver — two-day course";
// How far out the seed puts each departure, so the lookup opens the board on that week.
const CHARTERS = { daysOut: 31 };
const COURSE = { daysOut: 29 };

test.describe("as owner", () => {
  signedInAsOwner();

  // story: BOOK-03
  test("the public trip page states what the charter requires above the form, and says so again when the booking is refused", async ({
    page,
  }) => {
    // Two full page journeys: the staff board, then the page signed out.
    test.setTimeout(30_000);
    const tripId = await seededTripId(page, "blue-mantis", ADVANCED_CHARTER, CHARTERS);

    // Read it as a diver would: no session at all.
    await page.context().clearCookies();
    await page.goto(`/s/blue-mantis/trips/${tripId}`);
    await expect(page.getByRole("heading", { name: ADVANCED_CHARTER })).toBeVisible();

    // Stated before the seat is bought, as the form's first line: a property of the trip, which discloses
    // nothing about any reader.
    const requirement = page.getByText(advancedRequirementCopy);
    await expect(requirement).toBeVisible();
    // And the way through, beside it: a level is not a refusal (issue #1866).
    await expect(requirement).toContainText(diver("trip.requirementAskShop"));
    await expect(page.getByRole("heading", { name: "Who this trip is for" })).toHaveCount(0);
    const partySize = page.getByLabel("People", { exact: true });
    await expect(partySize).toHaveAttribute("data-hydrated", "true");
    const noteBox = await requirement.boundingBox();
    const formBox = await partySize.boundingBox();
    expect(noteBox?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(formBox?.y ?? 0);

    // Diego's verified Open Water card is a settled shortfall, not an absence of evidence.
    await page.getByLabel("Name", { exact: true }).fill("Diego Alvarez");
    await page.getByLabel("Email", { exact: true }).fill("diego.alvarez@mail.example");
    await page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }).click();

    // What the trip requires, never what this person lacks (H-20260724-minimum-age-gate-fail). The generic
    // "not taking bookings" line would be a lie beside seats left.
    await expect(
      page.getByText(/This trip is for divers with Advanced Open Water or higher, so we could/),
    ).toBeVisible();
    await expect(page.getByText(/isn’t taking bookings right now/)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).toHaveCount(0);
  });

  // story: BOOK-03
  test("a diver the shop knows nothing about is not screened at the sale", async ({ page }) => {
    // The other half: with no record at all there is nothing to judge, so the seat is sold
    // (H-20260724-certification-levels-agency-rules fails open). Readiness still stops them at the dock:
    // only a card a staffer has sighted clears boarding.
    test.setTimeout(30_000);
    const tripId = await seededTripId(page, "blue-mantis", ADVANCED_CHARTER, CHARTERS);
    await page.context().clearCookies();
    await page.goto(`/s/blue-mantis/trips/${tripId}`);
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );

    // The requirement is still disclosed in the form.
    await expect(page.getByText(advancedRequirementCopy)).toBeVisible();
    // And the form asks nothing about anybody's diving.
    await expect(page.locator('select[name^="certificationLevel"]')).toHaveCount(0);

    await page.getByLabel("Name", { exact: true }).fill("Wren Halloway");
    await page.getByLabel("Email", { exact: true }).fill(`wren-${e2eNow().getTime()}@example.com`);
    await page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }).click();
    await expect(page).toHaveURL(/\/ready\//);
    // And the old refusal is not what happened.
    await expect(
      page.getByText(/This trip is for divers with Advanced Open Water or higher, so we could/),
    ).toHaveCount(0);
  });

  test("the day's profile states its depths and asks nothing about a card", async ({ page }) => {
    // The day's own figures, off the shop's rhythm; the depth is on each dive's row.
    test.setTimeout(30_000);
    const tripId = await seededTripId(page, "blue-mantis", DEEP_CHARTER, CHARTERS);
    await page.context().clearCookies();
    await page.goto(`/s/blue-mantis/trips/${tripId}`);
    await expect(page.getByRole("heading", { name: DEEP_CHARTER })).toBeVisible();

    await expect(page.getByText(diver("fallback.siteBriefing.bottomTime")).first()).toBeVisible();
    await expect(page.getByText("Usually 60 minutes on the surface")).toBeVisible();
    await expect(page.getByLabel("See these depths against your card")).toHaveCount(0);
    await expect(page.getByText(/your card covers/)).toHaveCount(0);

    // And the seat is there to buy.
    await expect(
      page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }),
    ).toBeEnabled();
  });

  test("the Trip page names the level the charter wants and the level the diver holds", async ({
    page,
  }) => {
    const tripId = await seededTripId(page, "blue-mantis", ADVANCED_CHARTER, CHARTERS);
    await page.goto(`/shop/blue-mantis/trips/${tripId}?diverq=Diego+Alvarez`);
    await addFoundGuest(page, "Diego Alvarez");

    // The structured refusal rides the redirect as a `gate=` param, readable codes followed by an HMAC
    // bound to this departure (`trip-admission-gate.ts`). Asserted on `gate`, not `notice`, which
    // `FlashParams` strips on mount.
    await expect(page).toHaveURL(
      /gate=certification_insufficient-advanced_open_water[^&]*\.[\w-]{40,}/,
    );
    const banner = page.getByText(levelRefusalCopy);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(levelRefusalCopy);
    // A level refusal must not point a staffer at the certifications form: a hand-entered card lands
    // `pending`, which clears admission next attempt (H-20260725-two-findings-dive-domain).
    await expect(banner).not.toContainText("none on this diver");

    // Refused means refused — no seat was written.
    await expect(page.locator("#roster").getByText("Diego Alvarez")).toHaveCount(0);
  });

  test("a hand-written ?gate= cannot manufacture a specific refusal", async ({ page }) => {
    // Signed because the specific sentences are dangerous: a forged "their Deep card isn't on file" would
    // prompt a staffer to hand-enter a `pending` card and bypass the gate (H-20260725-two-findings-dive-domain).
    const tripId = await seededTripId(page, "blue-mantis", ADVANCED_CHARTER, CHARTERS);
    await page.goto(
      `/shop/blue-mantis/trips/${tripId}?notice=diver-trip-prerequisite&gate=~~deep~0`,
    );

    // A forged gate still shows a banner, saying only the generic thing. `getByRole`, visible-only: React
    // briefly parks a hidden clone of the streamed boundary, and `hasText` skips Next's route announcer.
    const banner = page.getByRole("alert").filter({ hasText: "certifications on file" });
    await expect(banner).toContainText(diverTripPrerequisiteCopy);
    await expect(banner).not.toContainText("Deep certification");
    await expect(banner).not.toContainText("charter requires");
  });

  // story: CERT-02
  test("the global Add-booking door says a missing specialty certification is missing, whatever the diver's level", async ({
    page,
  }) => {
    const tripId = await seededTripId(page, "blue-mantis", DEEP_CHARTER, CHARTERS);
    // Odile holds the top rung and no specialty card, so her level cannot explain this refusal. Request
    // lifecycle evidence is kept if the refusal does not appear, without paths or payloads.
    const diagnosticStart = performance.now();
    const actionRequests = new Map<
      object,
      { category: string; startedMs: number; status?: number; endedMs?: number; failed?: boolean }
    >();
    const failedGets: { startedMs: number; failedMs: number; category: string; status?: number }[] =
      [];
    const getStarts = new Map<object, { startedMs: number; status?: number }>();
    const elapsed = () => Math.round(performance.now() - diagnosticStart);
    page.on("request", (request) => {
      if (request.method() === "POST") {
        const pathname = new URL(request.url()).pathname;
        const category =
          pathname === "/api/staff-activity"
            ? "staff-activity"
            : pathname.endsWith(`/trips/${tripId}`)
              ? "trip"
              : "other";
        actionRequests.set(request, { category, startedMs: elapsed() });
      } else if (request.method() === "GET") getStarts.set(request, { startedMs: elapsed() });
    });
    page.on("response", (response) => {
      const action = actionRequests.get(response.request());
      if (action) action.status = response.status();
      const get = getStarts.get(response.request());
      if (get) get.status = response.status();
    });
    page.on("requestfinished", (request) => {
      const action = actionRequests.get(request);
      if (action) action.endedMs = elapsed();
      getStarts.delete(request);
    });
    page.on("requestfailed", (request) => {
      const action = actionRequests.get(request);
      if (action) {
        action.endedMs = elapsed();
        action.failed = true;
      }
      const get = getStarts.get(request);
      if (!get || failedGets.length >= 50) return;
      const pathname = new URL(request.url()).pathname;
      const category = pathname.startsWith("/_next/")
        ? "next-asset"
        : pathname.startsWith("/_vercel/")
          ? "vercel"
          : "other";
      failedGets.push({ ...get, failedMs: elapsed(), category });
      getStarts.delete(request);
    });
    await page.goto(`/shop/blue-mantis/trips/${tripId}?add=1&diverq=Odile+Marchand`);
    const clickStartedMs = elapsed();
    await addFoundGuest(page, "Odile Marchand");

    // The departure's add band lands back on its Trip page, where the band says why.
    await expect(page).toHaveURL(new RegExp(`/trips/${tripId}(?:\\?|$)`));
    const banner = page.getByText(deepCardRefusalCopy);
    try {
      await expect(banner).toBeVisible();
    } catch (error) {
      const current = new URL(page.url());
      process.stdout.write(
        `Admission diagnostic: ${JSON.stringify({ pathname: current.pathname, notice: current.searchParams.get("notice"), hasGate: current.searchParams.has("gate"), hasAdd: current.searchParams.has("add"), clickStartedMs, actionRequests: [...actionRequests.values()], failedGets })}\n`,
      );
      throw error;
    }
    await expect(banner).toContainText("none on this diver");
    await expect(banner).not.toContainText("highest certification on file");
    await expect(page.locator("#roster").getByText("Odile Marchand")).toHaveCount(0);
  });

  // story: CERT-02
  test("the counter names the same refusal, with the signed gate detail", async ({ page }) => {
    // A same-day departure, inside the counter's arrivals window.
    test.setTimeout(30_000);
    const title = `Counter Gate ${e2eNow().getTime()}`;
    await createTrip(page, {
      title,
      date: daysFromNow(0),
      departsAt: "20:00",
      returnsAt: "22:00",
      capacity: 4,
    });
    const tripId = await seededTripId(page, "blue-mantis", title);

    await page.goto(`/shop/blue-mantis/trips/${tripId}`);
    // The requirements form waits behind its Edit disclosure.
    await openTripAbout(page);
    await openTripAboutRow(page, "Who can book");
    await page
      .getByLabel(staff("trips.requirements.minimumCertificationLabel"))
      .selectOption("advanced_open_water");
    await page.getByRole("button", { name: staff("trips.requirements.save") }).click();
    await expect(page.getByRole("status")).toContainText(staff("trips.notices.requirements"));

    // The diver is typed on the walk-in form, and the refusal speaks the boat's one vocabulary.
    await page.goto(addDiverFormPath("blue-mantis", tripId));
    // Diego Alvarez is carded at Open Water, so he fails an Advanced Open Water gate.
    await page.getByLabel("Full name").fill("Diego Alvarez");
    await page.getByRole("button", { name: staff("trips.addDiver.addToTrip") }).click();
    await page.getByRole("button", { name: "Diego Alvarez" }).click();

    // The signed `?gate=` is bound to the departure in the Trip page's path, so the banner can say which
    // card is missing.
    await expect(page).toHaveURL(new RegExp(`/trips/${tripId}\\?`));
    await expect(
      page.getByText(/Advanced Open Water|certifications on file|certifications don’t reach/),
    ).toBeVisible();
  });

  test("a course session admits the Open Water student its own site would refuse, and says why on the trip", async ({
    page,
  }) => {
    // The carve-out (ADR 20260803-trip-admission-at-booking): an AOW session's deep dive at a gated site
    // must never refuse the student the course exists to create.
    test.setTimeout(30_000);
    const tripId = await seededTripId(page, "blue-mantis", AOW_COURSE, COURSE);

    await page.goto(`/shop/blue-mantis/trips/${tripId}?diverq=Kwame+Asante`);
    await addFoundGuest(page, "Kwame Asante");
    // The seated notice, not the URL: `FlashParams` strips `notice` on mount.
    await expect(page.getByRole("status")).toContainText(staff("trips.notices.diverAdded"));
    await expect(await rosterRow(page, "Kwame Asante")).toBeVisible();

    // The site's gate is still stated, and says it never blocks enrolment.
    await page.goto(`/shop/blue-mantis/trips/${tripId}`);
    const requirements = await openTripAboutRow(page, "Who can book");
    await expect(
      requirements.getByText(/requires Advanced Open Water or higher and Deep specialty/),
    ).toBeVisible();
    // The carve-out clause must survive a copy trim, whatever the sentence around it.
    await expect(requirements.getByText(/never blocks? enrollment/)).toBeVisible();
    // A course session's rules are frozen; there is no form to tighten them.
    await expect(
      requirements.getByRole("button", { name: staff("trips.requirements.save") }),
    ).toHaveCount(0);
  });

  test("tightening a booked trip's requirements says how many divers it just blocked", async ({
    page,
  }) => {
    test.setTimeout(30_000);
    const title = `Tightened Gate ${e2eNow().getTime()}`;
    await createTrip(page, {
      title,
      date: daysFromNow(4),
      departsAt: "09:00",
      returnsAt: "13:00",
      capacity: 4,
    });
    const tripId = await seededTripId(page, "blue-mantis", title);

    // Seated while the trip states the Open Water default, which his card clears.
    await page.goto(`/shop/blue-mantis/trips/${tripId}?diverq=Diego+Alvarez`);
    await addFoundGuest(page, "Diego Alvarez");
    await expect(page.getByRole("status")).toContainText(staff("trips.notices.diverAdded"));

    await page.goto(`/shop/blue-mantis/trips/${tripId}`);
    // The requirements form waits behind its Edit disclosure.
    await openTripAbout(page);
    await openTripAboutRow(page, "Who can book");
    await page
      .getByLabel(staff("trips.requirements.minimumCertificationLabel"))
      .selectOption("advanced_open_water");
    await page.getByRole("button", { name: staff("trips.requirements.save") }).click();

    // A notice, never a refusal: the save lands, and the staffer learns who it caught. Asserted on the
    // sentence: `FlashParams` strips the params.
    const outcome = page.getByRole("alert").filter({ hasText: "Requirements updated." });
    await expect(outcome).toContainText(oneDiverBlockedCopy);
    // The warning stays tied to the requirements editor; the timed toast keeps it in reach.
    const requirements = page.getByRole("group", {
      name: staff("trips.about.whoCanBook"),
      exact: true,
    });
    await expect(
      requirements.getByRole("alert").filter({ hasText: "Requirements updated." }),
    ).toContainText("Requirements updated.");
    await page.goto(`/shop/blue-mantis/trips/${tripId}`);
    await expect(await rosterRow(page, "Diego Alvarez")).toBeVisible();
  });
});

/**
 * **One whole booking flow rendered in Spanish**: a diver Client Component with no `DiverIntlProvider`
 * above it degrades to a blank client-only 200, invisible to every English-pinned assertion. Copy
 * follows `src/i18n/locales/es-ES/README.md`.
 */
test.describe("with Accept-Language: es", () => {
  test.use({ locale: "es-ES" });

  // story: BOOK-04
  test("a diver books a seat end to end and every word of it is Spanish", async ({ page }) => {
    test.setTimeout(30_000);
    await page.goto("/s/blue-mantis");

    // The list's accessible name is itself translated.
    await openNamedScheduleTrip(page, "Two-Tank Reef — Christ of the Abyss", "es-ES");

    // The trip's gate in Spanish proves the note goes through the bundle, not English fragments.
    await expect(page.getByText(spanishRequirementCopy)).toBeVisible();

    // These labels exist only if a `DiverIntlProvider` sits above the booking form.
    await expect(page.getByRole("heading", { name: "Reserva tu plaza" })).toBeVisible();
    const partySize = page.getByLabel(diverTranslator("es-ES")("party.numberOfDivers"), {
      exact: true,
    });
    await expect(partySize).toHaveAttribute("data-hydrated", "true");
    await page.getByLabel("Nombre", { exact: true }).fill("Nora Quinn");
    await page
      .getByLabel("Correo electrónico", { exact: true })
      .fill(`nora-es-${e2eNow().getTime()}@example.com`);
    await page
      .getByRole("button", { name: /^Reservar (esta plaza|\d+ plazas|la última plaza)$/ })
      .click();

    // Booking lands on the diver's readiness page, rendered by the destination route: a locale
    // renegotiated after the redirect would show as English here.
    await expect(page).toHaveURL(/\/ready\//);
    await expect(
      page.getByRole("heading", { name: /Tu plaza está reservada, Nora/ }),
    ).toBeVisible();
    // A step's title is a `<span>` in its `<summary>`; `data-thread-step` is the spine's e2e hook.
    await expect(page.locator('[data-thread-step="sign"]')).toContainText("Firma");
    await expect(page.getByRole("button", { name: "Firmar tu exención" })).toBeVisible();
  });
});

/**
 * **The same gate on the public schedule list**, so a diver need not open every card, and a shop need
 * not type the requirement into an untranslatable description. Read-only, on page-one departures.
 */
test.describe("what the public schedule card says a departure requires", () => {
  test("a composed gate reaches the card, and a course session still shows none", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/s/blue-mantis");
    // The filter <form> is immediately followed by the trip <ul>.
    const list = page.locator("form + ul");
    const row = (title: string) => list.getByRole("listitem").filter({ hasText: title });

    // Spiegel Grove demands Advanced Open Water and Deep, and the trip adds nitrox: all three must be on
    // the card. Each marker stands on its own between separators.
    await expect(
      row("Wreck Trip — Spiegel Grove").getByText(
        /Advanced Open Water or higher\s+·\s+Deep\s+·\s+Nitrox/,
      ),
    ).toBeVisible();

    await expect(
      row("Two-Tank Reef — Molasses & French").getByText(/Open Water or higher/),
    ).toBeVisible();

    // And the requirement is no longer also typed into the description.
    await expect(list.getByText(/AOW \+ Deep \+ nitrox required/)).toHaveCount(0);
    await expect(list.getByText(/All levels, OW required/)).toHaveCount(0);
  });

  test("a course session states no gate, the same carve-out the trip page makes", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    // The AOW course's carve-out, made on the card as on the trip page below it.
    await page.goto("/s/blue-mantis?tripType=course");
    const list = page.locator("form + ul");
    const rows = list.getByRole("listitem");
    await expect(rows).not.toHaveCount(0);
    await expect(list.getByText(/or higher/)).toHaveCount(0);
    await expect(list.getByText(/^Nitrox$/)).toHaveCount(0);
  });

  test("the embed carries the gate too", { tag: READ_ONLY }, async ({ page }) => {
    // The framed calendar a shop pastes into its own site (ADR 20260726-schedule-embed). A different
    // departure: the embed's list is shorter. Its AOW and Deep come from the Duane, its nitrox from the trip.
    await page.goto("/s/blue-mantis/embed/calendar");
    await expect(
      page
        .getByRole("listitem")
        .filter({ hasText: "Deep Wreck Charter — the Duane on EANx" })
        .getByText(/Advanced Open Water or higher\s+·\s+Deep\s+·\s+Nitrox/),
    ).toBeVisible();
  });
});
