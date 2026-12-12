import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import { offlineManifestSnapshotRevisions, shops, tripsWithDeleted } from "@/db/schema";
import { meetingWindowsByTrip } from "@/db/trips/trip-meeting-windows";
import { nextOfflineManifestSnapshotRevision } from "@/features/boarding/offline-manifest-snapshots";
import type { Role } from "@/lib/accounts/authz";
import { verifyOfflineErasureEpoch } from "@/lib/boarding/offline-erasure-epoch";
import type { OfflineManifestSnapshotResponse } from "@/lib/boarding/offline-manifests";
import {
  ROLL_CALL_PROTOCOL_HEADER,
  ROLL_CALL_PROTOCOL_HEADERS,
} from "@/lib/boarding/roll-call-protocol";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn<() => Promise<DiveDaySession | null>>() }));

const { getDb } = await import("@/db/client");
const authModule = (await import("@/db/accounts/auth")) as unknown as {
  auth: ReturnType<typeof vi.fn<() => Promise<DiveDaySession | null>>>;
};
const auth = authModule.auth;
const { POST } = await import("./route");

const TITLE = "Two-Tank Reef — Molasses & French";

const session = (shopId: string, personId: string, roles: Role[]): DiveDaySession => ({
  user: {
    personId,
    shopId,
    shopSlug: "blue-mantis",
    name: "Staff",
    email: "staff@demo.invalid",
    roles,
  },
});

function request(tripId: string, body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request(`http://localhost/api/offline-manifests/${tripId}/snapshot`, {
      method: "POST",
      headers: { ...ROLL_CALL_PROTOCOL_HEADERS, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ tripId }) },
  );
}

async function departure() {
  const { db, shop } = ctx;
  vi.mocked(getDb).mockResolvedValue(db);
  const [trip] = await db
    .select({
      id: tripsWithDeleted.id,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
    })
    .from(tripsWithDeleted)
    .where(and(eq(tripsWithDeleted.shopId, shop.id), eq(tripsWithDeleted.title, TITLE)))
    .limit(1);
  if (!trip) throw new Error("demo departure missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  auth.mockResolvedValue(session(shop.id, owner, ["owner"]));
  const [row] = await db
    .select({ epoch: shops.offlineErasureEpoch })
    .from(shops)
    .where(eq(shops.id, shop.id));
  const epoch = row?.epoch ?? 0;
  const [counter] = await revisions(trip.id);
  // What the page read its rows at.
  const days = (await meetingWindowsByTrip(db, shop.id, [trip.id])).get(trip.id) ?? [];
  const readAt = {
    erasureEpoch: epoch,
    snapshotRevision: counter?.revision ?? 0,
    schedule: {
      startsAt: trip.startsAt.toISOString(),
      endsAt: trip.endsAt.toISOString(),
      meetingWindows: days.map((day) => ({
        startsAt: day.startsAt.toISOString(),
        endsAt: day.endsAt.toISOString(),
      })),
    },
  };
  return { db, shop, tripId: trip.id, epoch, readAt };
}

async function revisions(tripId: string) {
  return ctx.db
    .select({ revision: offlineManifestSnapshotRevisions.revision })
    .from(offlineManifestSnapshotRevisions)
    .where(eq(offlineManifestSnapshotRevisions.tripId, tripId));
}

beforeEach(() => {
  auth.mockReset();
});

describe("POST /api/offline-manifests/[tripId]/snapshot (issue #4391)", () => {
  it("issues a snapshot signed at the epoch and next revision after the page's read", async () => {
    const { shop, tripId, epoch, readAt } = await departure();

    const response = await request(tripId, readAt);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const body = (await response.json()) as OfflineManifestSnapshotResponse;
    expect(
      verifyOfflineErasureEpoch({
        token: body.erasureEpochToken,
        shopId: shop.id,
        tripId,
        snapshotId: body.snapshotId,
      }),
    ).toBe(epoch);
    expect(body.erasureEpochToken.split(".")[1]).toBe(String(readAt.snapshotRevision + 1));
    expect(await revisions(tripId)).toEqual([{ revision: readAt.snapshotRevision + 1 }]);
  });

  for (const [label, protocol] of [
    ["an old protocol", "1"],
    ["no protocol", null],
  ] as const) {
    it(`tells a cached page speaking ${label} to update, writing no revision`, async () => {
      const { tripId, readAt } = await departure();
      const before = await revisions(tripId);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (protocol !== null) headers[ROLL_CALL_PROTOCOL_HEADER] = protocol;

      const response = await POST(
        new Request(`http://localhost/api/offline-manifests/${tripId}/snapshot`, {
          method: "POST",
          headers,
          body: JSON.stringify(readAt),
        }),
        { params: Promise.resolve({ tripId }) },
      );

      expect(response.status).toBe(426);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await response.json()).toEqual({ error: "offline_update_required" });
      expect(await revisions(tripId)).toEqual(before);
    });
  }

  it("refuses rows read before an erasure, writing no revision", async () => {
    const { db, shop, tripId, epoch, readAt } = await departure();
    const before = await revisions(tripId);
    // An erasure committed after the page read its rows.
    await db
      .update(shops)
      .set({ offlineErasureEpoch: epoch + 1 })
      .where(eq(shops.id, shop.id));

    const response = await request(tripId, readAt);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "erasure_epoch_moved" });
    expect(await revisions(tripId)).toEqual(before);
  });

  it("refuses rows read before another copy was issued, writing no revision", async () => {
    const { db, shop, tripId, readAt } = await departure();
    // The layout's board saved a newer read after the page read its rows.
    const newer = await nextOfflineManifestSnapshotRevision(db, shop.id, tripId);

    const response = await request(tripId, readAt);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "snapshot_superseded" });
    expect(await revisions(tripId)).toEqual([{ revision: newer }]);
  });

  for (const changed of ["start", "end", "windows"] as const) {
    it(`refuses a page whose ${changed} no longer matches without issuing a revision`, async () => {
      const { tripId, readAt } = await departure();
      const before = await revisions(tripId);
      const schedule = structuredClone(readAt.schedule);
      if (changed === "start") schedule.startsAt = "2035-01-01T00:00:00.000Z";
      if (changed === "end") schedule.endsAt = "2035-01-01T01:00:00.000Z";
      if (changed === "windows") schedule.meetingWindows = [];
      const response = await request(tripId, { ...readAt, schedule });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "snapshot_superseded" });
      expect(await revisions(tripId)).toEqual(before);
    });
  }

  it("refuses a request from another site before reading anything", async () => {
    const { tripId, readAt } = await departure();
    const response = await request(tripId, readAt, {
      Origin: "https://elsewhere.example",
      "Sec-Fetch-Site": "cross-site",
    });
    expect(response.status).toBe(403);
    expect(auth).not.toHaveBeenCalled();
  });

  it("serves the app's own page when the handler's URL names another host", async () => {
    // Behind a proxy, or `next start` reached at 127.0.0.1, the handler's
    // `request.url` says `localhost` while the page's Origin and the Host it
    // was sent to say 127.0.0.1. Judged by `request.url`, every save from the
    // manifest page was refused 403 and the device kept no copy (CI run
    // 43120376056).
    const { tripId, readAt } = await departure();
    const response = await request(tripId, readAt, {
      Origin: "http://127.0.0.1:3100",
      Host: "127.0.0.1:3100",
      "Sec-Fetch-Site": "same-origin",
    });
    expect(response.status).toBe(200);
  });

  it("refuses a signed-out caller", async () => {
    const { tripId, readAt } = await departure();
    auth.mockResolvedValue(null);
    expect((await request(tripId, readAt)).status).toBe(401);
  });

  it("answers not found for a trip that is not this shop's, writing nothing", async () => {
    const { readAt } = await departure();
    const foreign = "00000000-0000-4000-8000-000000000000";
    expect((await request(foreign, readAt)).status).toBe(404);
    expect(await revisions(foreign)).toEqual([]);
  });

  it("refuses a body without a usable epoch and revision", async () => {
    const { tripId, epoch } = await departure();
    expect((await request(tripId, { erasureEpoch: -1, snapshotRevision: 0 })).status).toBe(400);
    expect((await request(tripId, { erasureEpoch: "3", snapshotRevision: 0 })).status).toBe(400);
    expect((await request(tripId, { erasureEpoch: epoch })).status).toBe(400);
    expect((await request(tripId, { erasureEpoch: epoch, snapshotRevision: -1 })).status).toBe(400);
    expect((await request(tripId, { erasureEpoch: epoch, snapshotRevision: 1.5 })).status).toBe(
      400,
    );
    expect((await request(tripId, {})).status).toBe(400);
  });
});
