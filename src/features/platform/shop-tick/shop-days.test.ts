import { eq } from "drizzle-orm";
import { beforeEach, expect, it, vi } from "vitest";
import { personRoles, shops } from "@/db/schema";
import { setBookkeeper } from "@/features/money/bookkeeper";
import type { Notification } from "@/lib/messages/notifications";
import { toEmail } from "@/lib/people/email";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { runShopTick, shopTickIsHealthy } from "./shop-tick";

const ctx = fileScopedShopContext({ realShop: true });

const mail = vi.hoisted((): { down: boolean; sent: Notification[] } => ({ down: false, sent: [] }));
vi.mock("@/lib/messages/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/messages/notifications")>()),
  notificationProviderFromEnvironment: () => ({
    async send(notification: Notification) {
      if (mail.down) {
        return { status: "failed", retryable: true, httpStatus: 503, errorCode: "boom" };
      }
      mail.sent.push(notification);
      return { status: "sent", providerMessageId: `m-${mail.sent.length}` };
    },
  }),
}));

beforeEach(async () => {
  mail.down = false;
  mail.sent.length = 0;
  await ctx.db.update(shops).set({ timezone: "America/New_York" }).where(eq(shops.id, ctx.shop.id));
});

async function tick(iso: string) {
  vi.stubEnv("DIVEDAY_CLOCK", iso);
  return runShopTick(ctx.db, new Date(iso));
}

const sentOf = (kind: Notification["kind"]) => mail.sent.filter((sent) => sent.kind === kind);

async function nameBookkeeper() {
  const owner = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  await setBookkeeper(ctx.db, {
    shopId: ctx.shop.id,
    timeZone: "America/New_York",
    email: toEmail("books@example.com"),
    personId: owner,
    now: new Date("2026-10-20T15:00:00Z"),
  });
  return owner;
}

it("still sends the month's files on the 4th after two failed days", async () => {
  await nameBookkeeper();
  mail.down = true;
  await tick("2026-11-02T15:00:00Z");
  await tick("2026-11-03T15:00:00Z");
  expect(sentOf("bookkeeper_month_end")).toHaveLength(0);

  mail.down = false;
  await tick("2026-11-04T15:00:00Z");
  await tick("2026-11-04T18:00:00Z");
  expect(sentOf("bookkeeper_month_end")).toHaveLength(1);
});

it("stays healthy while whoever named the bookkeeper may no longer export", async () => {
  const owner = await nameBookkeeper();
  await ctx.db.delete(personRoles).where(eq(personRoles.personId, owner));
  const summary = await tick("2026-11-02T15:00:00Z");
  expect(summary["bookkeeper-month-end"]).toMatchObject({ setterLapsed: 1, sent: 0 });
  expect(shopTickIsHealthy(summary)).toBe(true);
});

it("sends the Monday email once, in the shop's own Monday morning", async () => {
  await tick("2026-07-26T15:00:00Z");
  await tick("2026-07-27T09:00:00Z");
  expect(sentOf("weekly_digest")).toHaveLength(0);

  await tick("2026-07-27T12:00:00Z");
  const first = sentOf("weekly_digest").length;
  expect(first).toBeGreaterThan(0);
  await tick("2026-07-27T15:00:00Z");
  expect(sentOf("weekly_digest")).toHaveLength(first);
});
