import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { startTipCheckout } from "@/db/money/tips";
import { bookings, notificationDeliveries, recapPhotos } from "@/db/schema/index";
import { listStaff } from "@/db/trips/trips";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import { fakeCheckout, fakeEmail, fakeSms } from "@/test/fakes";
import { sendDueRecaps } from "@/test/words-wiring";
import {
  addCrewRecapPhoto,
  addRecapPhoto,
  canAddCrewRecapPhoto,
  canAddRecapPhoto,
  deleteCrewRecapPhoto,
  deleteRecapPhoto,
  listCrewRecapPhotosForTrips,
  listRecapPhotosForTrips,
} from "./recap-photos.store";
import { hasSentTripRecap, setTripRecapShoutout } from "./recap-send.store";
import { MAX_RECAP_CAPTION_LENGTH, MAX_RECAP_PHOTOS_PER_BOOKING } from "./recap-types";
import { getRecapPageData, getRecapPageState } from "./store";

import { recapFixtureContext } from "./store.test-support";

const ORIGIN = "https://diveday.test";

const recapContext = (
  source: Awaited<ReturnType<typeof seededShopContext>> = ctx,
  diver?: { fullName: string; email: string },
) => recapFixtureContext(source, diver);

const rowsFor = (db: Awaited<ReturnType<typeof recapContext>>["db"], bookingId: string) =>
  db.select().from(notificationDeliveries).where(eq(notificationDeliveries.bookingId, bookingId));

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

async function pendingTipContext() {
  const ctx = await recapContext();
  await upsertShopStripeAccount(ctx.db, ctx.shop.id, "acct_test");
  await setShopStripeAccountStatus(ctx.db, "acct_test", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const started = await startTipCheckout(
    ctx.db,
    {
      shopId: ctx.shop.id,
      bookingId: ctx.bookingId,
      amountCents: 1000,
      successUrl: "https://diveday.example/recap/tok?tip=paid",
      cancelUrl: "https://diveday.example/recap/tok?tip=cancelled",
      lineDescription: "CALLER_TIP_LABEL",
    },
    fakeCheckout(),
  );
  if (!started.ok) throw new Error(`tip start failed: ${started.reason}`);
  return { ...ctx, checkoutUrl: started.checkoutUrl };
}

describe("a held seat's recap", () => {
  // The recap is about the matched diver record and goes to its
  // address, and whoever took the seat may be someone else.
  it("waits for staff to confirm who it is, and is not owed meanwhile", async () => {
    const { db, shop, reef, bookingId, afterTrip } = await recapContext();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: afterTrip })
      .where(eq(bookings.id, bookingId));
    expect(await getRecapPageData(db, bookingId)).toBeNull();
    const email = fakeEmail();
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    expect(
      email.sent.filter((n) => n.kind === "trip_recap" && n.bookingId === bookingId),
    ).toHaveLength(0);
    expect(await rowsFor(db, bookingId)).toHaveLength(0);

    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null })
      .where(eq(bookings.id, bookingId));
    expect(await getRecapPageData(db, bookingId)).not.toBeNull();
    expect(await hasSentTripRecap(db, shop.id, reef.id)).toBe(false);
  });
});

describe("getRecapPageData tip reconciliation", () => {
  it("never shows a tip as paid on a bare return-URL alone — only once Stripe confirms it", async () => {
    const { db, bookingId } = await pendingTipContext();
    // Stripe itself now confirms this session actually paid.
    const data = await getRecapPageData(
      db,
      bookingId,
      fakeCheckout({
        async retrieveCheckoutSession() {
          return {
            status: "ok",
            session: {
              stripeSessionId: "cs_1",
              stripeStatus: "complete",
              paymentStatus: "paid",
              checkoutUrl: null,
              amountTotalCents: 1000,
              taxAmountCents: null,
              stripeCustomerId: null,
              expiresAt: new Date("2099-01-01T00:00:00Z"),
            },
          };
        },
      }),
    );
    expect(data?.tip?.status).toBe("paid");
  });

  it("expires a stale pending tip once Stripe reports the session gone, instead of offering a dead link forever", async () => {
    const { db, bookingId } = await pendingTipContext();
    const data = await getRecapPageData(
      db,
      bookingId,
      fakeCheckout({
        async retrieveCheckoutSession() {
          return {
            status: "ok",
            session: {
              stripeSessionId: "cs_1",
              stripeStatus: "expired",
              paymentStatus: "unpaid",
              checkoutUrl: null,
              amountTotalCents: 1000,
              taxAmountCents: null,
              stripeCustomerId: null,
              expiresAt: new Date("2099-01-01T00:00:00Z"),
            },
          };
        },
      }),
    );
    expect(data?.tip?.status).toBe("expired");
  });

  // The page's reads now go out before the gate answers (code review
  // 2026-10-13b); Stripe is the one read that waits for it, so a
  // closed recap never reaches out to reconcile a tip nobody will be shown.
  it("never asks Stripe about a tip on a recap the gate closed", async () => {
    const { db, bookingId, shop } = await pendingTipContext();
    await db
      .update(bookings)
      .set({ status: "no_show" })
      .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shop.id)));
    let asked = 0;
    const state = await getRecapPageState(
      db,
      bookingId,
      fakeCheckout({
        async retrieveCheckoutSession() {
          asked += 1;
          return { status: "failed" as const };
        },
      }),
    );
    expect(state.kind).toBe("dead");
    expect(asked).toBe(0);
  });

  it("leaves a tip pending, checkout link intact, when Stripe can't be reached to reconcile it", async () => {
    const { db, bookingId, checkoutUrl } = await pendingTipContext();
    const data = await getRecapPageData(db, bookingId, fakeCheckout()); // default retrieveCheckoutSession fails
    expect(data?.tip?.status).toBe("pending");
    // The link the diver was handed when the tip started, still intact.
    expect(data?.tip?.checkoutUrl).toBe(checkoutUrl);
  });
});

describe("recap photos and crew shout-out", () => {
  it("attaches a diver photo and surfaces it on the recap, newest first", async () => {
    const { db, bookingId } = await recapContext();
    const first = await addRecapPhoto(db, {
      bookingId,
      imageUrl: "https://img/one.jpg",
      caption: "  Turtle!  ",
    });
    const second = await addRecapPhoto(db, { bookingId, imageUrl: "https://img/two.jpg" });
    expect(first.ok && second.ok).toBe(true);
    if (first.ok) {
      expect(first.photo.caption).toBe("Turtle!"); // trimmed
      await db
        .update(recapPhotos)
        .set({ createdAt: new Date(nowMs() + 1000) })
        .where(eq(recapPhotos.id, first.photo.id));
    }
    if (second.ok) {
      await db
        .update(recapPhotos)
        .set({ createdAt: new Date(nowMs() + 2000) })
        .where(eq(recapPhotos.id, second.photo.id));
    }
    const data = await getRecapPageData(db, bookingId);
    expect(data?.photos.map((p) => p.imageUrl)).toEqual([
      "https://img/two.jpg",
      "https://img/one.jpg",
    ]);
  });

  it("refuses a photo on a canceled booking and past the per-booking cap", async () => {
    const { db, bookingId } = await recapContext();
    for (let i = 0; i < MAX_RECAP_PHOTOS_PER_BOOKING; i++) {
      expect((await addRecapPhoto(db, { bookingId, imageUrl: `https://img/${i}.jpg` })).ok).toBe(
        true,
      );
    }
    expect(await addRecapPhoto(db, { bookingId, imageUrl: "https://img/over.jpg" })).toEqual({
      ok: false,
      reason: "limit",
    });

    const cancelled = await recapContext(ctx, {
      fullName: "Cal Cancelled",
      email: "recap-cal@example.com",
    });
    await cancelled.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(eq(bookings.id, cancelled.bookingId));
    expect(
      await addRecapPhoto(cancelled.db, {
        bookingId: cancelled.bookingId,
        imageUrl: "https://img/x.jpg",
      }),
    ).toEqual({ ok: false, reason: "cancelled" });
  });

  it("refuses a no-show upload the same as a canceled one, at the locked insert-time gate (Codex finding)", async () => {
    // A recap link can be bookmarked/reloaded from before a staff
    // correction — a form loaded while the booking still read "booked"
    // could otherwise still write photos into a no-show's gallery.
    const { db, bookingId } = await recapContext();
    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, bookingId));
    expect(await addRecapPhoto(db, { bookingId, imageUrl: "https://img/x.jpg" })).toEqual({
      ok: false,
      reason: "cancelled",
    });
  });

  it("pre-checks eligibility read-only, matching the add gate before any upload", async () => {
    const { db, bookingId } = await recapContext();
    expect(await canAddRecapPhoto(db, bookingId)).toEqual({ ok: true });
    expect(await canAddRecapPhoto(db, "00000000-0000-0000-0000-000000000000")).toEqual({
      ok: false,
      reason: "not_found",
    });

    for (let i = 0; i < MAX_RECAP_PHOTOS_PER_BOOKING; i++) {
      await addRecapPhoto(db, { bookingId, imageUrl: `https://img/${i}.jpg` });
    }
    // At the cap, the pre-check refuses before bytes would ever be stored.
    expect(await canAddRecapPhoto(db, bookingId)).toEqual({ ok: false, reason: "limit" });

    const cancelled = await recapContext(ctx, {
      fullName: "Cal Cancelled",
      email: "recap-cal@example.com",
    });
    await cancelled.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(eq(bookings.id, cancelled.bookingId));
    expect(await canAddRecapPhoto(cancelled.db, cancelled.bookingId)).toEqual({
      ok: false,
      reason: "cancelled",
    });

    const noShow = await recapContext(ctx, {
      fullName: "Nell Noshow",
      email: "recap-nell@example.com",
    });
    await noShow.db
      .update(bookings)
      .set({ status: "no_show" })
      .where(eq(bookings.id, noShow.bookingId));
    expect(await canAddRecapPhoto(noShow.db, noShow.bookingId)).toEqual({
      ok: false,
      reason: "cancelled",
    });
  });

  it("truncates an over-long caption to the server bound", async () => {
    const { db, bookingId } = await recapContext();
    const long = "x".repeat(MAX_RECAP_CAPTION_LENGTH + 50);
    const added = await addRecapPhoto(db, {
      bookingId,
      imageUrl: "https://img/cap.jpg",
      caption: long,
    });
    if (!added.ok) throw new Error("photo not added");
    expect(added.photo.caption).toHaveLength(MAX_RECAP_CAPTION_LENGTH);
  });

  it("shows staff every photo on a trip and lets them take one down, shop-scoped", async () => {
    const { db, shop, reef, bookingId } = await recapContext();
    const before = await listRecapPhotosForTrips(db, shop.id, [reef.id]);
    const keep = await addRecapPhoto(db, { bookingId, imageUrl: "https://img/keep.jpg" });
    const doomed = await addRecapPhoto(db, { bookingId, imageUrl: "https://img/bad.jpg" });
    if (!keep.ok || !doomed.ok) throw new Error("photos not added");

    const after = await listRecapPhotosForTrips(db, shop.id, [reef.id]);
    expect(after.length).toBe(before.length + 2);
    expect(after.find((p) => p.id === doomed.photo.id)?.diverName).toBe("Rae Recap");

    expect(
      await listRecapPhotosForTrips(db, "00000000-0000-0000-0000-000000000000", [reef.id]),
    ).toEqual([]);
    expect(
      await deleteRecapPhoto(db, "00000000-0000-0000-0000-000000000000", doomed.photo.id),
    ).toEqual({ deleted: false });
    expect(await deleteRecapPhoto(db, shop.id, doomed.photo.id)).toEqual({
      deleted: true,
      imageUrl: "https://img/bad.jpg",
      personId: expect.any(String),
    });
    const afterDelete = await listRecapPhotosForTrips(db, shop.id, [reef.id]);
    expect(afterDelete.length).toBe(before.length + 1);
    expect(afterDelete.some((p) => p.id === doomed.photo.id)).toBe(false);
  });

  it("shares crew photos into every diver recap and records only a live staff upload", async () => {
    const { db, shop, reef, bookingId, afterTrip } = await recapContext();
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("staff fixture missing");
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId)).limit(1);
    if (!booking) throw new Error("booking fixture missing");

    expect(
      await canAddCrewRecapPhoto(db, {
        shopId: shop.id,
        tripId: reef.id,
        uploadedByPersonId: staff.person.id,
        now: new Date(reef.endsAt.getTime() - 1),
      }),
    ).toEqual({ ok: false, reason: "not_ended" });
    expect(
      await canAddCrewRecapPhoto(db, {
        shopId: shop.id,
        tripId: reef.id,
        uploadedByPersonId: booking.personId,
        now: afterTrip,
      }),
    ).toEqual({ ok: false, reason: "not_staff" });

    const added = await addCrewRecapPhoto(db, {
      shopId: shop.id,
      tripId: reef.id,
      uploadedByPersonId: staff.person.id,
      imageUrl: "https://img/crew.jpg",
      now: afterTrip,
    });
    expect(added).toMatchObject({ ok: true, photo: { imageUrl: "https://img/crew.jpg" } });
    if (!added.ok) throw new Error("crew photo not added");

    expect(await listCrewRecapPhotosForTrips(db, shop.id, [reef.id])).toContainEqual({
      ...added.photo,
      tripId: reef.id,
    });
    expect((await getRecapPageData(db, bookingId))?.photos).toContainEqual({
      id: added.photo.id,
      imageUrl: "https://img/crew.jpg",
      caption: null,
    });

    expect(
      await deleteCrewRecapPhoto(db, "00000000-0000-0000-0000-000000000000", added.photo.id),
    ).toEqual({ deleted: false });
    expect(await deleteCrewRecapPhoto(db, shop.id, added.photo.id)).toEqual({
      deleted: true,
      imageUrl: "https://img/crew.jpg",
    });
  });

  it("carries the crew shout-out onto the recap and clears it on empty", async () => {
    const { db, shop, reef, bookingId } = await recapContext();
    await setTripRecapShoutout(db, shop.id, reef.id, "  Killer vis today!  ");
    expect((await getRecapPageData(db, bookingId))?.shoutout).toBe("Killer vis today!");
    await setTripRecapShoutout(db, shop.id, reef.id, "   ");
    expect((await getRecapPageData(db, bookingId))?.shoutout).toBeNull();
  });
});
