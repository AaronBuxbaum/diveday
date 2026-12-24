import type { BrowserContext, Locator, Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import { openDiverFileGroup } from "./helpers";
import { seedFacts } from "./shop-facts";

const pendingCopy = staffTranslator("en-US")("benchFollowUp.ready.pending");
const readyNotConfiguredCopy = staffTranslator("en-US")("benchFollowUp.notice.readyNotConfigured");
const billStripeFailedCopy = staffTranslator("en-US")("benchFollowUp.notice.billStripeFailed");

const staffCopy = staffTranslator("en-US");

/** Same-code refusals need this action's redirect, then the queued reset restoration. */
async function finishLineAction(page: Page, submit: Locator, notice: string) {
  const path = new URL(page.url()).pathname;
  await Promise.all([
    page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname === path &&
        candidate.headers()["x-action-redirect"]?.includes(`notice=${notice}`) === true,
    ),
    submit.click(),
  ]);
  // FlashParams consumes notice query params immediately; the action's own
  // pending state marks the committed result even when its URL is already clean.
  await expect(page.locator('button[aria-busy="true"]')).toHaveCount(0);
  // KeepTypedOnRefusal restores after React's reset on the next animation frame.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

async function assertValidationRefusalSurvivesDelete(
  page: Page,
  context: BrowserContext,
  kind: "add" | "edit",
) {
  await page.goto("/shop/blue-mantis/gear/work-orders");
  const path = await page
    .getByRole("link", { name: /Breathes wet at depth/ })
    .first()
    .getAttribute("href");
  if (!path) throw new Error("Seeded work order is missing");

  await page.goto(path);
  if (kind === "add") {
    await page.getByText(staffCopy("workOrders.detail.addPartOrLabor"), { exact: true }).click();
    await page.locator("#new-line-description").fill("Deleted-ticket service kit");
    await page.locator("#new-line-amount").fill("bad");
  } else {
    await page
      .getByRole("button", { name: /^Change / })
      .first()
      .click();
    await page
      .getByRole("button", { name: staffCopy("workOrders.detail.editLine"), exact: true })
      .click();
    await page
      .locator("[data-row-menu]")
      .getByLabel(staffCopy("workOrders.form.unitAmount"))
      .fill("bad");
  }

  const other = makeActivitySafe(await context.newPage());
  try {
    await other.goto(path);
    await other.getByRole("button", { name: staffCopy("workOrders.detail.delete") }).click();
    await expect(
      other.getByText(staffCopy("workOrders.notice.deleted"), { exact: true }),
    ).toBeVisible();
  } finally {
    await other.close();
  }

  const action =
    kind === "add"
      ? page.locator("form:has(#new-line-description)").getByRole("button", {
          name: staffCopy("workOrders.detail.addLine"),
          exact: true,
        })
      : page
          .locator("[data-row-menu]")
          .getByRole("button", { name: staffCopy("workOrders.form.save"), exact: true });
  await action.click();
  await expect(
    page.getByText(staffCopy("workOrders.notice.invalidAmount"), { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  await expect(page.locator("#new-line-description")).toHaveCount(0);
  await expect(page.locator("[data-row-menu]")).toHaveCount(0);
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(
    page.getByText(staffCopy("workOrders.notice.restored"), { exact: true }),
  ).toBeVisible();
}

/**
 * The bench (ADR 20261008-gear-work-orders): opening a ticket on a diver's own
 * gear, working it, pricing it, and handing it back.
 *
 * Every write lands on blue-mantis on purpose — the work-order tables are
 * reset-owned (deleted and re-seeded by `/api/test/reset`, src/db/seed/index.ts), so
 * nothing a test opens here leaks into the next spec.
 */
test.describe("staff", () => {
  signedInAsOwner();

  test("opens a ticket at the counter and puts it on the bench", async ({ page }) => {
    // The bench is the Gear section's second tab, and the register is the
    // first: the two are one pillar.
    await page.goto("/shop/blue-mantis/gear");
    await page.getByRole("link", { name: staffCopy("workOrders.title"), exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Gear" })).toBeVisible();

    await page
      .getByRole("link", { name: staffCopy("workOrders.new.title") })
      .first()
      .click();
    // The diver comes from the same person search the rest of the staff
    // surfaces use; `?diverq=` is the state that search leaves behind.
    await page.goto("/shop/blue-mantis/gear/work-orders?add=1&diverq=Diego+Alvarez");
    await page.getByRole("link", { name: "Diego Alvarez" }).first().click();
    const chooseAgain = page.getByRole("link", { name: staffCopy("workOrders.new.chooseAgain") });
    await expect(chooseAgain).toBeVisible();
    const chooseAgainBox = await chooseAgain.boundingBox();
    if (!chooseAgainBox) throw new Error("Customer chooser link is missing");
    expect(chooseAgainBox.height).toBeGreaterThanOrEqual(44);

    // Nothing of his is on file yet in this spec's run, so the piece he
    // brought in is recorded first.
    await page.locator("details#add-piece > summary").click();
    await page.getByLabel(staffCopy("workOrders.form.kind")).selectOption("regulator");
    await page.getByLabel(staffCopy("workOrders.form.brandModel")).fill("Apeks XTX50");
    await page.getByLabel(staffCopy("workOrders.form.serialNumber")).fill("E2E-77001");
    await page.getByRole("button", { name: staffCopy("workOrders.new.addPiece") }).click();
    await expect(page.getByText(staffCopy("workOrders.notice.pieceAdded"))).toBeVisible();

    // **A refusal keeps the paragraph** (fifth loop, item 14): sent without
    // a piece ticked, the form comes back saying so, with the customer's
    // words still in the box.
    await page
      .getByLabel(staffCopy("workOrders.form.reportedProblem"))
      .fill("Second stage free-flows when wet.");
    await page.getByRole("button", { name: staffCopy("workOrders.new.submit") }).click();
    await expect(page.getByText(staffCopy("workOrders.notice.noItems"))).toBeVisible();
    await expect(page.getByLabel(staffCopy("workOrders.form.reportedProblem"))).toHaveValue(
      "Second stage free-flows when wet.",
    );

    await page.getByLabel(/Apeks XTX50/).check();
    await page.getByRole("button", { name: staffCopy("workOrders.new.submit") }).click();

    await expect(page.getByRole("heading", { level: 1, name: "Diego Alvarez" })).toBeVisible();
    await expect(page.getByText(staffCopy("workOrders.notice.opened"))).toBeVisible();
    await expect(
      page.getByText(staffCopy("workOrders.status.received"), { exact: true }).first(),
    ).toBeVisible();
    // The ticket's number, what the counter reads down the phone.
    await expect(page.getByText(/^#\d+$/).first()).toBeVisible();

    // On the bench: one button per move, the next step first.
    await page.getByRole("button", { name: staffCopy("workOrders.status.in_progress") }).click();
    await expect(page.getByText(staffCopy("workOrders.notice.moved"))).toBeVisible();
  });

  test("prices a ticket from its table, and corrects a line from its menu", async ({ page }) => {
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /Breathes wet at depth/ })
      .first()
      .click();
    await page
      .getByRole("heading", { level: 2, name: staffCopy("workOrders.detail.linesHeading") })
      .waitFor();

    await page.getByText(staffCopy("workOrders.detail.addPartOrLabor"), { exact: true }).click();
    await page
      .getByLabel(staffCopy("workOrders.form.description"))
      .last()
      .fill("Second-stage service kit");
    await page.getByLabel(staffCopy("workOrders.form.unitAmount")).last().fill("42");
    await page
      .getByRole("button", { name: staffCopy("workOrders.detail.addLine"), exact: true })
      .click();
    await expect(page.getByText(staffCopy("workOrders.notice.lineAdded"))).toBeVisible();

    // The table is for reading; a figure changes behind the line's own menu.
    await page.getByRole("button", { name: "Change Second-stage service kit" }).last().click();
    await page
      .getByRole("button", { name: staffCopy("workOrders.detail.editLine"), exact: true })
      .click();
    const price = page
      .locator("[data-row-menu]")
      .getByLabel(staffCopy("workOrders.form.unitAmount"));
    await price.fill("bad");
    for (const refusedPrice of ["bad", "still bad"]) {
      await price.fill(refusedPrice);
      await finishLineAction(
        page,
        page
          .locator("[data-row-menu]")
          .getByRole("button", { name: staffCopy("workOrders.form.save") }),
        "invalid-amount",
      );
      await expect(price).toHaveValue(refusedPrice);
      await expect(
        page
          .locator("[data-row-menu]")
          .getByText(staffCopy("workOrders.notice.invalidAmount"), { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(staffCopy("workOrders.notice.invalidAmount"), { exact: true }),
      ).toHaveCount(1);
    }
    await price.fill("45");
    await finishLineAction(
      page,
      page
        .locator("[data-row-menu]")
        .getByRole("button", { name: staffCopy("workOrders.form.save") }),
      "line-saved",
    );
    await expect(page.getByText(staffCopy("workOrders.notice.lineSaved"))).toBeVisible();
    await expect(page.getByRole("cell", { name: "$45.00" }).first()).toBeVisible();
  });

  test("a refused add keeps its figures across redirects and repeated additions return to the total", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /Breathes wet at depth/ })
      .first()
      .click();
    const door = page.getByText(staffCopy("workOrders.detail.addPartOrLabor"), { exact: true });
    await door.click();
    const form = page.locator("form").filter({ has: page.locator("#new-line-description") });
    const description = form.getByLabel(staffCopy("workOrders.form.description"), { exact: true });
    const amount = form.getByLabel(staffCopy("workOrders.form.unitAmount"), { exact: true });
    await amount.fill("bad");
    for (const refusedPart of ["First refused kit", "Second refused kit"]) {
      await description.fill(refusedPart);
      await finishLineAction(
        page,
        form.getByRole("button", { name: staffCopy("workOrders.detail.addLine"), exact: true }),
        "invalid-amount",
      );
      await expect(
        page.getByText(staffCopy("workOrders.notice.invalidAmount"), { exact: true }),
      ).toBeVisible();
      await expect(
        form.getByText(staffCopy("workOrders.notice.invalidAmount"), { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText(staffCopy("workOrders.notice.invalidAmount"), { exact: true }),
      ).toHaveCount(1);
      await expect(description).toHaveValue(refusedPart);
      await expect(amount).toHaveValue("bad");
    }
    for (const part of ["First counter kit", "Second counter kit"]) {
      if (!(await form.isVisible())) await door.click();
      await description.fill(part);
      await amount.fill("12");
      await finishLineAction(
        page,
        form.getByRole("button", { name: staffCopy("workOrders.detail.addLine"), exact: true }),
        "line-added",
      );
      await expect(
        page.getByText(staffCopy("workOrders.notice.lineAdded"), { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("cell", { name: part, exact: true })).toBeVisible();
      await expect(form).not.toBeVisible();
      await expect(page.locator("#work-order-total")).toBeFocused();
    }
  });

  test("alternate moves remain inside a ticket resized to phone width", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /Breathes wet at depth/ })
      .first()
      .click();
    const trigger = page.getByRole("button", {
      name: staffCopy("workOrders.detail.otherMoves"),
      exact: true,
    });
    await trigger.click();
    await page.setViewportSize({ width: 390, height: 844 });
    const panel = page.locator("[data-more-menu-panel]");
    await expect.poll(async () => (await panel.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
    const bounds = await panel.boundingBox();
    if (!bounds) throw new Error("Alternate moves menu is missing");
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  });

  // Each editor is an independent race and gets its own test budget.
  for (const kind of ["add", "edit"] as const) {
    test(`a ${kind} validation refusal stays visible when another desk deletes the ticket`, async ({
      page,
      context,
    }) => {
      await assertValidationRefusalSurvivesDelete(page, context, kind);
    });
  }

  test("records the work done, then hands the gear back", async ({ page }) => {
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /Breathes wet at depth/ })
      .first()
      .click();
    await page
      .getByRole("heading", { level: 2, name: staffCopy("workOrders.work.heading") })
      .waitFor();

    // The Work done record: the one act that moves a piece's due date, and
    // only with what the technician marks passed.
    await page.getByLabel("Service", { exact: true }).first().selectOption("passed");
    await page.getByRole("button", { name: staffCopy("workOrders.work.record") }).click();
    await expect(page.getByRole("status")).toHaveText(staffCopy("workOrders.notice.workRecorded"));
    await expect(
      page.getByRole("button", { name: staffCopy("workOrders.work.record") }),
    ).toHaveCount(0);

    // Ready for its owner, then collected, and collected is the end of it.
    await page.getByRole("button", { name: staffCopy("workOrders.status.ready") }).click();
    await expect(page.getByText(staffCopy("workOrders.notice.moved"))).toBeVisible();
    await page.getByRole("button", { name: "Picked up" }).click();
    // The history is what answers "who said this was ready" a year later.
    await expect(page.getByText("Ready for pickup to Picked up")).toBeVisible();
    // A collected ticket has nowhere left to move.
    await expect(
      page.getByRole("button", { name: staffCopy("workOrders.status.in_progress") }),
    ).toHaveCount(0);
  });

  test("prints a claim tag with no money on it", async ({ page }) => {
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /free-flows/ })
      .first()
      .click();
    await page.getByRole("link", { name: staffCopy("workOrders.detail.claimTag") }).click();

    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: staffCopy("workOrders.tag.piecesHeading") }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: staffCopy("workOrders.tag.problemHeading") }),
    ).toBeVisible();
    await expect(page.getByText(/^#\d+$/)).toBeVisible();
    // Not a receipt and not a waiver: no total, nothing to sign.
    await expect(page.getByText("Total:")).toHaveCount(0);
  });

  test("the diver's own record carries their gear and their tickets", async ({ page }) => {
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /Inflator sticks open/ })
      .first()
      .click();
    // Wait for the ticket itself: a `textContent()` read straight off the
    // click can still be the board's own heading.
    await page
      .getByRole("heading", { level: 2, name: staffCopy("workOrders.detail.linesHeading") })
      .waitFor();
    const owner = await page.getByRole("heading", { level: 1 }).textContent();
    // Reached through the diver search, because the list is paged and the
    // seeded owner of this ticket is not on its first page.
    await page.goto(`/shop/blue-mantis/divers?q=${encodeURIComponent(owner ?? "")}`);
    await page
      .getByRole("link", { name: owner ?? "" })
      .first()
      .click();

    // A file group like the others on the record, opened the way the rest of
    // the diver specs open one.
    await openDiverFileGroup(page, "Gear they own");
    // The ticket sits under the piece it is for (Aaron, 2026-10-23).
    const bcd = page.getByRole("listitem").filter({ hasText: "BCD" }).first();
    await expect(bcd.getByRole("link", { name: /Inflator sticks open/ })).toBeVisible();
    await expect(page.getByRole("link", { name: staffCopy("workOrders.new.title") })).toBeVisible();
  });

  /**
   * **What the customer hears, and what they owe** (ADR
   * 20261008-work-order-follow-up). Moving a ticket to ready records the
   * ready message on the ticket; this fleet has no mail provider, so the
   * record says so rather than claiming it went. The bill is the order path:
   * with no Stripe account the ticket only says where it is paid, and with the
   * test double's account it goes as far as Stripe, which this fleet cannot
   * reach (the boundary e2e/invoicing.spec.ts documents).
   */
  test("moving a ticket to ready records the message to the customer", async ({ page }) => {
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /Inflator sticks open/ })
      .first()
      .click();
    await page
      .getByRole("heading", { level: 2, name: staffCopy("workOrders.detail.linesHeading") })
      .waitFor();
    const card = page.getByRole("region", { name: staffCopy("benchFollowUp.card.title") });
    await expect(card.getByText(pendingCopy)).toBeVisible();

    await page
      .getByRole("button", { name: staffCopy("workOrders.detail.otherMoves"), exact: true })
      .click();
    await page.getByRole("button", { name: staffCopy("workOrders.status.ready") }).click();
    await expect(page.getByText(staffCopy("workOrders.notice.moved"))).toBeVisible();
    await expect(card.getByText(staffCopy("benchFollowUp.ready.notConfigured"))).toBeVisible();
    await expect(card.getByText(pendingCopy)).toHaveCount(0);
    await card.getByRole("button", { name: staffCopy("benchFollowUp.ready.resend") }).click();
    await expect(card.getByText(readyNotConfiguredCopy)).toBeVisible();
  });

  // A ticket that is ready with no message on record — set straight in the
  // database by the `?bench=1` trouble state, the way a status written outside
  // the move would leave it. This is the card's own third reading of the ready
  // line, and the page loading at all with it is the point: a screenshot of
  // this state once showed the error boundary instead of the ticket.
  test("a ready ticket with no message on record loads with its bill card", async ({
    page,
    request,
  }) => {
    await seedFacts(request, ["troublePanels", "bench"]);
    await seedFacts(request, ["stripeAccount"]);
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /Inflator sticks open/ })
      .first()
      .click();
    const card = page.getByRole("region", { name: staffCopy("benchFollowUp.card.title") });
    await expect(card.getByText(staffCopy("benchFollowUp.ready.notSent"))).toBeVisible();
    await expect(
      card.getByRole("button", { name: staffCopy("benchFollowUp.ready.send") }),
    ).toBeVisible();
    await expect(card.getByText("Total: $89.00")).toBeVisible();
    await expect(
      card.getByRole("button", { name: staffCopy("benchFollowUp.bill.send") }),
    ).toBeVisible();
  });

  test("the bill goes through an order, and only once the shop can take money", async ({
    page,
    request,
  }) => {
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /Inflator sticks open/ })
      .first()
      .click();
    const card = page.getByRole("region", { name: staffCopy("benchFollowUp.card.title") });
    // Unconnected: the total and how to record it paid at pickup, and no bill.
    await expect(card.getByText(staffCopy("benchFollowUp.bill.paidAtPickup"))).toBeVisible();
    await expect(card.getByRole("button", { name: "Cash" })).toBeVisible();
    await expect(
      card.getByRole("button", { name: staffCopy("benchFollowUp.bill.send") }),
    ).toHaveCount(0);

    // The test double: connected and charges-enabled, without calling Stripe.
    await seedFacts(request, ["stripeAccount"]);
    await page.reload();
    await card.getByRole("button", { name: staffCopy("benchFollowUp.bill.send") }).click();
    await expect(card.getByText(billStripeFailedCopy)).toBeVisible();
    // Nothing was linked, so the ticket still offers the bill.
    await expect(
      card.getByRole("button", { name: staffCopy("benchFollowUp.bill.send") }),
    ).toBeVisible();
  });

  test("deleting a ticket is soft, and the board offers it back", async ({ page }) => {
    await page.goto("/shop/blue-mantis/gear/work-orders");
    await page
      .getByRole("link", { name: /Second stage free-flows on the surface/ })
      .first()
      .click();
    await page.getByRole("button", { name: staffCopy("workOrders.detail.delete") }).click();

    await expect(page.getByText(staffCopy("workOrders.notice.deleted"))).toBeVisible();
    await page.goto("/shop/blue-mantis/gear/work-orders?view=deleted");
    await page
      .getByRole("button", { name: /Restore/ })
      .first()
      .click();
    await expect(page.getByText(staffCopy("workOrders.notice.restored"))).toBeVisible();
  });
});
