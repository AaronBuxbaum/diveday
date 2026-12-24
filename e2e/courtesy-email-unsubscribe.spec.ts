import { diverTranslator } from "../src/i18n/messages";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import { seedFacts } from "./shop-facts";

const diver = diverTranslator("en-US");

/**
 * Leo (persona 15) — self-serve email unsubscribe, the general counterpart to
 * `last-minute-fill.spec.ts`'s last-minute-list unsubscribe: a person-level
 * opt-out covering `waitlist_invite` and `trip_recap`. The public last-minute
 * list form is reused only to create a real `people` row with a known email
 * (via `findOrCreatePerson`) — this test isn't exercising the last-minute
 * list itself, just the cheapest public path to a person who can then be
 * opted out of courtesy email.
 *
 * The `courtesyEmailUnsubscribe` fact (`/api/test/shop`) mints a real
 * `courtesy_email_unsubscribe` capability (test-only, gated
 * identically to `/api/test/reset`) so this drives the actual
 * `/unsubscribe/[token]` page and server action, since the real send flow
 * can't reach a live email in e2e and the token is otherwise only ever
 * readable from inside a `waitlist_invite`/`trip_recap` email and hashed at
 * rest.
 */
test("a diver can self-serve unsubscribe from courtesy email (wait-list openings, recaps)", async ({
  page,
  request,
}) => {
  await page.goto("/s/blue-mantis");
  // Scoped to the wait-list card: the schedule page carries a second form
  // now ("Nothing on a date that works?"), which legitimately asks for a
  // name and an email too, and getByLabel matches by substring.
  const waitList = page.locator("#last-minute-list");
  await waitList.locator("summary").click();
  await waitList.getByLabel("Name").fill("Priya Nair");
  await waitList.getByLabel("Email").fill("priya.courtesy.e2e@example.com");
  await page.getByRole("button", { name: diver("lastMinute.submit") }).click();
  await expect(
    page.getByRole("heading", { name: diver("lastMinute.joinedHeading") }),
  ).toBeVisible();

  const courtesyEmailUnsubscribe = factValue(
    await seedFacts(request, [
      { name: "courtesyEmailUnsubscribe", email: "priya.courtesy.e2e@example.com" },
    ]),
    "courtesyEmailUnsubscribe",
  );
  const { token } = courtesyEmailUnsubscribe;

  await page.goto(`/unsubscribe/${token}`);
  await expect(
    page.getByRole("heading", { name: diver("courtesyEmailUnsubscribe.title") }),
  ).toBeVisible();
  await expect(
    page.getByText(diver("notifications.whatsappTemplate.exampleShopName")),
  ).toBeVisible();
  await page.getByRole("button", { name: diver("courtesyEmailUnsubscribe.submit") }).click();
  await expect(page.getByRole("heading", { name: "You’re unsubscribed" })).toBeVisible();

  // Revisiting the same link is idempotent, not a dead link.
  await page.goto(`/unsubscribe/${token}`);
  await expect(page.getByRole("heading", { name: "You’re unsubscribed" })).toBeVisible();
});
