import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  activityEvents,
  incidentReportAddenda,
  incidentReportPeople,
  incidentReports,
} from "@/db/schema";
import { pruneExpiredRecords } from "@/features/records/retention/store";
import { fileScopedShopContext } from "@/test/db";
import { demoteOwnerToManager } from "@/test/staff-session";
import {
  complete,
  fixture,
  OCCURRED_AT,
  OTHER_SHOP,
} from "@/test/substrate-fixtures/db/incident-reports-test-fixtures";
import { getIncidentReport } from "./incident-report-reads";
import { startIncidentReport } from "./incident-report-start";
import {
  addIncidentAddendum,
  addIncidentPerson,
  fileIncidentReport,
  recordIncidentDraft,
  setIncidentLegalHold,
} from "./incident-reports";

const ctx = fileScopedShopContext();

describe("retention", () => {
  it("prunes a report seven years after the incident, with its people and addenda", async () => {
    const { db, shop } = ctx;
    const f = await fixture(db, shop.id);
    const started = await startIncidentReport(db, {
      shopId: shop.id,
      tripId: f.trip.id,
      actorPersonId: f.crew.id,
    });
    if (!started.ok) throw new Error("expected a draft");
    const base = {
      shopId: shop.id,
      reportId: started.reportId,
      tripId: f.trip.id,
      actorPersonId: f.crew.id,
    };
    await recordIncidentDraft(db, { ...base, fields: complete });
    await addIncidentPerson(db, {
      ...base,
      subject: { kind: "outsider", name: "Harbor master" },
      involvement: "witness",
    });
    await fileIncidentReport(db, base);
    await addIncidentAddendum(db, { ...base, body: "Closed." });

    const justInside = new Date(OCCURRED_AT.getTime() + 2554 * 86_400_000);
    await pruneExpiredRecords(db, { now: justInside });
    expect(
      await db.select().from(incidentReports).where(eq(incidentReports.id, started.reportId)),
    ).toHaveLength(1);

    const past = new Date(OCCURRED_AT.getTime() + 2556 * 86_400_000);
    await pruneExpiredRecords(db, { now: past });
    expect(
      await db.select().from(incidentReports).where(eq(incidentReports.id, started.reportId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(incidentReportPeople)
        .where(eq(incidentReportPeople.reportId, started.reportId)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(incidentReportAddenda)
        .where(eq(incidentReportAddenda.reportId, started.reportId)),
    ).toHaveLength(0);
  });
});

describe("a legal hold", () => {
  async function filedReport() {
    const { db, shop } = ctx;
    const f = await fixture(db, shop.id);
    const started = await startIncidentReport(db, {
      shopId: shop.id,
      tripId: f.trip.id,
      actorPersonId: f.crew.id,
    });
    if (!started.ok) throw new Error("expected a draft");
    const base = (actor: string) => ({
      shopId: shop.id,
      reportId: started.reportId,
      tripId: f.trip.id,
      actorPersonId: actor,
    });
    await recordIncidentDraft(db, { ...base(f.crew.id), fields: complete });
    await fileIncidentReport(db, base(f.crew.id));
    return { db, shop, f, started, base };
  }

  it("is the owner's to set and release, and says so on the trail once each", async () => {
    const r = await filedReport();
    expect(await setIncidentLegalHold(r.db, { ...r.base(r.f.owner.id), held: true })).toEqual({
      ok: true,
    });
    // Setting it again changes nothing and writes no second line.
    await setIncidentLegalHold(r.db, { ...r.base(r.f.owner.id), held: true });
    expect(
      (
        await getIncidentReport(r.db, {
          shopId: r.shop.id,
          reportId: r.started.reportId,
          viewerPersonId: r.f.owner.id,
        })
      )?.legalHold,
    ).toBe(true);
    await setIncidentLegalHold(r.db, { ...r.base(r.f.owner.id), held: false });
    const codes = (
      await r.db.select().from(activityEvents).where(eq(activityEvents.tripId, r.f.trip.id))
    ).map((event) => event.code);
    expect(codes.filter((code) => code === "incident_legal_hold_set")).toHaveLength(1);
    expect(codes.filter((code) => code === "incident_legal_hold_released")).toHaveLength(1);
  });

  it("is refused to the crew who filed the report, to a manager, and to another shop", async () => {
    const r = await filedReport();
    expect(await setIncidentLegalHold(r.db, { ...r.base(r.f.crew.id), held: true })).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    await demoteOwnerToManager(r.db, r.f.owner.id);
    expect(await setIncidentLegalHold(r.db, { ...r.base(r.f.owner.id), held: true })).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(
      await setIncidentLegalHold(r.db, {
        ...r.base(r.f.owner.id),
        shopId: OTHER_SHOP,
        held: true,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    const [row] = await r.db
      .select()
      .from(incidentReports)
      .where(eq(incidentReports.id, r.started.reportId));
    expect(row?.legalHoldAt).toBeNull();
  });

  it("keeps a held report past seven years, and lets it go when released", async () => {
    const r = await filedReport();
    await setIncidentLegalHold(r.db, { ...r.base(r.f.owner.id), held: true });
    const past = new Date(OCCURRED_AT.getTime() + 2556 * 86_400_000);
    await pruneExpiredRecords(r.db, { now: past });
    expect(
      await r.db.select().from(incidentReports).where(eq(incidentReports.id, r.started.reportId)),
    ).toHaveLength(1);
    await setIncidentLegalHold(r.db, { ...r.base(r.f.owner.id), held: false });
    await pruneExpiredRecords(r.db, { now: past });
    expect(
      await r.db.select().from(incidentReports).where(eq(incidentReports.id, r.started.reportId)),
    ).toHaveLength(0);
  });
});
