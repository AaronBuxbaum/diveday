import { afterEach, expect, it, vi } from "vitest";
import "@/test/harness";
import "@/test/fake-i18n-request";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { setBookingNitrox } from "@/db/gear/nitrox";
import { bookings, shops, tripsWithDeleted } from "@/db/schema";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { instance } from "@/test/narrow";
import { saveFitFromReady, saveTanksFromReady } from "./gear-actions";

vi.mock("@/db/gear/nitrox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/gear/nitrox")>()),
  setBookingNitrox: vi.fn(),
}));

const fileCtx = fileScopedShopContext();

afterEach(() => vi.clearAllMocks());

async function diverSeat() {
  const { db, shop } = fileCtx;
  await db
    .update(shops)
    .set({ rentalItems: ["nitrox"] })
    .where(eq(shops.id, shop.id));
  const [row] = await db
    .select({ bookingId: bookings.id })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shop.id),
        eq(bookings.status, "booked"),
        eq(bookings.participantType, "diver"),
        isNull(bookings.identityUnconfirmedAt),
        isNull(tripsWithDeleted.courseId),
        ne(tripsWithDeleted.status, "cancelled"),
        gt(tripsWithDeleted.startsAt, new Date(nowDate().getTime() + DAY_MS)),
      ),
    )
    .orderBy(tripsWithDeleted.startsAt)
    .limit(1);
  if (!row) throw new Error("seed has no booked diver");
  const issued = await issueBookingCapability(db, {
    shopId: shop.id,
    bookingId: row.bookingId,
    purpose: "readiness",
  });
  if (!issued) throw new Error("no readiness link");
  return issued.token;
}

async function chooseNitrox(token: string, save = saveTanksFromReady) {
  const form = new FormData();
  form.set("nitrox", "on");
  try {
    await save(token, form);
  } catch (error) {
    return instance(error, Error).message.replace("REDIRECT:", "");
  }
  throw new Error("expected a redirect");
}

it("says the choice was saved when it was", async () => {
  const token = await diverSeat();
  vi.mocked(setBookingNitrox).mockResolvedValue({ ok: true, wantsNitrox: true, certified: true });
  expect(await chooseNitrox(token)).toBe(`/ready/${token}?saved=tanks`);
});

it("does not say the choice was saved when the seat was cancelled first", async () => {
  const token = await diverSeat();
  vi.mocked(setBookingNitrox).mockResolvedValue({ ok: false, reason: "booking_unavailable" });
  expect(await chooseNitrox(token)).toBe(`/ready/${token}?error=tanks`);
});

it("does not say the sizes form was saved when the seat was cancelled before its nitrox answer", async () => {
  const token = await diverSeat();
  vi.mocked(setBookingNitrox).mockResolvedValue({ ok: false, reason: "booking_unavailable" });
  expect(await chooseNitrox(token, saveFitFromReady)).toBe(`/ready/${token}?error=fit`);
});
