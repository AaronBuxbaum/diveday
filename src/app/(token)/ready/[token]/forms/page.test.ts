import { and, eq, gt, isNotNull, isNull, ne } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  issueBookingCapability,
  revokeBookingCapabilities,
  verifyBookingCapability,
} from "@/db/bookings/booking-capabilities";
import {
  bookings,
  courseFormRecords,
  peopleWithRemoved,
  shops,
  tripAssignments,
  tripsWithDeleted,
} from "@/db/schema";
import {
  createCourseForm,
  getCourseFormsForBooking,
  listCourseForms,
  recordCourseFormVersion,
  setCourseFormRequirements,
} from "@/db/training/course-forms";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const fileCtx = fileScopedShopContext();

/**
 * **The course-form signing page and its one action, against a real database**
 * (ADR 20261008-course-forms).
 *
 * The page is reached with a readiness link, which is the whole of its
 * authority: the token proves one enrollment and nothing wider. So every case
 * here is the link deciding what renders or what is signed — a dead token, a
 * form owed, a minor's form, a version that changed under the page, a name
 * that is not the student's — never a session.
 */

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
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
const { checkRateLimit } = await import("@/lib/platform/rate-limit");
const { default: CourseFormsPage } = await import("./page");
const { saveDayOfDetailsFromReady } = await import("../day-of-actions");
const { signCourseFormFromReady } = await import("../paperwork-actions");

afterEach(() => vi.clearAllMocks());

const BODY =
  "I will follow the instructor's plan for every in-water session and tell them before any session if my health changes.";

/** A live course seat with a readiness link, and one or two forms required. */
async function enrolled(options: { forms?: number; dateOfBirth?: string } = {}) {
  const { db, shop } = fileCtx;
  vi.mocked(getDb).mockResolvedValue(db);
  const [seat] = await db
    .select({
      bookingId: bookings.id,
      personId: peopleWithRemoved.id,
      fullName: peopleWithRemoved.fullName,
      courseId: tripsWithDeleted.courseId,
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
    .where(
      and(
        eq(bookings.shopId, shop.id),
        isNotNull(tripsWithDeleted.courseId),
        ne(bookings.status, "cancelled"),
        ne(tripsWithDeleted.status, "cancelled"),
        gt(tripsWithDeleted.startsAt, nowDate()),
      ),
    )
    .orderBy(tripsWithDeleted.startsAt, peopleWithRemoved.fullName, bookings.id)
    .limit(1);
  if (!seat?.courseId) throw new Error("seed has no upcoming course seat");
  await db
    .update(peopleWithRemoved)
    .set({ dateOfBirth: options.dateOfBirth ?? "1990-04-02" })
    .where(eq(peopleWithRemoved.id, seat.personId));
  await db
    .update(bookings)
    .set({ identityUnconfirmedAt: null })
    .where(eq(bookings.id, seat.bookingId));
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("demo staff missing");
  const formIds: string[] = [];
  for (let index = 0; index < (options.forms ?? 1); index++) {
    const form = await createCourseForm(db, {
      shopId: shop.id,
      title: `Course form ${index + 1}`,
      body: BODY,
      actorPersonId: staff.person.id,
    });
    formIds.push(form.id);
  }
  await setCourseFormRequirements(db, {
    mayNarrow: true,
    shopId: shop.id,
    courseId: seat.courseId,
    formIds,
  });
  const issued = await issueBookingCapability(db, {
    shopId: shop.id,
    bookingId: seat.bookingId,
    purpose: "readiness",
  });
  if (!issued) throw new Error("no readiness link");
  return { db, shop, seat, staff: staff.person, formIds, token: issued.token };
}

async function rendered(token: string, searchParams: Record<string, string> = {}) {
  try {
    return renderToStaticMarkup(
      await CourseFormsPage({
        params: Promise.resolve({ token }),
        searchParams: Promise.resolve(searchParams),
      }),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("REDIRECT:")) return message;
    throw error;
  }
}

async function signed(token: string, fields: Record<string, string>) {
  const formData = new FormData();
  const html = await rendered(token);
  const displayedDigest =
    /name="displayedDigest" value="([0-9a-f]{64})"/.exec(html)?.[1] ?? "0".repeat(64);
  formData.set("displayedDigest", displayedDigest);
  for (const [key, value] of Object.entries(fields)) formData.set(key, value);
  try {
    await signCourseFormFromReady(token, formData);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("REDIRECT:")) return message.slice("REDIRECT:".length);
    throw error;
  }
  throw new Error("action returned without redirecting");
}

async function owed(ctx: Awaited<ReturnType<typeof enrolled>>) {
  const forms = await getCourseFormsForBooking(ctx.db, ctx.shop.id, ctx.seat.bookingId);
  return forms?.outstanding ?? [];
}

describe("the course-form page", () => {
  it("shows the first owed form's words, the progress, and the student's name to type", async () => {
    const ctx = await enrolled({ forms: 2 });
    const html = await rendered(ctx.token);

    expect(html).toContain("Course form 1");
    expect(html).toContain("Form 1 of 2");
    expect(html).toContain(BODY.replaceAll("'", "&#x27;"));
    expect(html).toContain(`As booked: ${ctx.seat.fullName}`);
    // An adult signs alone: no guardian card.
    expect(html).not.toContain('name="guardianName"');
  });

  it("asks a minor's guardian to co-sign on the same page", async () => {
    const ctx = await enrolled({ dateOfBirth: "2012-05-01" });
    const html = await rendered(ctx.token);

    expect(html).toContain('name="guardianName"');
    expect(html).toContain('name="guardianRelationship"');
    expect(html).toContain('name="guardianAcknowledged"');
  });

  it("sends a link it cannot verify back to the prep page, which explains it", async () => {
    await enrolled();
    expect(await rendered("not-a-real-token")).toBe("REDIRECT:/ready/not-a-real-token");
  });

  it("draws no form on a seat held for staff to confirm who it is", async () => {
    const ctx = await enrolled();
    await ctx.db
      .update(bookings)
      .set({ identityUnconfirmedAt: nowDate() })
      .where(eq(bookings.id, ctx.seat.bookingId));
    expect(await rendered(ctx.token)).toBe(`REDIRECT:/ready/${ctx.token}`);
  });

  it("says there is nothing left once every form is signed", async () => {
    const ctx = await enrolled();
    const [form] = await owed(ctx);
    await signed(ctx.token, {
      formVersionId: form?.versionId ?? "",
      signerName: ctx.seat.fullName,
      acknowledged: "on",
    });
    expect(await rendered(ctx.token)).toContain("Nothing left to sign for this course");
  });

  it("sends a course that asks for no forms back to the thread", async () => {
    const ctx = await enrolled({ forms: 0 });
    expect(await rendered(ctx.token)).toBe(`REDIRECT:/ready/${ctx.token}`);
  });

  it("sends a booking with no course back to the thread", async () => {
    const { db, shop } = fileCtx;
    vi.mocked(getDb).mockResolvedValue(db);
    const [seat] = await db
      .select({ bookingId: bookings.id })
      .from(bookings)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .where(
        and(
          eq(bookings.shopId, shop.id),
          isNull(tripsWithDeleted.courseId),
          ne(bookings.status, "cancelled"),
          ne(tripsWithDeleted.status, "cancelled"),
          gt(tripsWithDeleted.startsAt, nowDate()),
        ),
      )
      .orderBy(tripsWithDeleted.startsAt, tripsWithDeleted.title, bookings.id)
      .limit(1);
    if (!seat) throw new Error("seed has no upcoming boat seat");
    const issued = await issueBookingCapability(db, {
      shopId: shop.id,
      bookingId: seat.bookingId,
      purpose: "readiness",
    });
    if (!issued) throw new Error("no readiness link");
    expect(await rendered(issued.token)).toBe(`REDIRECT:/ready/${issued.token}`);
  });

  it("never redirects past a form still owed, even with another signed", async () => {
    const ctx = await enrolled({ forms: 2 });
    const [first] = await owed(ctx);
    await signed(ctx.token, {
      formVersionId: first?.versionId ?? "",
      signerName: ctx.seat.fullName,
      acknowledged: "on",
    });
    const html = await rendered(ctx.token);
    expect(html).not.toMatch(/^REDIRECT:/);
    expect(html).toContain("Course form 2");
  });
});

describe("signing a course form from the link", () => {
  it("refuses a forged proof of the displayed words", async () => {
    const ctx = await enrolled();
    const [form] = await owed(ctx);
    expect(
      await signed(ctx.token, {
        formVersionId: form?.versionId ?? "",
        displayedDigest: "0".repeat(64),
        signerName: ctx.seat.fullName,
        acknowledged: "on",
      }),
    ).toBe(`/ready/${ctx.token}/forms?error=version`);
    expect(await owed(ctx)).toHaveLength(1);
  });

  it("refuses the displayed form after its instructor roster changes", async () => {
    const ctx = await enrolled();
    await recordCourseFormVersion(ctx.db, {
      shopId: ctx.shop.id,
      formId: ctx.formIds[0] ?? "",
      title: "Course form 1",
      body: "I will follow {instructorNames}.",
      actorPersonId: ctx.staff.id,
    });
    const [form] = await owed(ctx);
    const html = await rendered(ctx.token);
    const digest = /name="displayedDigest" value="([0-9a-f]{64})"/.exec(html)?.[1];
    if (!digest) throw new Error("display proof missing");
    const [seat] = await ctx.db
      .select({ tripId: bookings.tripId })
      .from(bookings)
      .where(eq(bookings.id, ctx.seat.bookingId));
    if (!seat) throw new Error("seat missing");
    const [instructor] = await ctx.db
      .insert(peopleWithRemoved)
      .values({ shopId: ctx.shop.id, fullName: "New Instructor" })
      .returning();
    if (!instructor) throw new Error("instructor missing");
    await ctx.db.insert(tripAssignments).values({
      shopId: ctx.shop.id,
      tripId: seat.tripId,
      personId: instructor.id,
      tripRole: "instructor",
    });
    expect(
      await signed(ctx.token, {
        formVersionId: form?.versionId ?? "",
        displayedDigest: digest,
        signerName: ctx.seat.fullName,
        acknowledged: "on",
      }),
    ).toBe(`/ready/${ctx.token}/forms?error=version`);
    expect(await owed(ctx)).toHaveLength(1);
    expect(
      await signed(ctx.token, {
        formVersionId: form?.versionId ?? "",
        signerName: ctx.seat.fullName,
        acknowledged: "on",
      }),
    ).toBe(`/ready/${ctx.token}?saved=course-forms`);
  });

  it("signs the form as the student, snapshotting the words, and returns to prep", async () => {
    const ctx = await enrolled();
    const [form] = await owed(ctx);

    const to = await signed(ctx.token, {
      formVersionId: form?.versionId ?? "",
      signerName: ctx.seat.fullName,
      acknowledged: "on",
    });

    expect(to).toBe(`/ready/${ctx.token}?saved=course-forms`);
    expect(await owed(ctx)).toEqual([]);
    const [record] = await ctx.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.bookingId, ctx.seat.bookingId));
    expect(record).toMatchObject({
      shopId: ctx.shop.id,
      personId: ctx.seat.personId,
      formTitle: "Course form 1",
      formVersion: 1,
      formBody: BODY,
      signedName: ctx.seat.fullName,
      recordedByPersonId: null,
    });
  });

  it("stays on the forms page while another is owed", async () => {
    const ctx = await enrolled({ forms: 2 });
    const [first] = await owed(ctx);

    const to = await signed(ctx.token, {
      formVersionId: first?.versionId ?? "",
      signerName: ctx.seat.fullName,
      acknowledged: "on",
    });

    expect(to).toBe(`/ready/${ctx.token}/forms?signed=1`);
    expect((await owed(ctx)).map((form) => form.title)).toEqual(["Course form 2"]);
  });

  it("refuses a name that is not the student's, and signs nothing", async () => {
    const ctx = await enrolled();
    const [form] = await owed(ctx);

    const to = await signed(ctx.token, {
      formVersionId: form?.versionId ?? "",
      signerName: "Somebody Else",
      acknowledged: "on",
    });

    expect(to).toBe(`/ready/${ctx.token}/forms?error=name`);
    expect(await owed(ctx)).toHaveLength(1);
  });

  it("refuses a signature without the agreement box", async () => {
    const ctx = await enrolled();
    const [form] = await owed(ctx);

    const to = await signed(ctx.token, {
      formVersionId: form?.versionId ?? "",
      signerName: ctx.seat.fullName,
    });

    expect(to).toBe(`/ready/${ctx.token}/forms?error=agreement`);
    expect(await owed(ctx)).toHaveLength(1);
  });

  it("refuses words the shop changed while the page was open", async () => {
    const ctx = await enrolled();
    const [stale] = await owed(ctx);
    await recordCourseFormVersion(ctx.db, {
      shopId: ctx.shop.id,
      formId: ctx.formIds[0] ?? "",
      title: "Course form 1",
      body: `${BODY} Revised.`,
      actorPersonId: ctx.staff.id,
    });

    const to = await signed(ctx.token, {
      formVersionId: stale?.versionId ?? "",
      signerName: ctx.seat.fullName,
      acknowledged: "on",
    });

    expect(to).toBe(`/ready/${ctx.token}/forms?error=version`);
    expect(await owed(ctx)).toHaveLength(1);
  });

  it("refuses a minor's form with no guardian, then takes it with one", async () => {
    const ctx = await enrolled({ dateOfBirth: "2012-05-01" });
    const [form] = await owed(ctx);
    const student = {
      formVersionId: form?.versionId ?? "",
      signerName: ctx.seat.fullName,
      acknowledged: "on",
    };

    expect(await signed(ctx.token, student)).toBe(`/ready/${ctx.token}/forms?error=guardian`);
    expect(
      await signed(ctx.token, {
        ...student,
        guardianName: ctx.seat.fullName,
        guardianRelationship: "parent",
        guardianAcknowledged: "on",
      }),
    ).toBe(`/ready/${ctx.token}/forms?error=guardian`);
    expect(await owed(ctx)).toHaveLength(1);

    expect(
      await signed(ctx.token, {
        ...student,
        guardianName: "Dana Guardian",
        guardianRelationship: "parent",
        guardianAcknowledged: "on",
      }),
    ).toBe(`/ready/${ctx.token}?saved=course-forms`);
    expect(await owed(ctx)).toEqual([]);
  });

  it("cannot sign a form for another shop's version through this link", async () => {
    const ctx = await enrolled();
    const [other] = await ctx.db
      .insert(shops)
      .values({ name: "Other Reef", slug: "other-reef-sign", timezone: "America/New_York" })
      .returning();
    if (!other) throw new Error("other shop insert failed");
    const [theirStaff] = await ctx.db
      .insert(peopleWithRemoved)
      .values({ shopId: other.id, fullName: "Their Staff" })
      .returning();
    if (!theirStaff) throw new Error("other shop staff insert failed");
    await createCourseForm(ctx.db, {
      shopId: other.id,
      title: "Their form",
      body: BODY,
      actorPersonId: theirStaff.id,
    });
    const [foreign] = await listCourseForms(ctx.db, other.id);

    const to = await signed(ctx.token, {
      formVersionId: foreign?.versionId ?? "",
      signerName: ctx.seat.fullName,
      acknowledged: "on",
    });

    expect(to).toBe(`/ready/${ctx.token}/forms?error=version`);
    expect(await owed(ctx)).toHaveLength(1);
  });

  it("is throttled before the token is even looked at", async () => {
    const ctx = await enrolled();
    vi.mocked(checkRateLimit).mockResolvedValueOnce({ allowed: false, retryAfterMs: 1000 });

    expect(await signed(ctx.token, { formVersionId: ctx.formIds[0] ?? "" })).toBe(
      `/ready/${ctx.token}/forms?error=rate`,
    );
  });

  it("sends a dead link back to its forms page, which explains it, without signing", async () => {
    const ctx = await enrolled();
    const [form] = await owed(ctx);
    expect(
      await signed("dead-token", {
        formVersionId: form?.versionId ?? "",
        signerName: ctx.seat.fullName,
        acknowledged: "on",
      }),
    ).toBe("/ready/dead-token/forms");
    expect(await owed(ctx)).toHaveLength(1);
  });
});

/**
 * **The forms-only link staff hand over** (`course_forms`): it opens the forms
 * page and signs there, and every other door on `/ready` treats it as a link
 * that does not work (security review).
 */
describe("the forms-only link", () => {
  async function formsOnly(ctx: Awaited<ReturnType<typeof enrolled>>) {
    const issued = await issueBookingCapability(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      purpose: "course_forms",
    });
    if (!issued) throw new Error("no forms link");
    return issued.token;
  }

  it("opens the forms page with no way to the prep page it cannot open", async () => {
    const ctx = await enrolled();
    const token = await formsOnly(ctx);
    const html = await rendered(token);
    expect(html).toContain("Course form 1");
    expect(html).not.toContain("Back to your trip prep");
    expect(html).not.toContain(`href="/ready/${token}"`);
  });

  it("signs, and lands back on its own forms page, which says it is done", async () => {
    const ctx = await enrolled();
    const token = await formsOnly(ctx);
    const [form] = await owed(ctx);
    expect(
      await signed(token, {
        formVersionId: form?.versionId ?? "",
        signerName: ctx.seat.fullName,
        acknowledged: "on",
      }),
    ).toBe(`/ready/${token}/forms`);
    expect(await owed(ctx)).toEqual([]);
    const html = await rendered(token);
    expect(html).toContain("Nothing left to sign for this course");
    expect(html).not.toContain("Back to your trip prep");
  });

  it("reaches no other door on the readiness link", async () => {
    const ctx = await enrolled();
    const token = await formsOnly(ctx);
    expect(await verifyBookingCapability(ctx.db, { token, purpose: "readiness" })).toBeNull();
    // An action that writes to the diver's record bounces it, before any
    // write, as a link that does not work.
    const formData = new FormData();
    formData.set("note", "Written with a forms-only link");
    let to = "";
    try {
      await saveDayOfDetailsFromReady(token, formData);
    } catch (error) {
      to = error instanceof Error ? error.message : "";
    }
    expect(to).toBe(`REDIRECT:/ready/${token}`);
  });

  it("says a revoked forms-only link no longer works, and names the shop to ask", async () => {
    const ctx = await enrolled();
    const token = await formsOnly(ctx);
    await revokeBookingCapabilities(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      purpose: "course_forms",
    });
    const html = await rendered(token);
    expect(html).toContain("This link no longer works");
    expect(html).toContain(
      `Ask ${ctx.shop.name.replaceAll("'", "&#x27;")} to send your course forms again.`,
    );
    expect(html).not.toContain("Course form 1");
  });
});
