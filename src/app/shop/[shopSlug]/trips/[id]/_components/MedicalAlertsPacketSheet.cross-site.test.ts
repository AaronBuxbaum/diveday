import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { activityEvents, tripsWithDeleted } from "@/db/schema";
import { DEMO_MEDICAL_ALERT_TRIP } from "@/db/seed/medical-alert";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

/**
 * **A cross-site navigation never prints the words or writes the trail**.
 * The session cookie is SameSite=Lax, so it
 * rides a top-level `window.open` from any site; this print state
 * (`?print=medical-alerts`) refuses that with
 * the same 404 as every other refusal, before it reads the session, the words
 * or writes a `medical_alert_printed` line.
 */
const ctx = fileScopedShopContext();
vi.mock("@/features/trips/trip-paper-identity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/trips/trip-paper-identity")>();
  return { ...actual, readTripPaperIdentity: vi.fn(actual.readTripPaperIdentity) };
});
vi.mock("@/features/trips/trip-overview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/trips/trip-overview")>();
  return { ...actual, getTripOverview: vi.fn(actual.getTripOverview) };
});

import { auth } from "@/db/accounts/auth";
import { getTripOverview } from "@/features/trips/trip-overview";
import { readTripPaperIdentity } from "@/features/trips/trip-paper-identity";
import { requestWith, signInAsPerson } from "@/test/harness";
import { MedicalAlertsPacketSheet } from "./MedicalAlertsPacketSheet";

async function ownerOnTheAlertDeparture() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const departure = trips.find((trip) => trip.title === DEMO_MEDICAL_ALERT_TRIP);
  if (!departure) throw new Error("seeded alert departure missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(owner);
  const printedLines = () =>
    db
      .select({ id: activityEvents.id })
      .from(activityEvents)
      .where(
        and(eq(activityEvents.shopId, shop.id), eq(activityEvents.code, "medical_alert_printed")),
      );
  const open = () => MedicalAlertsPacketSheet({ shopSlug: shop.slug, tripId: departure.id });
  return { printedLines, open, host: "app.diveday.test" };
}

describe("the print with medical alerts, opened from another site", () => {
  it("is a 404 for a cross-site navigation, and records nothing", async () => {
    const { printedLines, open, host } = await ownerOnTheAlertDeparture();
    const before = (await printedLines()).length;
    const navigations: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", host },
      { "sec-fetch-site": "same-site", host, referer: "https://blog.diveday.test/" },
      { host, referer: "https://evil.example/" },
    ];
    for (const headers of navigations) {
      requestWith({ headers: new Headers(headers) });
      vi.mocked(auth).mockClear();
      await expect(open()).rejects.toThrow("NOT_FOUND");
      // Refused before the session was even read.
      expect(auth).not.toHaveBeenCalled();
    }
    expect(await printedLines()).toHaveLength(before);
  });

  it("prints for the app's own navigation and records it", async () => {
    const { printedLines, open, host } = await ownerOnTheAlertDeparture();
    const before = (await printedLines()).length;
    requestWith({ headers: new Headers({ "sec-fetch-site": "same-origin", host }) });
    await expect(open()).resolves.toBeTruthy();
    expect((await printedLines()).length).toBeGreaterThan(before);
  });
});

/**
 * **The trail matches what printed**. The words are read first,
 * but a line is written only for a packet that will come out: a departure that
 * vanished mid-print is the 404, and one that changed under the readers
 * answers its "changed" sheet, which carries no words. Neither leaves a
 * "printed medical alerts" line for a copy that never existed.
 */
describe("the print with medical alerts, when the packet cannot print", () => {
  it("is a 404 and records nothing when the departure vanishes after the words are read", async () => {
    const { printedLines, open, host } = await ownerOnTheAlertDeparture();
    const before = (await printedLines()).length;
    requestWith({ headers: new Headers({ "sec-fetch-site": "same-origin", host }) });
    const { readTripPaperIdentity: readLive } = await vi.importActual<
      typeof import("@/features/trips/trip-paper-identity")
    >("@/features/trips/trip-paper-identity");
    vi.mocked(readTripPaperIdentity).mockImplementationOnce(async (db, shopId, tripId) => {
      await ctx.db
        .update(tripsWithDeleted)
        .set({ deletedAt: nowDate() })
        .where(eq(tripsWithDeleted.id, tripId));
      return readLive(db, shopId, tripId);
    });
    await expect(open()).rejects.toThrow("NOT_FOUND");
    expect(await printedLines()).toHaveLength(before);
  });

  it("answers the changed sheet and records nothing when a reader finds the departure gone", async () => {
    const { printedLines, open, host } = await ownerOnTheAlertDeparture();
    const before = (await printedLines()).length;
    requestWith({ headers: new Headers({ "sec-fetch-site": "same-origin", host }) });
    vi.mocked(getTripOverview).mockResolvedValueOnce(null);
    await expect(open()).resolves.toBeTruthy();
    expect(await printedLines()).toHaveLength(before);
  });
});
