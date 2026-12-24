import { expect, it } from "vitest";
import "@/test/fake-analytics";
import { createGearItem } from "@/db/gear/gear-items";
import { reserveGearUnit } from "@/db/gear/gear-reservations";
import { tripReservationWindow } from "@/lib/gear/gear";
import { DAY_MS } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  mustCreate,
  SETUP_PICK,
  shopBooking,
} from "@/test/substrate-fixtures/db/gear-test-fixtures";
import { resolveTripNotice } from "./_components/trip-notice-resolution";
import { saveDetailsSection } from "./details-actions";

const ctx = fileScopedShopContext();
const pad = (value: number) => String(value).padStart(2, "0");

it("tells the desk beside Timing when a retime takes a diver's BCD away", async () => {
  const { db, shop } = ctx;
  await signInAsPerson(await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL), {
    claims: { roles: ["owner"] },
  });
  const maya = await shopBooking(db, shop.id, "Maya Gearloss");
  const lena = await shopBooking(db, shop.id, "Lena Gearloss");
  const bcd = mustCreate(
    await createGearItem(db, { shopId: shop.id, kind: "bcd", label: "BCD #88", size: "M" }),
  );
  const own = tripReservationWindow(maya.trip, shop.timezone);
  const nextStart = new Date(maya.trip.startsAt.getTime() + DAY_MS);
  const nextEnd = new Date(maya.trip.endsAt.getTime() + DAY_MS);
  const next = tripReservationWindow({ startsAt: nextStart, endsAt: nextEnd }, shop.timezone);
  for (const [bookingId, window] of [
    [maya.bookingId, own],
    [lena.bookingId, next],
  ] as const)
    expect(
      await reserveGearUnit(db, {
        shopId: shop.id,
        gearItemId: bcd.id,
        bookingId,
        reservedFrom: window.from,
        reservedUntil: window.until,
        screen: SETUP_PICK,
      }),
    ).toMatchObject({ ok: true });

  const start = utcToWallTime(nextStart, shop.timezone);
  const end = utcToWallTime(nextEnd, shop.timezone);
  const form = new FormData();
  form.set("title", maya.trip.title);
  form.set("date", `${start.year}-${pad(start.month)}-${pad(start.day)}`);
  form.set("startTime", `${pad(start.hour)}:${pad(start.minute)}`);
  form.set("endTime", `${pad(end.hour)}:${pad(end.minute)}`);
  form.set("capacity", String(maya.trip.capacity));
  form.set("plannedDives", String(maya.trip.plannedDives));
  const url = new URL(
    await redirectedTo(() => saveDetailsSection({ tripId: maya.trip.id, section: "timing" }, form)),
    "https://dive.day",
  );
  const param = (name: string) => url.searchParams.get(name) ?? undefined;
  const notice = resolveTripNotice({
    notice: param("notice"),
    count: param("count"),
    form: param("form"),
    tripId: maya.trip.id,
    locale: "en-US",
  });
  expect(notice).toEqual({
    form: "timing",
    tone: "warning",
    text: "Changes saved. 1 gear assignment released. Reassign on the prep page.",
  });
});
