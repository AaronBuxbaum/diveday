import { eq } from "drizzle-orm";
import "@/test/harness";
import { describe, expect, it, vi } from "vitest";
import { peopleWithRemoved, personRoles } from "@/db/schema";
import { SEND_HOLD_MS } from "@/lib/messages/held-sends";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { heldRows, insertHeldRow } from "@/test/held-sends";

const fileCtx = fileScopedShopContext();

vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/features/accounts/step-up", () => ({ hasRequiredStepUp: vi.fn() }));

import { requireStaffSession } from "@/features/accounts/session";
import { hasRequiredStepUp } from "@/features/accounts/step-up";
import { releaseHeldSendAction, undoHeldSendAction } from "./held-sends";

/**
 * **Undo and early release of a counter payment ask no step-up**.
 * Money coming in is not money going out: the tap asks none, so neither does
 * taking it back inside the hold or recording it sooner.
 */
async function heldPayment() {
  const { db, shop } = fileCtx;
  const [owner] = await db
    .select({ personId: personRoles.personId })
    .from(personRoles)
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, personRoles.personId))
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .limit(1);
  if (!owner) throw new Error("fixture needs staff");
  const row = await insertHeldRow(db, {
    shopId: shop.id,
    payload: {
      kind: "counter_payment",
      orderId: crypto.randomUUID(),
      collection: "cash",
      heldAt: new Date(nowMs()).toISOString(),
    },
    actorPersonId: owner.personId,
    runAt: new Date(nowMs() + SEND_HOLD_MS),
  });
  vi.mocked(requireStaffSession).mockResolvedValue({
    user: { shopId: shop.id, personId: owner.personId, roles: ["owner"] },
  } as never);
  return { db, row };
}

async function stillHeld(id: string) {
  return heldRows(fileCtx.db, { id: id });
}

describe("a counter payment's Undo and early release", () => {
  it("takes the payment back without a step-up", async () => {
    const { row } = await heldPayment();
    vi.mocked(hasRequiredStepUp).mockResolvedValue(false);
    expect(await undoHeldSendAction(row.id)).toBe(true);
    expect(await stillHeld(row.id)).toHaveLength(0);
    expect(hasRequiredStepUp).not.toHaveBeenCalled();
  });

  it("releases early without one", async () => {
    const { row } = await heldPayment();
    vi.mocked(hasRequiredStepUp).mockResolvedValue(false);
    await releaseHeldSendAction(row.id);
    expect(await stillHeld(row.id)).toHaveLength(0);
  });
});
