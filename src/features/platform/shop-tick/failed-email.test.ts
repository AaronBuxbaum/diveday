import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { sendNotification } from "@/db/messages/notifications";
import { notificationSendQueue } from "@/db/schema";
import { HOUR_MS } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { runShopTick } from "./shop-tick";

const ctx = fileScopedShopContext({ realShop: true });

const mail = vi.hoisted(() => ({ provider: vi.fn() }));
vi.mock("@/lib/messages/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/messages/notifications")>()),
  notificationProviderFromEnvironment: () => mail.provider(),
}));

it("sends a failed email at the next three-hour tick, not the next day", async () => {
  const { db, shop } = ctx;
  const failedAt = new Date("2026-07-21T15:00:05.000Z");
  vi.stubEnv("DIVEDAY_CLOCK", failedAt.toISOString());
  const throttled = fakeEmail({ status: "failed", retryable: true, errorCode: "throttled" });
  await sendNotification(
    db,
    {
      kind: "welcome",
      shopId: shop.id,
      userAccountId: crypto.randomUUID(),
      to: "owner@reef-shop.com",
      locale: "en-US",
      ownerName: "Ola Roe",
      signInUrl: "https://dive.day/sign-in",
      shopName: shop.name,
    },
    throttled.provider,
  );
  const working = fakeEmail();
  mail.provider.mockReturnValue(working.provider);
  const welcomes = () => working.sent.filter((sent) => sent.kind === "welcome").length;

  await runShopTick(db, new Date(failedAt.getTime() + HOUR_MS));
  expect(welcomes()).toBe(0);

  await runShopTick(db, new Date("2026-07-21T18:00:00.000Z"));
  expect(welcomes()).toBe(1);
  const rows = await db
    .select({ status: notificationSendQueue.status })
    .from(notificationSendQueue)
    .where(eq(notificationSendQueue.shopId, shop.id));
  expect(rows).toEqual([{ status: "sent" }]);
});
