// @vitest-environment node

import { describe, expect, it } from "vitest";
import "@/test/fake-next-server";
import { issueDiverSignIn, startDiverSession } from "@/db/accounts/diver-sign-in";
import { bookings, peopleWithRemoved } from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { DIVER_SESSION_COOKIE } from "@/features/accounts/diver-sign-in";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { requestWith } from "@/test/harness";
import { GET } from "./route";

const ctx = fileScopedShopContext();

async function seatedDiver(fullName: string, email: string) {
  const { db, shop } = ctx;
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Two-Tank Reef",
    startsAt: new Date(nowDate().getTime() + 48 * HOUR_MS),
    endsAt: new Date(nowDate().getTime() + 52 * HOUR_MS),
    capacity: 6,
    plannedDives: 2,
  });
  const [person] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName, email })
    .returning();
  if (!trip || !person) throw new Error("fixture insert failed");
  const [booking] = await db
    .insert(bookings)
    .values({ shopId: shop.id, tripId: trip.id, personId: person.id, bookedAs: "diver" })
    .returning();
  if (!booking) throw new Error("fixture insert failed");
  return { email, bookingId: booking.id };
}

async function signIn(email: string) {
  const issued = await issueDiverSignIn(ctx.db, { shopId: ctx.shop.id, email });
  const session = await startDiverSession(ctx.db, { token: issued?.token ?? "" });
  if (!session) throw new Error("expected a session");
  requestWith({ cookies: { [DIVER_SESSION_COOKIE]: session.token } });
}

async function open(bookingId: string, shopSlug: string = ctx.shop.slug) {
  const response = await GET(new Request(`https://dive.day/s/${shopSlug}/me/trips/${bookingId}`), {
    params: Promise.resolve({ shopSlug, bookingId }),
  });
  const location = response.headers.get("location");
  return { status: response.status, path: location && new URL(location).pathname };
}

describe("GET /s/[shopSlug]/me/trips/[bookingId]", () => {
  it("opens the signed-in diver's own trip-prep page", async () => {
    const nora = await seatedDiver("Nora Quinn", "nora-own-trip@example.com");
    await signIn(nora.email);
    expect(await open(nora.bookingId)).toEqual({
      status: 303,
      path: expect.stringMatching(/^\/ready\/.+/),
    });
  });

  it("sends anyone without a diver session to this shop's sign-in", async () => {
    const nora = await seatedDiver("Nora Quinn", "nora-signed-out@example.com");
    const signInPage = { status: 303, path: `/s/${ctx.shop.slug}/sign-in` };
    expect(await open(nora.bookingId)).toEqual(signInPage);
    requestWith({ cookies: { [DIVER_SESSION_COOKIE]: "not-a-session" } });
    expect(await open(nora.bookingId)).toEqual(signInPage);
  });

  it("goes back to My profile for another diver's seat or an id that is none", async () => {
    const nora = await seatedDiver("Nora Quinn", "nora-other@example.com");
    const omar = await seatedDiver("Omar Diaz", "omar-other@example.com");
    await signIn(omar.email);
    const profile = { status: 303, path: `/s/${ctx.shop.slug}/me` };
    expect(await open(nora.bookingId)).toEqual(profile);
    expect(await open("not-a-uuid")).toEqual(profile);
  });

  it("is a 404 under a slug that is no shop", async () => {
    expect((await open("not-a-uuid", "no-such-shop")).status).toBe(404);
  });
});
