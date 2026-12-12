import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCertification, reviewCertification } from "@/db/boarding/readiness";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { bookings, cards, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { getReadyPageData } from "@/features/boarding/ready";
import { firstActiveIntroCourse } from "@/features/training/courses/store";
import { buildDiverChecklist } from "@/lib/boarding/readiness-summary";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { cardReviewerId } from "@/test/card-reviewer";
import { fileScopedShopContext } from "@/test/db";

/**
 * **"I'm not certified yet" on `/ready`**, against a
 * real database: the diver's word lands as the stamp the public join writes,
 * never as a card, it is refused over a card the shop holds, and a seat that is
 * not a diver's cannot say it.
 */

const fileCtx = fileScopedShopContext();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/i18n/request", () => ({
  requestLocale: vi.fn(async () => "en-US"),
  requestFirstHandLocale: vi.fn(async () => null),
}));
vi.mock("@/lib/platform/request-ip", () => ({ clientIp: vi.fn(async () => "203.0.113.9") }));
vi.mock("@/lib/platform/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform/rate-limit")>();
  return { ...actual, checkRateLimit: vi.fn(async () => ({ allowed: true, retryAfterMs: 0 })) };
});

const { getDb } = await import("@/db/client");
const { declareNoCertificationFromReady, showCertificationAtCheckInFromReady } = await import(
  "./cert-actions"
);

afterEach(() => vi.clearAllMocks());

/** A booked diver ahead of departure, holding no card at all, with a readiness link. */
async function seat() {
  const { db, shop } = fileCtx;
  vi.mocked(getDb).mockResolvedValue(db);
  const [row] = await db
    .select({ bookingId: bookings.id, personId: bookings.personId })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shop.id),
        eq(bookings.status, "booked"),
        ne(tripsWithDeleted.status, "cancelled"),
        gt(tripsWithDeleted.startsAt, new Date(nowDate().getTime() + DAY_MS)),
      ),
    )
    .orderBy(tripsWithDeleted.startsAt)
    .limit(1);
  if (!row) throw new Error("seed has no booked seat");
  await db
    .update(bookings)
    .set({ participantType: "diver", identityUnconfirmedAt: null })
    .where(eq(bookings.id, row.bookingId));
  const at = nowDate();
  for (const kind of ["level", "nitrox", "specialty"] as const) {
    await db
      .update(cards)
      .set({
        deletionKind: "system" as const,
        deletedAt: at,
      })
      .where(
        and(eq(cards.kind, kind), eq(cards.shopId, shop.id), eq(cards.personId, row.personId)),
      );
  }
  await db
    .update(peopleWithRemoved)
    .set({ noCertificationDeclaredAt: null, noCertificationClearedAt: null })
    .where(eq(peopleWithRemoved.id, row.personId));
  const issued = await issueBookingCapability(db, {
    shopId: shop.id,
    bookingId: row.bookingId,
    purpose: "readiness",
  });
  if (!issued) throw new Error("no readiness link");
  return { db, shop, ...row, token: issued.token };
}

async function declare(token: string): Promise<string> {
  try {
    await declareNoCertificationFromReady(token);
  } catch (error) {
    return (error as Error).message.replace("REDIRECT:", "");
  }
  throw new Error("expected a redirect");
}

async function stamp(personId: string) {
  const [row] = await fileCtx.db
    .select({ declaredAt: peopleWithRemoved.noCertificationDeclaredAt })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.id, personId));
  return row?.declaredAt ?? null;
}

describe("declareNoCertificationFromReady", () => {
  it("records the diver's word on the person and opens the try-it course", async () => {
    const { db, shop, bookingId, personId, token } = await seat();
    expect(await declare(token)).toBe(`/ready/${token}?saved=not-yet`);
    expect(await stamp(personId)).not.toBeNull();
    // A stamp, never a card: no certification row was written for them.
    const live = await db
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.kind, "level"),
          eq(cards.personId, personId),
          eq(cards.shopId, shop.id),
          isNull(cards.deletedAt),
        ),
      );
    expect(live).toEqual([]);
    // The seat's own gate decides whether the door shows; when it does, it is
    // the shop's first try-it course.
    const data = await getReadyPageData(db, bookingId);
    const intro = await firstActiveIntroCourse(db, shop.id);
    expect(data?.certificationNotYet?.introCourse?.title ?? null).toBe(intro?.title ?? null);
    expect(data?.certificationNotYet).not.toBeNull();
  });

  it("changes nothing over a card the shop holds", async () => {
    const { db, shop, personId, token } = await seat();
    await createCertification(db, {
      shopId: shop.id,
      personId,
      agency: "padi",
      level: "open_water",
      identifier: "PADI-ITEM23",
    });
    expect(await declare(token)).toBe(`/ready/${token}?saved=not-yet-card`);
    expect(await stamp(personId)).toBeNull();
  });

  it("refuses a seat that is not a diver's", async () => {
    const { db, bookingId, personId, token } = await seat();
    await db
      .update(bookings)
      .set({ participantType: "snorkeler" })
      .where(eq(bookings.id, bookingId));
    expect(await declare(token)).toBe(`/ready/${token}`);
    expect(await stamp(personId)).toBeNull();
  });

  it("refuses while the seat is held for staff to confirm who it is", async () => {
    const { db, bookingId, personId, token } = await seat();
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, bookingId));
    expect(await declare(token)).toBe(`/ready/${token}`);
    expect(await stamp(personId)).toBeNull();
  });
});

describe("showCertificationAtCheckInFromReady", () => {
  async function answer(token: string, fields = { agency: "padi", level: "open_water" }) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    try {
      await showCertificationAtCheckInFromReady(token, form);
    } catch (error) {
      return (error as Error).message.replace("REDIRECT:", "");
    }
    throw new Error("expected a redirect");
  }

  it("accepts an unknown number, waits for the shop and never clears boarding", async () => {
    const { db, shop, bookingId, personId, token } = await seat();
    expect(await answer(token)).toBe(`/ready/${token}?saved=cert`);
    const live = await db
      .select()
      .from(cards)
      .where(and(eq(cards.shopId, shop.id), eq(cards.personId, personId), isNull(cards.deletedAt)));
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({
      agency: "padi",
      level: "open_water",
      identifier: null,
      status: "pending",
    });
    expect(live[0].selfDeclaredAt).not.toBeNull();
    const data = await getReadyPageData(db, bookingId);
    expect(
      data &&
        buildDiverChecklist(data.detail.requirement, data.detail.readiness, {
          participantType: "diver",
        }).find((item) => item.category === "certification"),
    ).toMatchObject({ state: "waiting", code: "certification_self_declared" });
    expect(data?.detail.readiness.status).not.toBe("ready");
    expect(
      await reviewCertification(db, {
        reviewedByPersonId: await cardReviewerId(db, shop.id),
        shopId: shop.id,
        certificationId: live[0].id,
        status: "verified",
      }),
    ).toEqual({ ok: false, reason: "card_sighting_required" });
    // Repeated taps update the same unsighted claim, never mint duplicate cards.
    expect(await answer(token)).toBe(`/ready/${token}?saved=cert`);
    expect(
      await db
        .select()
        .from(cards)
        .where(and(eq(cards.personId, personId), isNull(cards.deletedAt))),
    ).toHaveLength(1);
  });

  it("refuses invalid agency/level and a seat held for identity confirmation", async () => {
    const { db, bookingId, personId, token } = await seat();
    expect(await answer(token, { agency: "unknown", level: "open_water" })).toBe(
      `/ready/${token}?error=cert`,
    );
    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, bookingId));
    expect(await answer(token)).toBe(`/ready/${token}`);
    expect(
      await db
        .select()
        .from(cards)
        .where(and(eq(cards.personId, personId), isNull(cards.deletedAt))),
    ).toEqual([]);
  });

  it("cannot replace a card the shop already holds", async () => {
    const { db, shop, personId, token } = await seat();
    const existing = await createCertification(db, {
      shopId: shop.id,
      personId,
      agency: "ssi",
      level: "open_water",
      identifier: "KNOWN-4335",
    });
    expect(await answer(token, { agency: "padi", level: "instructor" })).toBe(
      `/ready/${token}?saved=cert-known`,
    );
    const live = await db
      .select()
      .from(cards)
      .where(and(eq(cards.personId, personId), isNull(cards.deletedAt)));
    expect(live).toHaveLength(1);
    expect(live[0].id).toBe(existing?.id);
    expect(live[0].identifier).toBe("KNOWN-4335");
  });
});
