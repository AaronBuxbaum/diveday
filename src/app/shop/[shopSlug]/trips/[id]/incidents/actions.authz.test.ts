import { and, eq, ne } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import {
  fileIncidentReport,
  recordIncidentDraft,
  startIncidentReport,
  startMissingDiverReport,
} from "@/db/safety/incident-reports";
import { bookings, incidentReports, tripAssignments, tripsWithDeleted } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  demoteOwnerToManager,
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";
import { complete } from "@/test/substrate-fixtures/db/incident-reports-test-fixtures";

// One seeded database for the file and a rolled-back transaction per test.
const ctx = fileScopedShopContext();

/**
 * The incident report's actions run the real database writes under a mocked
 * session, so these check what the action does for somebody who is staff but
 * may not touch this report — the row afterwards, not only the redirect (ADR
 * 20261012-incident-reports).
 */

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
vi.mock("@/i18n/request", () => ({ requestLocale: vi.fn(async () => "en-US") }));

const { getDb } = await import("@/db/client");
const { requireStaffSession } = await import("@/features/accounts/session");
const {
  discardIncidentDraftAction,
  saveIncidentDraftAction,
  setIncidentLegalHoldAction,
  startIncidentReportAction,
  startMissingDiverReportAction,
} = await import("./actions");

/** A booked departure with the captain taken off its crew, so the captain is ashore. */
async function context() {
  const { db, shop } = ctx;
  vi.mocked(getDb).mockResolvedValue(db);
  const [trip] = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .innerJoin(bookings, eq(bookings.tripId, tripsWithDeleted.id))
    .where(eq(tripsWithDeleted.shopId, shop.id))
    .limit(1);
  if (!trip) throw new Error("seeded shop has no booked departure");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  await db
    .delete(tripAssignments)
    .where(and(eq(tripAssignments.tripId, trip.id), eq(tripAssignments.personId, captain)));
  return { db, shop, tripId: trip.id, owner, captain };
}

function signIn(db: AppDb, shop: { id: string; slug: string }, personId: string) {
  const session = staffSession({ shopId: shop.id, shopSlug: shop.slug, personId });
  vi.mocked(getDb).mockResolvedValue(db);
  vi.mocked(requireStaffSession).mockResolvedValue(
    session as unknown as Awaited<ReturnType<typeof requireStaffSession>>,
  );
}

async function reportCount(db: AppDb, tripId: string) {
  return (await db.select().from(incidentReports).where(eq(incidentReports.tripId, tripId))).length;
}

function draftForm(): FormData {
  const form = new FormData();
  form.set("whatHappened", "Written by someone who was not there.");
  return form;
}

describe("incident report actions refuse staff who may not write", () => {
  it("sends an ashore captain back with a refusal and writes no report", async () => {
    const { db, shop, tripId, captain } = await context();
    signIn(db, shop, captain);
    const before = await reportCount(db, tripId);
    const to = await redirectedTo(() => startIncidentReportAction({ tripId }));
    expect(to).toContain("notice=not-authorized");
    expect(await reportCount(db, tripId)).toBe(before);
  });

  it("answers an ashore captain saving an owner's draft as if it did not exist", async () => {
    const { db, shop, tripId, owner, captain } = await context();
    const started = await startIncidentReport(db, {
      shopId: shop.id,
      tripId,
      actorPersonId: owner,
    });
    if (!started.ok) throw new Error("expected the owner's draft");
    signIn(db, shop, captain);
    await expect(
      saveIncidentDraftAction({ tripId: tripId, reportId: started.reportId }, draftForm()),
    ).rejects.toThrow("NOT_FOUND");
    const [row] = await db
      .select({ whatHappened: incidentReports.whatHappened })
      .from(incidentReports)
      .where(eq(incidentReports.id, started.reportId));
    expect(row?.whatHappened).toBeNull();
  });

  it("answers an owner writing under another departure's address as if it did not exist", async () => {
    const { db, shop, tripId, owner } = await context();
    const started = await startIncidentReport(db, {
      shopId: shop.id,
      tripId,
      actorPersonId: owner,
    });
    if (!started.ok) throw new Error("expected the owner's draft");
    const [other] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(and(eq(tripsWithDeleted.shopId, shop.id), ne(tripsWithDeleted.id, tripId)))
      .limit(1);
    if (!other) throw new Error("expected a second departure");
    signIn(db, shop, owner);
    await expect(
      saveIncidentDraftAction({ tripId: other.id, reportId: started.reportId }, draftForm()),
    ).rejects.toThrow("NOT_FOUND");
  });

  it("answers an ashore captain's missing diver report in words, writing nothing", async () => {
    const { db, shop, tripId, owner, captain } = await context();
    const bookingId = await markedMissing(db, shop.id, tripId, owner);
    signIn(db, shop, captain);
    const before = await reportCount(db, tripId);
    expect(
      await startMissingDiverReportAction({ tripId }, null, missingForm({ bookingId })),
    ).toEqual({ message: "Only this departure’s crew, owners and managers can start a report." });
    expect(await reportCount(db, tripId)).toBe(before);
  });

  it("opens the owner's prefilled draft, remembering the manifest it came from", async () => {
    const { db, shop, tripId, owner } = await context();
    const bookingId = await markedMissing(db, shop.id, tripId, owner);
    signIn(db, shop, owner);
    const to = await redirectedTo(() =>
      startMissingDiverReportAction({ tripId }, null, missingForm({ bookingId })),
    );
    expect(to).toMatch(
      new RegExp(
        `/trips/${tripId}/incidents/[0-9a-f-]{36}\\?from=manifest&checkpoint=after_dive_1$`,
      ),
    );
  });

  it("tells a crew member who already started the report, and starts none", async () => {
    const { db, shop, tripId, owner, captain } = await context();
    const bookingId = await markedMissing(db, shop.id, tripId, owner);
    signIn(db, shop, owner);
    await redirectedTo(() =>
      startMissingDiverReportAction({ tripId }, null, missingForm({ bookingId })),
    );
    // The captain is crew now, and may not read the owner's draft.
    await db.insert(tripAssignments).values({ shopId: shop.id, tripId, personId: captain });
    signIn(db, shop, captain);
    const before = await reportCount(db, tripId);
    const answer = await startMissingDiverReportAction(
      { tripId },
      null,
      missingForm({ bookingId }),
    );
    expect(answer?.message).toBe("Already started by Dana Reyes");
    expect(await reportCount(db, tripId)).toBe(before);
  });

  it("tells a crew member who filed the report, and starts none", async () => {
    // Domain re-review 2026-10-16, item 1: a filed report is still the one
    // report for this disappearance.
    const { db, shop, tripId, owner, captain } = await context();
    const bookingId = await markedMissing(db, shop.id, tripId, owner);
    const started = await startMissingDiverReport(db, {
      shopId: shop.id,
      tripId,
      subject: { kind: "diver", bookingId },
      actorPersonId: owner,
    });
    if (!started.ok) throw new Error(`refused: ${started.reason}`);
    const target = { shopId: shop.id, tripId, reportId: started.reportId, actorPersonId: owner };
    await recordIncidentDraft(db, { ...target, fields: { ...complete, kind: "missing_diver" } });
    expect(await fileIncidentReport(db, target)).toEqual({ ok: true });
    await db.insert(tripAssignments).values({ shopId: shop.id, tripId, personId: captain });
    signIn(db, shop, captain);
    const before = await reportCount(db, tripId);
    const answer = await startMissingDiverReportAction(
      { tripId },
      null,
      missingForm({ bookingId }),
    );
    expect(answer?.message).toBe("Already filed by Dana Reyes");
    expect(await reportCount(db, tripId)).toBe(before);
  });

  it("says so when the seat is no longer missing, and when the write fails", async () => {
    const { db, shop, tripId, owner } = await context();
    signIn(db, shop, owner);
    const [seat] = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(eq(bookings.tripId, tripId))
      .limit(1);
    if (!seat) throw new Error("expected a seat");
    expect(
      await startMissingDiverReportAction({ tripId }, null, missingForm({ bookingId: seat.id })),
    ).toEqual({ message: "No longer marked not back aboard" });
    // A failure the database throws is a sentence beside the button, never
    // the manifest swapped for an error page.
    vi.mocked(getDb).mockResolvedValueOnce(
      new Proxy(db, {
        get: (target, key) =>
          key === "transaction"
            ? () => Promise.reject(new Error("connection reset"))
            : Reflect.get(target, key),
      }),
    );
    expect(
      await startMissingDiverReportAction({ tripId }, null, missingForm({ bookingId: seat.id })),
    ).toEqual({ message: "The report did not open. Tap again." });
  });
});

/** The manifest button's form: whose row, and the checkpoint it was pressed at. */
function missingForm(subject: { bookingId: string } | { personId: string }): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(subject)) form.set(key, value);
  form.set("checkpoint", "after_dive_1");
  return form;
}

/** One seat on the departure, marked not back aboard after dive 1. */
async function markedMissing(db: AppDb, shopId: string, tripId: string, recorder: string) {
  const [seat] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.tripId, tripId), ne(bookings.status, "cancelled")))
    .limit(1);
  if (!seat) throw new Error("expected a seat");
  await seedRollCallEvidence(db, {
    shopId,
    tripId,
    bookingId: seat.id,
    recordedByPersonId: recorder,
    status: "not_boarded",
    checkpoint: "after_dive_1",
    occurredAt: nowDate(),
  });
  return seat.id;
}

describe("deleting a draft and holding a report are an owner's alone", () => {
  async function ownersDraft() {
    const c = await context();
    const started = await startIncidentReport(c.db, {
      shopId: c.shop.id,
      tripId: c.tripId,
      actorPersonId: c.owner,
    });
    if (!started.ok) throw new Error("expected the owner's draft");
    const row = async () =>
      (
        await c.db.select().from(incidentReports).where(eq(incidentReports.id, started.reportId))
      )[0];
    return { ...c, reportId: started.reportId, row };
  }

  it("deletes the draft for the owner and lands on the departure's incident list", async () => {
    const c = await ownersDraft();
    signIn(c.db, c.shop, c.owner);
    const to = await redirectedTo(() =>
      discardIncidentDraftAction({ tripId: c.tripId, reportId: c.reportId }),
    );
    expect(to).toBe(`/shop/${c.shop.slug}/trips/${c.tripId}?phase=wrapped#incidents`);
    expect((await c.row())?.deletedAt).not.toBeNull();
  });

  it("answers an ashore captain, and a manager who wrote the draft, with a 404 and keeps it", async () => {
    const c = await ownersDraft();
    signIn(c.db, c.shop, c.captain);
    await expect(
      discardIncidentDraftAction({ tripId: c.tripId, reportId: c.reportId }),
    ).rejects.toThrow("NOT_FOUND");
    await demoteOwnerToManager(c.db, c.owner);
    signIn(c.db, c.shop, c.owner);
    await expect(
      discardIncidentDraftAction({ tripId: c.tripId, reportId: c.reportId }),
    ).rejects.toThrow("NOT_FOUND");
    expect((await c.row())?.deletedAt).toBeNull();
  });

  it("refuses a draft under a hold with its notice, and keeps it", async () => {
    const c = await ownersDraft();
    signIn(c.db, c.shop, c.owner);
    expect(
      await redirectedTo(() =>
        setIncidentLegalHoldAction({ tripId: c.tripId, reportId: c.reportId, held: true }),
      ),
    ).toContain("notice=hold-set");
    const to = await redirectedTo(() =>
      discardIncidentDraftAction({ tripId: c.tripId, reportId: c.reportId }),
    );
    expect(to).toContain("notice=held");
    expect((await c.row())?.deletedAt).toBeNull();
  });

  it("keeps a hold the captain tries to set off a report", async () => {
    const c = await ownersDraft();
    signIn(c.db, c.shop, c.captain);
    await expect(
      setIncidentLegalHoldAction({ tripId: c.tripId, reportId: c.reportId, held: true }),
    ).rejects.toThrow("NOT_FOUND");
    expect((await c.row())?.legalHoldAt).toBeNull();
  });
});
