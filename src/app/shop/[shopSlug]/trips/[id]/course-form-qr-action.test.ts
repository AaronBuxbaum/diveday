import { and, eq, gt, isNotNull, ne } from "drizzle-orm";
import QRCode from "qrcode";
import { describe, expect, it, vi } from "vitest";
import { bookings, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { createCourseForm, setCourseFormRequirements } from "@/db/training/course-forms";
import { listStaff } from "@/db/trips/trips";
import { issueCounterCourseForms } from "@/features/training/course-counter-qr";
import { courseFormsLinkPath } from "@/lib/bookings/booking-capabilities";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { staffSession } from "@/test/staff-session";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/db/client", async (load) => ({
  ...(await load<typeof import("@/db/client")>()),
  getDb: vi.fn(),
}));
vi.mock("@/features/accounts/session", async () =>
  (await import("@/test/staff-session")).sessionMockOverStaffSession(),
);
const { getDb } = await import("@/db/client");
const { requireStaffSession } = await import("@/features/accounts/session");
const { issueCourseFormQrAction } = await import("./course-form-qr-action");
const ctx = fileScopedShopContext();

describe("course form QR action", () => {
  it("returns an image encoding only the selected forms-only URL", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.test");
    vi.stubEnv("SECRET_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    const { db, shop } = ctx;
    const [seat] = await db
      .select({
        id: bookings.id,
        personId: bookings.personId,
        tripId: tripsWithDeleted.id,
        courseId: tripsWithDeleted.courseId,
      })
      .from(bookings)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .where(
        and(
          eq(bookings.shopId, shop.id),
          isNotNull(tripsWithDeleted.courseId),
          ne(bookings.status, "cancelled"),
          ne(tripsWithDeleted.status, "cancelled"),
          gt(tripsWithDeleted.startsAt, nowDate()),
        ),
      )
      .limit(1);
    if (!seat?.courseId) throw new Error("course seat missing");
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("staff missing");
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: "1990-04-02" })
      .where(eq(peopleWithRemoved.id, seat.personId));
    await db.update(bookings).set({ identityUnconfirmedAt: null }).where(eq(bookings.id, seat.id));
    const form = await createCourseForm(db, {
      shopId: shop.id,
      title: "Course release",
      body: "I agree to follow the instructor's plan.",
      actorPersonId: staff.person.id,
    });
    await setCourseFormRequirements(db, {
      shopId: shop.id,
      courseId: seat.courseId,
      formIds: [form.id],
      mayNarrow: true,
    });
    vi.mocked(getDb).mockResolvedValue(db);
    vi.mocked(requireStaffSession).mockResolvedValue(
      staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: staff.person.id }),
    );
    const issued = await issueCounterCourseForms(db, {
      shopId: shop.id,
      tripId: seat.tripId,
      bookingId: seat.id,
    });
    if (!issued) throw new Error("fixture did not issue");
    const result = await issueCourseFormQrAction({ tripId: seat.tripId, bookingId: seat.id });
    if (!result.ok) throw new Error("QR action refused");
    const expected = new URL(courseFormsLinkPath(issued.token), "https://diveday.test/").toString();
    expect(result.qr).toBe(await QRCode.toDataURL(expected, { margin: 4, width: 256 }));
    expect(JSON.stringify(result)).not.toContain(issued.token);
    expect(
      await issueCourseFormQrAction({
        tripId: "00000000-0000-4000-8000-000000000000",
        bookingId: seat.id,
      }),
    ).toEqual({ ok: false });
    vi.unstubAllEnvs();
  });
});
