import type { Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { factValue } from "./fact-values";
import { expect, test } from "./fixtures";
import { mintOnboardFormPath } from "./setup-link";
import { seedFacts } from "./shop-facts";

const diver = diverTranslator("en-US");

test.use({ privateShopSignIn: false });

// Real verify/reset links only ever exist inside a real email — there is no
// staff-facing screen that displays them (unlike a waiver or readiness
// link), and the token is a hashed DB row rather than something this spec
// can compute the way recap's stateless signed token can (e2e/recap.spec.ts).
// The `accountToken` fact (`/api/test/shop`) mints a real one (test-only, gated identically
// to /api/test/reset) so the happy paths below still drive the actual pages
// and server actions rather than stopping at the token-storage layer.

/** A fresh, isolated owner account via real onboarding — unique per call so parallel/repeat runs never collide. */
async function onboardFreshOwner(page: Page, slug: string) {
  const unique = `${slug}-${Date.now()}`;
  const email = `${unique}@example.com`;
  await page.goto(await mintOnboardFormPath(page));
  await page
    .locator('input[name="shopName"]')
    .filter({ visible: true })
    .fill("Account Lifecycle E2E");
  await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
  await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Riva Okonkwo");
  await page.locator('input[name="ownerEmail"]').filter({ visible: true }).fill(email);
  await page
    .locator('input[name="ownerPassword"]')
    .filter({ visible: true })
    .fill("owner-pass-123");
  await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
  await expect(page).toHaveURL(/\/shop\//);
  return email;
}

test("a valid email-verification link confirms the account through the real page and action", async ({
  page,
  request,
  privateShop,
}) => {
  // This fixture's owner starts unverified and has no deferred welcome issuer,
  // so the fact's token is the account's only verification link.
  const email = privateShop.ownerEmail;
  const accountToken = factValue(
    await seedFacts(request, [{ name: "accountToken", email, purpose: "email_verification" }]),
    "accountToken",
  );
  const { token } = accountToken;

  await page.goto(`/verify/${token}`);
  await page.getByRole("button", { name: diver("account.verify.submit") }).click();
  // Not a URL assertion: FlashParams (src/components/FlashParams.tsx) strips
  // `?confirmed=1` via history.replaceState almost immediately after mount —
  // a deliberate one-shot flash param — so asserting the query string races
  // that effect. The rendered heading is the stable signal.
  await expect(
    page.getByRole("heading", { name: diver("account.verify.confirmedTitle") }),
  ).toBeVisible();

  // The link is one-time: revisiting it (without the flash param) now reads
  // as invalid rather than re-showing the confirm form.
  await page.goto(`/verify/${token}`);
  await expect(page.getByRole("heading", { name: diver("common.deadLinkHeading") })).toBeVisible();
});

test("a valid password-reset link sets a new password and signs the owner in", async ({
  page,
  request,
}) => {
  const email = await onboardFreshOwner(page, "reset-e2e");
  const accountToken = factValue(
    await seedFacts(request, [{ name: "accountToken", email, purpose: "password_reset" }]),
    "accountToken",
  );
  const { token } = accountToken;

  await page.goto(`/reset-password/${token}`);
  // exact: true — "New password" is otherwise a substring match of "Confirm
  // new password" too, and getByLabel's default match is substring-based.
  await page
    .getByLabel(diver("account.resetPassword.newPassword"), { exact: true })
    .fill("a-brand-new-password-123");
  await page
    .getByLabel(diver("account.resetPassword.confirmPassword"))
    .fill("a-brand-new-password-123");
  await page.getByRole("button", { name: diver("account.resetPassword.submit") }).click();

  // Consuming the link signs the owner straight into their shop.
  await expect(page).toHaveURL(/\/shop\//);

  // The link is one-time: revisiting it now reads as invalid.
  await page.goto(`/reset-password/${token}`);
  await expect(page.getByRole("heading", { name: diver("common.deadLinkHeading") })).toBeVisible();
});

/**
 * Against a shop of this test's own (`privateShop`, ADR
 * 20260815-per-test-private-shops) rather than the seeded demo owner: asking
 * for a reset link mints a live `password_reset` capability against the account, and
 * the per-test reset only clears tokens belonging to people it purges — so the
 * four permanent staff keep theirs for the rest of the worker's run. Here the
 * token dies with the shop.
 *
 * The fixture's staff sign-in is disabled for this file: these token and
 * recovery flows begin without a session.
 */
test("forgot-password gives the same generic response whether or not the email is registered", async ({
  page,
  privateShop,
}) => {
  test.setTimeout(60_000);
  await page.goto("/forgot-password");
  await page.getByLabel(diver("account.common.email")).fill(privateShop.ownerEmail);
  await page.getByRole("button", { name: diver("account.forgotPassword.submit") }).click();
  await expect(page).toHaveURL(/\/forgot-password\?sent=1/);
  await expect(page.getByText("If that email has a DiveDay account")).toBeVisible();

  await page.goto("/forgot-password");
  await page.getByLabel(diver("account.common.email")).fill("nobody-registered-e2e@example.com");
  await page.getByRole("button", { name: diver("account.forgotPassword.submit") }).click();
  await expect(page).toHaveURL(/\/forgot-password\?sent=1/);
  await expect(page.getByText("If that email has a DiveDay account")).toBeVisible();
});

test("a tampered email-verification token reveals nothing", async ({ page }) => {
  await page.goto("/verify/not-a-real-token");
  await expect(page.getByRole("heading", { name: diver("common.deadLinkHeading") })).toBeVisible();
});

test("a tampered password-reset token reveals nothing and points back to sign-in", async ({
  page,
}) => {
  await page.goto("/reset-password/not-a-real-token");
  await expect(page.getByRole("heading", { name: diver("common.deadLinkHeading") })).toBeVisible();
  await page.getByRole("link", { name: diver("account.common.backToSignIn") }).click();
  await expect(page).toHaveURL(/\/sign-in/);
});

/**
 * **The dead-link law's account tier, through the real page** (ADR
 * 20260827-first-light, decision 3): a token that belongs to a person names no
 * shop, because a forwarded invite link must not disclose who invited whom —
 * and the mark in the circle is drawn, so nothing in the door is a character
 * that renders differently on every platform (decision 2).
 *
 * `blue-mantis` is the shop every other spec in the fleet works against, so
 * its name is the one a leak would surface first.
 */
test("a dead account-token door draws its mark and names no shop", async ({ page }) => {
  await page.goto("/verify/not-a-real-token");
  await expect(page.getByRole("heading", { name: diver("common.deadLinkHeading") })).toBeVisible();
  // The drawn mark in the circle, and DiveDay's wordmark above it: every dead
  // link wears both since the visual review of 2026-10-24 (B29), and nothing
  // else in the door is a drawing.
  await expect(page.locator('main > div[aria-hidden="true"] svg')).toHaveCount(1);
  await expect(page.locator("main svg")).toHaveCount(2);
  const door = await page.locator("main").innerText();
  expect(door).not.toMatch(/\p{Extended_Pictographic}/u);
  expect(door).not.toContain("Blue Mantis");
});

test("sign-in links to forgot-password", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: diver("account.signIn.forgotPassword") }).click();
  await expect(page).toHaveURL(/\/forgot-password/);
});

test("email sign-in waits for human confirmation and refuses replay", async ({
  page,
  request,
  context,
}) => {
  const email = await onboardFreshOwner(page, "magic-e2e");
  const verify = factValue(
    await seedFacts(request, [{ name: "accountToken", email, purpose: "email_verification" }]),
    "accountToken",
  );
  await page.goto(`/verify/${verify.token}`);
  await page.getByRole("button", { name: diver("account.verify.submit") }).click();
  await expect(
    page.getByRole("heading", { name: diver("account.verify.confirmedTitle") }),
  ).toBeVisible();
  const issued = factValue(
    await seedFacts(request, [{ name: "accountToken", email, purpose: "magic_sign_in" }]),
    "accountToken",
  );
  await context.clearCookies();
  const path = `/email-sign-in/${issued.token}`;
  await page.goto(path);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: diver("account.magicSignIn.confirmTitle") }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: diver("account.magicSignIn.confirm") }),
  ).toBeVisible();
  await page.getByRole("button", { name: diver("account.magicSignIn.confirm") }).click();
  await expect(page).toHaveURL(/\/shop\//);
  await context.clearCookies();
  await page.goto(path);
  await page.getByRole("button", { name: diver("account.magicSignIn.confirm") }).click();
  await expect(page.getByText(diverTranslator("en-US")("account.magicSignIn.error"))).toBeVisible();
});

test("email sign-in request shows a generic confirmation", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("link", { name: diver("account.magicSignIn.title") }).click();
  await expect(
    page.getByRole("heading", { name: diver("account.magicSignIn.title") }),
  ).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill("missing@example.com");
  await page.getByRole("button", { name: diver("account.magicSignIn.submit") }).click();
  await expect(
    page.getByRole("heading", { name: diver("account.magicSignIn.sentTitle") }),
  ).toBeVisible();
});
