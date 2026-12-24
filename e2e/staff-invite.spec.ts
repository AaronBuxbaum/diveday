import { DEMO_SHOP_SLUG } from "../src/db/demo/demo-shop";
import { DEV_STAFF_LOGINS } from "../src/db/demo/dev-credentials";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { factValue } from "./fact-values";
import { expect, signedInAs, test } from "./fixtures";
import { signInAsOwner, signOut } from "./helpers";
import { seedFacts } from "./shop-facts";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

const teamNotAuthorizedCopy = staffTranslator("en-US")("shared.refusal.teamNotAuthorized");

// Real invite links only ever exist inside a real email — there is no
// staff-facing screen that displays them (same reasoning as
// e2e/account-lifecycle.spec.ts's verify/reset links). The `accountToken` fact
// (`/api/test/shop`) mints a real one for an account the real invite action already created, so
// these specs still drive the actual pages and server actions rather than
// stopping at the token-storage layer.

const SHOP = DEMO_SHOP_SLUG;

test.describe("as owner", () => {
  signedInAs("owner");

  test("an owner invites a new instructor, who accepts the invite and lands signed into the shop", async ({
    page,
    request,
  }) => {
    await page.goto(`/shop/${SHOP}/settings/team`);

    const email = `new-instructor-${Date.now()}@example.com`;
    // The invite form opens from its button under the team (ideas item 58).
    const inviteSection = page.locator("#invite");
    await inviteSection.locator("summary").click();
    await inviteSection.getByLabel(staff("settings.team.invite.fullNameLabel")).fill("Priya Nair");
    await inviteSection.getByLabel(staff("settings.team.invite.emailLabel")).fill(email);
    // `exact`, and every role checkbox in this file takes it: `getByLabel`
    // matches on substring, so the moment the role list gained **Assistant
    // Instructor** a bare "Instructor" resolved to two checkboxes and three
    // tests in here died on a strict-mode violation (issue #1680). The
    // ambiguity is the vocabulary's, not the markup's — one role name properly
    // contains another — so the locator is what has to say which it means.
    await inviteSection
      .getByLabel(staff("settings.team.roleLabels.instructor"), { exact: true })
      .check();
    await inviteSection.getByRole("button", { name: staff("settings.team.invite.submit") }).click();

    // Not a URL assertion: FlashParams strips `?notice=invited` via
    // history.replaceState shortly after mount (same reasoning as
    // e2e/account-lifecycle.spec.ts) — the rendered banner is the stable signal.
    await expect(page.getByText(staff("settings.team.notice.invited"))).toBeVisible();
    const row = page.locator("li").filter({ hasText: "Priya Nair" }).filter({ visible: true });
    await expect(row.getByText(staff("settings.team.statusBadge.invited"))).toBeVisible();

    const accountToken = factValue(
      await seedFacts(request, [{ name: "accountToken", email, purpose: "invite" }]),
      "accountToken",
    );
    const { token } = accountToken;

    await page.goto(`/invite/${token}`);
    await page
      .getByLabel(diver("account.common.password"), { exact: true })
      .fill("a-brand-new-password-123");
    await page.getByLabel(diver("account.invite.confirmPassword")).fill("a-brand-new-password-123");
    await page.getByRole("button", { name: diver("account.invite.submit") }).click();

    // Consuming the link signs the new instructor straight into their shop.
    await expect(page).toHaveURL(new RegExp(`/shop/${SHOP}`));

    // The link is one-time: revisiting it now reads as invalid.
    await page.goto(`/invite/${token}`);
    await expect(
      page.getByRole("heading", { name: diver("common.deadLinkHeading") }),
    ).toBeVisible();
  });

  test("an owner cancels a pending invite from its card, and Undo brings it back", async ({
    page,
  }) => {
    await page.goto(`/shop/${SHOP}/settings/team`);
    const inviteSection = page.locator("#invite");
    await inviteSection.locator("summary").click();
    await inviteSection
      .getByLabel(staff("settings.team.invite.fullNameLabel"))
      .fill("Marlo Pending");
    await inviteSection
      .getByLabel(staff("settings.team.invite.emailLabel"))
      .fill(`marlo-pending-${Date.now()}@example.com`);
    await inviteSection
      .getByLabel(staff("settings.team.roleLabels.instructor"), { exact: true })
      .check();
    await inviteSection.getByRole("button", { name: staff("settings.team.invite.submit") }).click();

    const row = page.locator("li").filter({ hasText: "Marlo Pending" }).filter({ visible: true });
    await row.getByRole("button", { name: "Cancel invite for Marlo Pending" }).click();

    await expect(page.getByText("Invite for Marlo Pending canceled.")).toBeVisible();
    await expect(page.locator("li").filter({ hasText: "Marlo Pending" })).toHaveCount(0);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(
      page.locator("li").filter({ hasText: "Marlo Pending" }).filter({ visible: true }),
    ).toBeVisible();
  });

  test("removing a staff member lands immediately with an Undo banner, no confirm dialog", async ({
    page,
    request,
  }) => {
    // Invites a new member, signs in as them, then removes and undoes it —
    // several full navigations and status-toast waits chained in one test.
    // Same aggregate-cost reasoning as the visual specs' `test.setTimeout`: a
    // traced CI failure measured the total sequential cost at 17.7s against
    // the default 15s test timeout, every individual step resolving
    // successfully. The `signedInAs("owner")` above only removes the
    // *first* sign-in's cost — this test signs out and back in as the owner
    // mid-flow (to act on the new hire's account), which is inherently a
    // live re-authentication the cached storageState fixture can't cover.
    test.setTimeout(30_000);
    await page.goto(`/shop/${SHOP}/settings/team`);

    const email = `undo-check-${Date.now()}@example.com`;
    // The invite form opens from its button under the team (ideas item 58).
    const inviteSection = page.locator("#invite");
    await inviteSection.locator("summary").click();
    await inviteSection.getByLabel(staff("settings.team.invite.fullNameLabel")).fill("Talia Reyes");
    await inviteSection.getByLabel(staff("settings.team.invite.emailLabel")).fill(email);
    await inviteSection
      .getByLabel(staff("settings.team.roleLabels.instructor"), { exact: true })
      .check();
    await inviteSection.getByRole("button", { name: staff("settings.team.invite.submit") }).click();
    await expect(page.getByText(staff("settings.team.notice.invited"))).toBeVisible();

    const accountToken = factValue(
      await seedFacts(request, [{ name: "accountToken", email, purpose: "invite" }]),
      "accountToken",
    );
    const { token } = accountToken;
    await page.goto(`/invite/${token}`);
    await page
      .getByLabel(diver("account.common.password"), { exact: true })
      .fill("a-brand-new-password-123");
    await page.getByLabel(diver("account.invite.confirmPassword")).fill("a-brand-new-password-123");
    await page.getByRole("button", { name: diver("account.invite.submit") }).click();
    await expect(page).toHaveURL(new RegExp(`/shop/${SHOP}`));

    // Back as the owner to disable and remove the new hire.
    await signOut(page);
    await signInAsOwner(page);
    await page.goto(`/shop/${SHOP}/settings/team`);
    const row = page.locator("li").filter({ hasText: "Talia Reyes" }).filter({ visible: true });
    await row.getByRole("button", { name: staff("settings.team.staffRow.disable") }).click();
    await expect(row.getByText(staff("settings.team.statusBadge.disabled"))).toBeVisible();

    // Land-then-undo (principle 7, docs/design/principles.md): no confirm()
    // dialog — deletion takes effect immediately and an Undo banner offers
    // a one-tap reversal.
    await row.getByRole("button", { name: /^Delete/ }).click();
    await expect(
      page.locator("li").filter({ hasText: "Talia Reyes" }).filter({ visible: true }),
    ).toHaveCount(0);
    await expect(page.getByText("Deleted Talia Reyes.")).toBeVisible();

    await page.getByRole("button", { name: "Undo" }).click();
    const restoredRow = page
      .locator("li")
      .filter({ hasText: "Talia Reyes" })
      .filter({ visible: true });
    // Back on, and the roster says so by saying nothing: only the exceptional
    // states wear a badge, so "no Disabled pill and no Delete" is what an
    // active account looks like.
    await expect(restoredRow.getByText(staff("settings.team.statusBadge.disabled"))).toHaveCount(0);
    await expect(restoredRow.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
    // The row reads its roles as words now that they are a per-row disclosure
    // (ADR 20260827-the-shops-shelves, slice 9h).
    await expect(
      restoredRow.getByRole("button", { name: "Edit roles for Talia Reyes" }),
    ).toContainText(staff("settings.team.roleLabels.instructor"));
  });

  /**
   * Slice 9h end to end: a row's disclosure closes to save, Undo takes it
   * back in one tap, Escape abandons an edit, and a refusal reopens the row
   * with its words *on that row* rather than in a banner above eleven people
   * (ADR 20260827-the-shops-shelves). Driven on a freshly invited teammate so
   * no seeded staffer's roles leak into the next spec sharing this worker.
   */
  test("a row's roles save when the row closes, undo in one tap, and refuse on the row", async ({
    page,
  }) => {
    await page.goto(`/shop/${SHOP}/settings/team`);

    const email = `row-roles-${Date.now()}@example.com`;
    // The invite form opens from its button under the team (ideas item 58).
    const inviteSection = page.locator("#invite");
    await inviteSection.locator("summary").click();
    await inviteSection
      .getByLabel(staff("settings.team.invite.fullNameLabel"))
      .fill("Rosa Delgado");
    await inviteSection.getByLabel(staff("settings.team.invite.emailLabel")).fill(email);
    await inviteSection
      .getByLabel(staff("settings.team.roleLabels.instructor"), { exact: true })
      .check();
    await inviteSection.getByRole("button", { name: staff("settings.team.invite.submit") }).click();
    await expect(page.getByText(staff("settings.team.notice.invited"))).toBeVisible();

    const row = page.locator("li").filter({ hasText: "Rosa Delgado" }).filter({ visible: true });
    const roles = row.getByRole("button", { name: "Edit roles for Rosa Delgado" });
    await expect(roles).toContainText(staff("settings.team.roleLabels.instructor"));

    // Close is the save — there is no Save button on the row at all.
    await roles.click();
    await row.getByLabel(staff("settings.team.roleLabels.divemaster")).check();
    await roles.click();
    await expect(roles).toContainText(staff("settings.team.roleLabels.divemaster"));
    await expect(row.getByText(staff("settings.team.notice.changesSaved"))).toBeVisible();

    // Undo is one re-save, and offers nothing to undo back.
    await row.getByRole("button", { name: "Undo the role change for Rosa Delgado" }).click();
    await expect(roles).not.toContainText(staff("settings.team.roleLabels.divemaster"));
    await expect(
      row.getByRole("button", { name: "Undo the role change for Rosa Delgado" }),
    ).toHaveCount(0);

    // Escape abandons the edit: the row closes and nothing is written.
    await roles.click();
    await row.getByLabel(staff("settings.team.roleLabels.captain")).check();
    await page.keyboard.press("Escape");
    await expect(roles).toHaveAttribute("aria-expanded", "false");
    await expect(roles).not.toContainText(staff("settings.team.roleLabels.captain"));

    // A refusal reopens the row and says so beside the checkboxes. Exactly one
    // rendering, and it is inside this person's row — never a page banner.
    await roles.click();
    await row.getByLabel(staff("settings.team.roleLabels.instructor"), { exact: true }).uncheck();
    await roles.click();
    await expect(row.getByText(staff("settings.team.notice.rolesInvalid"))).toBeVisible();
    await expect(page.getByText(staff("settings.team.notice.rolesInvalid"))).toHaveCount(1);
    await expect(roles).toHaveAttribute("aria-expanded", "true");
    await expect(roles).toContainText(staff("settings.team.roleLabels.instructor"));
  });

  test("the last-owner guard refuses removing the shop's sole owner", async ({ page }) => {
    await page.goto(`/shop/${SHOP}/settings/team`);

    const ownerRow = page.locator("li").filter({ hasText: DEV_STAFF_LOGINS.owner.email });
    // Delete is intentionally only offered after an account is disabled. A sole
    // owner cannot be disabled, so exercise the same last-owner guard through
    // their own roles disclosure: unticking Owner and closing the row is the
    // save (ADR 20260827-the-shops-shelves, slice 9h).
    await expect(ownerRow.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
    const ownerRoles = ownerRow.getByRole("button", { name: /^Edit roles for / });
    await ownerRoles.click();
    await ownerRow.getByLabel(staff("settings.team.roleLabels.owner")).uncheck();
    await ownerRoles.click();

    // On the row that produced it, once — the page banner never carries it.
    await expect(ownerRow.getByText("the shop needs at least one owner")).toBeVisible();
    await expect(page.getByText("the shop needs at least one owner")).toHaveCount(1);
    await expect(ownerRoles).toHaveAttribute("aria-expanded", "true");
    // Still on: the refusal changed nothing, and an untouched account carries
    // no badge at all.
    await expect(
      page
        .locator("li")
        .filter({ hasText: DEV_STAFF_LOGINS.owner.email })
        .filter({ visible: true })
        .getByText(staff("settings.team.statusBadge.disabled")),
    ).toHaveCount(0);
  });
});

test("a tampered invite token reveals nothing", async ({ page }) => {
  await page.goto("/invite/not-a-real-token");
  await expect(page.getByRole("heading", { name: diver("common.deadLinkHeading") })).toBeVisible();
});

test.describe("as captain", () => {
  signedInAs("captain");

  test("a captain (not owner/manager) is redirected away from team settings", async ({ page }) => {
    await page.goto(`/shop/${SHOP}/settings/team`);
    // The refusal says why instead of teleporting silently — the same
    // explained-landing rule every gate refusal follows. It lands on Today
    // rather than Settings: Settings takes the same owner/manager gate now, so
    // landing there would bounce this captain a second time and lose the
    // reason. FlashParams strips the query, so assert the banner text rather
    // than the URL param.
    await expect(page).toHaveURL(new RegExp(`/shop/${SHOP}(\\?.*)?$`));
    await expect(page.getByText(teamNotAuthorizedCopy)).toBeVisible();
  });
});
