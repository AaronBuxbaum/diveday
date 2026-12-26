import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { type OrderStatus, orders } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { anOrder } from "@/test/diver-money";
import { signInAsPerson } from "@/test/harness";
import { findElements } from "@/test/jsx-inspect";
import { insertPerson } from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { DisabledDemoButton } from "./_components/DisabledDemoButton";
import OrderDetailPage from "./page";

const ctx = fileScopedShopContext();

async function offersRefund(status: OrderStatus, amountPaidCents: number) {
  const { db, shop } = ctx;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const person = await insertPerson(db, shop.id, { fullName: "Refund Rita" });
  const id = randomUUID();
  await db.insert(orders).values(
    anOrder({
      id,
      shopId: shop.id,
      personId: person.id,
      createdByPersonId: owner,
      status,
      totalCents: 9_500,
      amountPaidCents,
      stripeInvoiceId: `in_${id}`,
      stripePaymentIntentId: `pi_${id}`,
    }),
  );
  await signInAsPerson(owner, { claims: { roles: ["owner"] } });
  const page = await OrderDetailPage({
    params: Promise.resolve({ shopSlug: shop.slug, id }),
    searchParams: Promise.resolve({}),
  });
  return findElements<{ variant?: string }>(page, DisabledDemoButton).some(
    ({ props }) => props.variant === "danger",
  );
}

it.each([
  ["paid", 9_500, true],
  ["partly_refunded", 4_750, true],
  ["paid", 0, false],
  ["refunded", 0, false],
  ["open", 9_500, false],
  ["void", 9_500, false],
  ["uncollectible", 9_500, false],
] as const)("a %s invoice holding %s offers its refund: %s", async (status, cents, offered) => {
  expect(await offersRefund(status, cents)).toBe(offered);
});
