import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, READ_ONLY, signedInAsOwner, test } from "./fixtures";
import {
  addDiverFormPath,
  addFoundGuest,
  createTrip,
  daysFromNow,
  e2eNow,
  openNamedScheduleTrip,
  openTripAbout,
  openTripAboutRow,
  rosterRow,
  seededTripId,
} from "./helpers";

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
 * **The boat's own cert gate, at the moment the seat is sold** (DOM-M6, ADR
 * 20260803-trip-admission-at-booking).
 *
 * AGENTS.md names cert/nitrox gating as a flow that must have an `e2e/` spec
 * and it had none — the rule was covered by unit tests on
 * `decideTripAdmission`, `createBookingRecord`, and `seatDiver`, but nothing
 * proved the refusal ever reaches a human. That gap is exactly where this
 * feature's near-misses lived: the structured refusal shipped and reached no
 * UI, and the public form fell through to "this trip isn't taking bookings
 * right now" on a page displaying seats left. Both were caught in review, not
 * by a test.
 *
 * Its own file rather than cases in `booking.spec.ts`: that file is the
 * schedule→book→roster loop, and every test in it already runs a 30-second
 * multi-navigation journey. This is a different flow with a different subject —
 * what a shop's cards refuse, and where it says so.
 *
 * The seeded fixtures come from `src/db/seed/cert-gates.ts`, which exists so
 * each of these refusals can be about exactly one thing:
 *
 * - **Advanced Drift — French Reef Wall** — Advanced Open Water and nothing
 *   else, at an ungated site: a level refusal, uncontaminated.
 * - **Deep Adventure — USCGC Duane** — the site's Deep card, with no nitrox
 *   demand (unlike the shop's other two Duane sailings): a specialty refusal.
 * - **Advanced Open Water Diver — two-day course** — a course session at that
 *   same gated site: the carve-out, which must admit an Open Water student.
 *
 * The refusal subjects are seeded too: **Diego Alvarez** (a verified Open Water
 * card and nothing more) and **Odile Marchand** (a verified *Instructor* card
 * and no specialty card at all — the top of the ladder, refused anyway).
 */

const ADVANCED_CHARTER = "Advanced Drift — French Reef Wall";
const DEEP_CHARTER = "Deep Adventure — USCGC Duane";
const AOW_COURSE = "Advanced Open Water Diver — two-day course";
// How far out src/db/seed/cert-gates.ts puts each departure (`at(31, …)`,
// `at(29, …)`), so the lookup opens the board on that week.
const CHARTERS = { daysOut: 31 };
const COURSE = { daysOut: 29 };

test.describe("as owner", () => {
  signedInAsOwner();

  // story: BOOK-03
  test("the public trip page states what the charter requires above the form, and says so again when the booking is refused", async ({
    page,
  }) => {
    // Finding the departure on the staff board, then reading it as a signed-out
    // visitor — two full page journeys, same aggregate-cost reasoning as
    // booking.spec.ts's own multi-navigation tests.
    test.setTimeout(30_000);
    const tripId = await seededTripId(page, "blue-mantis", ADVANCED_CHARTER, CHARTERS);

    // Read it as a diver would: no session at all.
    await page.context().clearCookies();
    await page.goto(`/s/blue-mantis/trips/${tripId}`);
    await expect(page.getByRole("heading", { name: ADVANCED_CHARTER })).toBeVisible();

    // Stated *before* the seat is bought: the form's own first line, above the
    // party-size control it governs (UX audit #25). The requirement is a
    // property of the trip, so it discloses nothing about any reader — and it
    // is one unboxed line, with no heading over it (ADR
    // 20260827-the-divers-thread, decision 2: "who it's for, one line, no box").
    const requirement = page.getByText(advancedRequirementCopy);
    await expect(requirement).toBeVisible();
    // And the way through, beside it: a level is not a refusal (issue #1866).
    await expect(requirement).toContainText("Not yet at that level? Ask the shop.");
    await expect(page.getByRole("heading", { name: "Who this trip is for" })).toHaveCount(0);
    const partySize = page.getByLabel("People", { exact: true });
    await expect(partySize).toHaveAttribute("data-hydrated", "true");
    const noteBox = await requirement.boundingBox();
    const formBox = await partySize.boundingBox();
    expect(noteBox?.y ?? Number.POSITIVE_INFINITY).toBeLessThan(formBox?.y ?? 0);

    // Diego Alvarez is on file with a verified Open Water card and nothing
    // above it — the shop has adjudicated him, so this is a settled
    // impossibility rather than an absence of evidence.
    await page.getByLabel("Name", { exact: true }).fill("Diego Alvarez");
    await page.getByLabel("Email", { exact: true }).fill("diego.alvarez@mail.example");
    await page.getByRole("button", { name: /^Book (this seat|\d+ seats|the last seat)$/ }).click();

    // What the *trip* requires, never what this person lacks (H-20260724-minimum-age-gate-fail). The
    // non-disclosing fallback would be a lie on a page showing seats left, so
    // it must not appear.
    await expect(
      page.getByText(/This trip is for divers with Advanced Open Water or higher, so we could/),
    ).toBeVisible();
    await expect(page.getByText(/isn’t taking bookings right now/)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /You’ve got a seat/ })).toHaveCount(0);
  });

  // story: BOOK-03
  test("a diver the shop knows nothing about is not screened at the sale", async ({ page }) => {
    // The other half of the test above, and the line this gate now draws.
    // There, the shortfall rests on the shop's own *record* — a verified Open
    // Water card and nothing above it — and the refusal stands. Here the shop
    // holds nothing at all, so there is nothing to judge and the seat is sold:
    // H-20260724-certification-levels-agency-rules's fail-open, which the booking form's certification question briefly
    // covered over between 2026-08-20 and 2026-08-27 (ADR
    // 20260820-attested-at-booking-verified-at-boarding, amended).
    //
    // Readiness is what stops them at the dock, and it is unchanged: nothing
    // clears a boarding decision but a card a staffer has sighted.
    test.setTimeout(30_000);
    const tripId = await seededTripId(page, "blue-mantis", ADVANCED_CHARTER, CHARTERS);
    await page.context().clearCookies();
    await page.goto(`/s/blue-mantis/trips/${tripId}`);
    await expect(page.getByLabel("People", { exact: true })).toHaveAttribute(
      "data-hydrated",
      "true",
    );

    // The requirement is still disclosed in the form — a property of the
    // trip, and the half a deciding diver needs.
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
    // N-06 (issue #1479). The day's own figures, off the shop's rhythm. The
    // "See these depths against your card" picker that sat under them was cut
    // (owner, 2026-10-05): the depth is on each dive's row, and the booking
    // form is where a diver names their card.
    test.setTimeout(30_000);
    const tripId = await seededTripId(page, "blue-mantis", DEEP_CHARTER, CHARTERS);
    await page.context().clearCookies();
    await page.goto(`/s/blue-mantis/trips/${tripId}`);
    await expect(page.getByRole("heading", { name: DEEP_CHARTER })).toBeVisible();

    await expect(page.getByText("Usually 45 minutes in the water").first()).toBeVisible();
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

    // The structured refusal rides the redirect as a single `gate=` param and
    // becomes the sentence — without it every refusal shared one static line.
    // Asserted on `gate` rather than `notice`: this page's `FlashParams` strips
    // `notice` on mount so the message can't replay on refresh, which makes any
    // assertion on it a race. `gate` is not in that list and stays put.
    //
    // The codes stay readable and an HMAC follows them, bound to this
    // departure (src/lib/bookings/trip-admission-gate.ts) — unsigned, the param was an
    // instruction anyone could write.
    await expect(page).toHaveURL(
      /gate=certification_insufficient-advanced_open_water[^&]*\.[\w-]{40,}/,
    );
    const banner = page.getByText(levelRefusalCopy);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(levelRefusalCopy);
    // A level refusal has no missing card, and pointing a staffer at the
    // certifications form would be pointing them past a safety gate: a
    // hand-entered card lands `pending`, which clears admission next attempt
    // (H-20260725-two-findings-dive-domain). So the "there's no such card on the record" sentence must not
    // render here.
    await expect(banner).not.toContainText("none on this diver");

    // Refused means refused — no seat was written.
    await expect(page.locator("#roster").getByText("Diego Alvarez")).toHaveCount(0);
  });

  test("a hand-written ?gate= cannot manufacture a specific refusal", async ({ page }) => {
    // The signature exists because the *specific* sentences are the dangerous
    // ones: "their Deep card isn't on file" points a staffer at the
    // certifications form, and a hand-entered card lands `pending`, which
    // clears admission on the next attempt (H-20260725-two-findings-dive-domain). So the tamper doesn't bypass
    // a gate — it manufactures the prompt that gets a staffer to bypass one
    // (security review finding).
    const tripId = await seededTripId(page, "blue-mantis", ADVANCED_CHARTER, CHARTERS);
    await page.goto(
      `/shop/blue-mantis/trips/${tripId}?notice=diver-trip-prerequisite&gate=~~deep~0`,
    );

    // The banner still appears — a refusal nobody can read is worse than a
    // vague one — but it says only the generic thing. `getByRole` (patched to
    // visible-only by `makeActivitySafe`, e2e/fixtures.ts) rather than a raw
    // `[role="alert"]` locator, same as invoicing.spec.ts and
    // promo-codes.spec.ts's own alert/status queries: this route's dynamic
    // content sits inside a real Suspense boundary, and React's own
    // streaming-resume machinery briefly parks a second, hidden clone of it
    // in a `<div id="S:n" hidden>` wrapper while the boundary settles — a
    // normal, invisible implementation detail, not a rendering bug — that an
    // unfiltered role query matches as readily as the real banner. `hasText`
    // rather than excluding Next's own always-present route announcer by id:
    // it also carries `role="alert"` but is filtered out here as a side
    // effect of not matching the text, the same disambiguation the other two
    // specs use.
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
    // Odile Marchand holds a verified Instructor card — the top rung — and no
    // specialty card at all. Nothing about her level can explain this refusal.
    // Keep request lifecycle evidence when the refusal does not appear. A POST
    // can start and fail without a response, so statuses alone cannot tell a
    // lost click from a failed action. Paths and payloads are not recorded.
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

    // "Add a booking" is the departure's own add band (#2737): its refusal
    // lands back on that boat's Trip page, where the band says why.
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
    // A same-day departure, so the counter's own case is a boat inside its
    // arrivals window — the shape check-in.spec.ts's full-boat refusal
    // already uses.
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
    // The requirements form waits behind its Edit disclosure (summary-first
    // Overview).
    await openTripAbout(page);
    await openTripAboutRow(page, "Who can book");
    await page.getByLabel("Minimum certification").selectOption("advanced_open_water");
    await page.getByRole("button", { name: "Save requirements" }).click();
    await expect(page.getByRole("status")).toContainText("Trip readiness requirements updated");

    // The counter is a mode of the departure door: the diver is typed on the
    // walk-in form, and the refusal speaks the boat's one vocabulary.
    await page.goto(addDiverFormPath("blue-mantis", tripId));
    // Diego Alvarez is carded at Open Water, so he fails an Advanced Open Water gate.
    await page.getByLabel("Full name").fill("Diego Alvarez");
    await page.getByRole("button", { name: "Add to trip" }).click();
    await page.getByRole("button", { name: "Diego Alvarez" }).click();

    // The structured detail rides a signed `?gate=` bound to the departure in
    // the Trip page's own path, so the banner can say which card is missing
    // and what the diver holds.
    await expect(page).toHaveURL(new RegExp(`/trips/${tripId}\\?`));
    await expect(
      page.getByText(/Advanced Open Water|certifications on file|certifications don’t reach/),
    ).toBeVisible();
  });

  test("a course session admits the Open Water student its own site would refuse, and says why on the trip", async ({
    page,
  }) => {
    // The carve-out (ADR 20260803, amended after the dive-domain-expert
    // review): continuing education is taught at the sites it certifies people
    // for, so an AOW session's deep dive at a site marked `advanced_open_water`
    // + Deep must never refuse the student the course exists to create.
    test.setTimeout(30_000);
    const tripId = await seededTripId(page, "blue-mantis", AOW_COURSE, COURSE);

    await page.goto(`/shop/blue-mantis/trips/${tripId}?diverq=Kwame+Asante`);
    await addFoundGuest(page, "Kwame Asante");
    // The seated notice, not the URL: `FlashParams` strips `notice` on mount
    // (by `replaceState`, so the server-rendered banner itself stays).
    await expect(page.getByRole("status")).toContainText("Diver added to the trip");
    await expect(await rosterRow(page, "Kwame Asante")).toBeVisible();

    // The site's gate is still stated — on the one surface where staff cannot
    // edit it, it used to be invisible entirely — and it says out loud that it
    // never blocks enrolment.
    await page.goto(`/shop/blue-mantis/trips/${tripId}`);
    const requirements = await openTripAboutRow(page, "Who can book");
    await expect(
      requirements.getByText(/requires Advanced Open Water or higher and Deep specialty/),
    ).toBeVisible();
    // One site or several, singular or plural — the carve-out is the clause
    // that has to survive a copy trim, not the sentence carrying it.
    await expect(requirements.getByText(/never blocks? enrollment/)).toBeVisible();
    // A course session's rules are frozen; there is no form to tighten them.
    await expect(requirements.getByRole("button", { name: "Save requirements" })).toHaveCount(0);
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

    // Seated while the trip states the shop's Open Water default, which his
    // verified card clears.
    await page.goto(`/shop/blue-mantis/trips/${tripId}?diverq=Diego+Alvarez`);
    await addFoundGuest(page, "Diego Alvarez");
    await expect(page.getByRole("status")).toContainText("Diver added to the trip");

    await page.goto(`/shop/blue-mantis/trips/${tripId}`);
    // The requirements form waits behind its Edit disclosure (summary-first
    // Overview).
    await openTripAbout(page);
    await openTripAboutRow(page, "Who can book");
    await page.getByLabel("Minimum certification").selectOption("advanced_open_water");
    await page.getByRole("button", { name: "Save requirements" }).click();

    // A notice, never a refusal: the save always lands, and the staffer who
    // tightened the gate finds out who it caught instead of learning it from a
    // diver at the dock. Asserted on the rendered sentence — the trip page's
    // `FlashParams` strips both `notice`, `count`, and `form`.
    const outcome = page.getByRole("alert").filter({ hasText: "Requirements updated." });
    await expect(outcome).toContainText(oneDiverBlockedCopy);
    // The warning stays associated with the requirements editor in the DOM;
    // the shared timed toast pins it within reach of the viewport.
    const requirements = page.getByRole("group", { name: "Who can book", exact: true });
    await expect(
      requirements.getByRole("alert").filter({ hasText: "Requirements updated." }),
    ).toContainText("Requirements updated.");
    await page.goto(`/shop/blue-mantis/trips/${tripId}`);
    await expect(await rosterRow(page, "Diego Alvarez")).toBeVisible();
  });
});

/**
 * **TEST-6 — one whole booking flow rendered in Spanish.**
 *
 * Every other spec in this suite pins literal English, so no non-English render
 * was ever exercised: `Accept-Language` negotiation, the `es-ES` bundle, and —
 * the failure mode that motivated this — `DiverIntlProvider`. A diver Client
 * Component with no provider above it throws during the server render and the
 * page silently degrades to a blank client-only 200, which is invisible to a
 * status-code check and to every English-pinned assertion. Only a real render
 * in another language catches it.
 *
 * Asserted against the `es-ES` bundle's current values (swept on 2026-08-03 for
 * terminology — the shop is *el centro*, never *la tienda*; see
 * `src/i18n/locales/es-ES/README.md`).
 */
test.describe("with Accept-Language: es", () => {
  test.use({ locale: "es-ES" });

  // story: BOOK-04
  test("a diver books a seat end to end and every word of it is Spanish", async ({ page }) => {
    test.setTimeout(30_000);
    await page.goto("/s/blue-mantis");

    // The list's own accessible name is itself a translated string — reaching
    // the trip through it is the first assertion, not scaffolding around one.
    await openNamedScheduleTrip(page, "Two-Tank Reef — Christ of the Abyss", "es-ES");

    // The trip's own gate, in Spanish — proof the requirement note goes through
    // the bundle rather than being assembled from English fragments. One
    // unboxed sentence with no heading over it, the shape the English journey
    // above pins (ADR 20260827-the-divers-thread, decision 2); the sentence is
    // the whole of what the bundle has to get right.
    await expect(page.getByText(spanishRequirementCopy)).toBeVisible();

    // The booking form is a Client Component reading copy through
    // `useTranslations` — these labels only exist if a `DiverIntlProvider` sits
    // above it with the diver namespaces loaded.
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

    // Where booking lands — the diver's own readiness page (ADR
    // 20260820-one-page-after-booking) — and the next step it offers, both in
    // the language the whole flow has been reading. The checklist heading is
    // the assertion that matters most here: it is rendered by the *destination*
    // route, so a locale that survived the booking form but was renegotiated
    // from scratch after the redirect would show up as English right here.
    await expect(page).toHaveURL(/\/ready\//);
    await expect(
      page.getByRole("heading", { name: /Tu plaza está reservada, Nora/ }),
    ).toBeVisible();
    // The step spine replaced the checklist and its heading with it (slice 7c):
    // a step's title is a `<span>` inside a `<summary>`, which must be phrasing
    // content. `data-thread-step` is the spine's own e2e hook, and this keeps
    // what the assertion was for — a string rendered by the *destination*
    // route, in Spanish, so a locale renegotiated after the redirect shows up
    // here as English.
    await expect(page.locator('[data-thread-step="sign"]')).toContainText("Firma");
    await expect(page.getByRole("button", { name: "Firmar tu exención" })).toBeVisible();
  });
});

/**
 * **The same gate, one level up — on the list a diver actually scans**
 * (issue #695).
 *
 * Until this, the schedule showed a departure's requirement nowhere, so a
 * diver had to open all fifteen cards to learn which they could book, and
 * shops worked around it by typing the requirement into the free-text
 * description by hand — where it cannot be translated and where nothing
 * reconciles it with the gate the form above actually enforces. The demo
 * shop's own seed data did exactly that on three cards.
 *
 * Anonymous and READ_ONLY: the public schedule takes no session and writes
 * nothing. The assertions use the demo shop's own page-one departures rather
 * than `seed/cert-gates.ts`'s fixtures, which sail 29-32 days out and are
 * therefore several keyset pages down.
 */
test.describe("what the public schedule card says a departure requires", () => {
  test("a composed gate reaches the card, and a course session still shows none", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto("/s/blue-mantis");
    // The filter <form> is immediately followed by the trip <ul> — the same
    // scoping schedule-filters.spec.ts uses to stay off any other list.
    const list = page.locator("form + ul");
    const row = (title: string) => list.getByRole("listitem").filter({ hasText: title });

    // The wreck charter asks only for Open Water in its own row; Spiegel Grove
    // is what demands Advanced Open Water and a Deep card, and the trip adds
    // nitrox. All three have to be on the card, or the composition is not what
    // reached it.
    // The labels went with the stacked detail lines when the storefront
    // recomposed (ADR 20260827-clearwater-surface-language, decision 8): each
    // marker is already worded to stand on its own, and the row's one meta line
    // sets them between separators.
    await expect(
      row("Wreck Trip — Spiegel Grove").getByText(
        /Advanced Open Water or higher\s+·\s+Deep\s+·\s+Nitrox/,
      ),
    ).toBeVisible();

    await expect(
      row("Two-Tank Reef — Molasses & French").getByText(/Open Water or higher/),
    ).toBeVisible();

    // And the requirement is no longer *also* typed into the description — the
    // duplication the seed used to model.
    await expect(list.getByText(/AOW \+ Deep \+ nitrox required/)).toHaveCount(0);
    await expect(list.getByText(/All levels, OW required/)).toHaveCount(0);
  });

  test("a course session states no gate, the same carve-out the trip page makes", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    // Continuing education is taught at the sites it certifies people for, so
    // an AOW session's deep site must never read as a bar on the very students
    // the course exists to create (ADR 20260803-trip-admission-at-booking).
    // The trip page has always made this carve-out; the card has to make the
    // same one or it contradicts the page one tap below it.
    await page.goto("/s/blue-mantis?tripType=course");
    const list = page.locator("form + ul");
    const rows = list.getByRole("listitem");
    await expect(rows).not.toHaveCount(0);
    await expect(list.getByText(/or higher/)).toHaveCount(0);
    await expect(list.getByText(/^Nitrox$/)).toHaveCount(0);
  });

  test("the embed carries the gate too", { tag: READ_ONLY }, async ({ page }) => {
    // The framed calendar drops the shop chrome and is the surface a shop pastes into
    // its own site — the one most likely to be the only schedule a diver ever
    // sees (ADR 20260726-schedule-embed).
    //
    // A different departure from the test above, because the embed shows a
    // shorter list and Spiegel Grove sails past the end of it. This one is the
    // better witness anyway: its Advanced Open Water and Deep come from the
    // Duane, and its nitrox from the trip row.
    await page.goto("/s/blue-mantis/embed/calendar");
    await expect(
      page
        .getByRole("listitem")
        .filter({ hasText: "Deep Wreck Charter — the Duane on EANx" })
        .getByText(/Advanced Open Water or higher\s+·\s+Deep\s+·\s+Nitrox/),
    ).toBeVisible();
  });
});
