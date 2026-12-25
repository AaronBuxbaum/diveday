import { eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { recordSmsKeyword } from "@/db/messages/sms-opt-outs";
import { getIncidentReport } from "@/db/safety/incident-report-reads";
import { startIncidentReport } from "@/db/safety/incident-report-start";
import { fileIncidentReport, recordIncidentDraft } from "@/db/safety/incident-reports";
import {
  incidentAlertRecipients,
  incidentReports,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { Notification, NotificationProvider } from "@/lib/messages/notifications";
import type { IncidentDraftFields } from "@/lib/safety/incident-reports";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakePushService, turnOnAlerts } from "@/test/fake-push-service";
import { fakeSms } from "@/test/fakes";
import { insertRoles } from "@/test/rows";
import { demoteOwnerToManager } from "@/test/staff-session";
import {
  alertLeasesOf,
  crashedAlarmPass,
} from "@/test/substrate-fixtures/db/alert-recipients-test-fixtures";
import {
  MISSING_DIVER_ALERT_LOOKBACK_MS,
  MISSING_DIVER_LEASE_MS,
  MISSING_DIVER_OVERDUE_MS,
  sendMissingDiverAlerts,
  sendMissingDiverAllClear,
} from "./missing-diver-alerts";

vi.mock("web-push", async () => (await import("@/test/fake-push-service")).webPushModule);
const push = fakePushService();

/**
 * H-20261016-missing-diver-report-alerts: a filed incident report of kind "missing diver" tells
 * the owners at once, once per report. Safety-critical, so the failure paths
 * lead: another kind, a draft, a rehearsal, a demo shop, a second filing, a
 * send that reached nobody, a send that threw, and a recipient who is no
 * longer an owner.
 */
const ctx = fileScopedShopContext();

const SECRET_WORDS = "Ana Ruiz went down the line at 18 m and has not surfaced.";

const missing: IncidentDraftFields = {
  occurredAt: new Date(nowDate().getTime() - 20 * 60 * 1000),
  diveSiteId: null,
  locationText: "North wall mooring",
  whatHappened: SECRET_WORDS,
  kind: "missing_diver",
  severity: "serious",
  firstAidGiven: false,
  oxygenGiven: false,
  oxygenMinutes: null,
  emergencyServicesCalled: true,
  handoverKind: "none",
  handoverDetail: null,
  handedOverAt: null,
  followUp: null,
};

function recorder(status: "sent" | "failed" = "sent") {
  const sent: Notification[] = [];
  const provider: NotificationProvider = {
    async send(notification) {
      sent.push(notification);
      return status === "sent"
        ? { status: "sent", providerMessageId: `msg-${sent.length}` }
        : { status: "failed", retryable: false, errorCode: "test" };
    },
  };
  return { sent, provider };
}

/** A real shop's booked departure, its crew member, and its owner. */
async function fixture(db: AppDb, shopId: string) {
  await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shopId));
  const trip = (await upcomingTripsWithCounts(db, shopId)).find((row) => row.booked > 0);
  const staff = await listStaff(db, shopId);
  const owner = staff.find((member) => member.roles.includes("owner"))?.person;
  if (!trip || !owner) throw new Error("expected a booked trip and an owner");
  await turnOnAlerts(db, shopId, owner.id);
  return { trip, owner };
}

async function draft(
  fields: IncidentDraftFields,
  tripId?: string,
  { db, shop }: Pick<typeof ctx, "db" | "shop"> = ctx,
) {
  const { trip, owner } = await fixture(db, shop.id);
  const target = { shopId: shop.id, tripId: tripId ?? trip.id, actorPersonId: owner.id };
  const started = await startIncidentReport(db, target);
  if (!started.ok) throw new Error("start refused");
  const saved = await recordIncidentDraft(db, { ...target, reportId: started.reportId, fields });
  if (!saved.ok) throw new Error("save refused");
  return { db, shop, trip, owner, target: { ...target, reportId: started.reportId } };
}

async function claimed(reportId: string, db: AppDb = ctx.db) {
  return (await alertLeasesOf(db, reportId)).alarm;
}

async function sentAtOf(reportId: string) {
  const [row] = await ctx.db
    .select({ at: incidentReports.missingAlertSentAt })
    .from(incidentReports)
    .where(eq(incidentReports.id, reportId));
  return row?.at ?? null;
}

/** A provider that fails for the named recipients only. */
function failingFor(addresses: string[]) {
  const sent: Notification[] = [];
  const provider: NotificationProvider = {
    async send(notification) {
      if ("to" in notification && addresses.includes(notification.to)) {
        return { status: "failed", retryable: false, errorCode: "test" };
      }
      sent.push(notification);
      return { status: "sent", providerMessageId: `msg-${sent.length}` };
    },
  };
  return { sent, provider };
}

describe("filing a report of a missing diver", () => {
  it("emails every owner once, with a link and no name, and pushes the manifest's followers once", async () => {
    const { db, target, trip } = await draft(missing);
    const { sent, provider } = recorder();
    expect(await fileIncidentReport(db, { ...target, provider })).toEqual({ ok: true });
    expect(sent.length).toBeGreaterThan(0);
    expect(push.sent).toHaveLength(1);
    for (const notification of sent) {
      if (notification.kind !== "incident_missing_diver") throw new Error("wrong kind");
      expect(notification).toMatchObject({ tripId: trip.id, incidentReportId: target.reportId });
      expect(notification.reportUrl).toBe(
        `https://www.dive.day/shop/${ctx.shop.slug}/trips/${trip.id}/incidents/${target.reportId}`,
      );
      // The fact and a link: nothing the report holds.
      const everything = JSON.stringify(notification);
      expect(everything).not.toContain("Ana Ruiz");
      expect(everything).not.toContain("18 m");
      expect(everything).not.toContain("North wall");
    }
    expect(await sentAtOf(target.reportId)).toBeInstanceOf(Date);
  });

  it("sends nothing a second time, from the sweep or a repeat", async () => {
    const { db, target } = await draft(missing);
    const first = recorder();
    await fileIncidentReport(db, { ...target, provider: first.provider });
    const count = first.sent.length;
    const again = recorder();
    expect(await sendMissingDiverAlerts(db, { provider: again.provider })).toMatchObject({
      checked: 0,
      alerted: 0,
    });
    expect(await fileIncidentReport(db, { ...target, provider: again.provider })).toEqual({
      ok: false,
      reason: "filed",
    });
    expect(again.sent).toHaveLength(0);
    expect(count).toBeGreaterThan(0);
    expect(push.sent).toHaveLength(1);
  });

  it("sends nothing for any other kind of report", async () => {
    for (const kind of ["injury", "near_miss", "equipment", "fatality", "other"] as const) {
      const { db, target } = await draft({ ...missing, kind });
      const { sent, provider } = recorder();
      await fileIncidentReport(db, { ...target, provider });
      expect(sent).toHaveLength(0);
    }
    expect(push.sent).toHaveLength(0);
  });

  it("sends nothing for a draft, even one that already says missing diver", async () => {
    const { db } = await draft(missing);
    const { sent, provider } = recorder();
    expect(await sendMissingDiverAlerts(db, { provider })).toMatchObject({ checked: 0 });
    expect(sent).toHaveLength(0);
    expect(push.sent).toHaveLength(0);
  });

  it("never alerts about a rehearsal, or from a demo shop", async () => {
    const rehearsal = await draft(missing);
    await rehearsal.db
      .update(tripsWithDeleted)
      .set({ isRehearsal: true, isPrivate: true })
      .where(eq(tripsWithDeleted.id, rehearsal.trip.id));
    const first = recorder();
    await fileIncidentReport(rehearsal.db, { ...rehearsal.target, provider: first.provider });
    expect(first.sent).toHaveLength(0);

    const demo = await draft(missing);
    await demo.db
      .update(tripsWithDeleted)
      .set({ isRehearsal: false })
      .where(eq(tripsWithDeleted.id, demo.trip.id));
    await demo.db.update(shops).set({ isDemo: true }).where(eq(shops.id, demo.shop.id));
    const second = recorder();
    await fileIncidentReport(demo.db, { ...demo.target, provider: second.provider });
    expect(second.sent).toHaveLength(0);
    expect(push.sent).toHaveLength(0);
  });

  it("gives the claim back when nobody was reached, and the next pass tries again", async () => {
    const { db, target } = await draft(missing);
    const failing = recorder("failed");
    expect(await fileIncidentReport(db, { ...target, provider: failing.provider })).toEqual({
      ok: true,
    });
    expect(await claimed(target.reportId)).toBe(false);

    const retry = recorder();
    expect(await sendMissingDiverAlerts(db, { provider: retry.provider })).toMatchObject({
      alerted: 1,
      released: 0,
    });
    expect(retry.sent.length).toBeGreaterThan(0);
    expect(await sentAtOf(target.reportId)).toBeInstanceOf(Date);
  });

  it("does not count a push as reaching the owners: every email fails, the push reaches one device, the next pass retries", async () => {
    const { db, target } = await draft(missing);
    await fileIncidentReport(db, { ...target, provider: recorder("failed").provider });
    expect(push.sent).toHaveLength(1);
    expect(await claimed(target.reportId)).toBe(false);
    expect(await sentAtOf(target.reportId)).toBeNull();
    const retry = recorder();
    expect(await sendMissingDiverAlerts(db, { provider: retry.provider })).toMatchObject({
      alerted: 1,
      pushes: 1,
    });
    expect(retry.sent.length).toBeGreaterThan(0);
  });

  it("retries when one of two owners failed, and stops once both were sent", async () => {
    const { db, shop, target, owner } = await draft(missing);
    const second = (await listStaff(db, shop.id)).find(
      (member) => !member.roles.includes("owner"),
    )?.person;
    if (!second) throw new Error("expected a second staff member");
    await insertRoles(db, second.id, "owner");
    const [account] = await db
      .select({ email: userAccounts.email })
      .from(userAccounts)
      .where(eq(userAccounts.personId, owner.id));
    if (!account) throw new Error("expected a login");
    const half = failingFor([account.email]);
    await fileIncidentReport(db, { ...target, provider: half.provider });
    expect(half.sent).toHaveLength(1);
    expect(await sentAtOf(target.reportId)).toBeNull();
    expect(await claimed(target.reportId)).toBe(false);

    const retry = recorder();
    expect(await sendMissingDiverAlerts(db, { provider: retry.provider })).toMatchObject({
      alerted: 1,
    });
    // Only the owner the first send missed: who it reached is on the report
    // now, so nobody is paged twice.
    expect(retry.sent.map((notification) => notification.to)).toEqual([account.email]);
    expect(await sentAtOf(target.reportId)).toBeInstanceOf(Date);
    const done = recorder();
    expect(await sendMissingDiverAlerts(db, { provider: done.provider })).toMatchObject({
      checked: 0,
    });
  });

  it("keeps a lease a crashed pass left until it runs out, then takes the report again", async () => {
    const { db, target } = await draft(missing);
    await fileIncidentReport(db, { ...target, provider: recorder("failed").provider });
    // A pass that took the report and died before it sent anything.
    const crashedAt = nowDate();
    await crashedAlarmPass(db, target.reportId, crashedAt);
    const early = recorder();
    expect(
      await sendMissingDiverAlerts(db, {
        now: new Date(crashedAt.getTime() + MISSING_DIVER_LEASE_MS - 60_000),
        provider: early.provider,
      }),
    ).toMatchObject({ checked: 0 });
    expect(early.sent).toHaveLength(0);
    const late = recorder();
    expect(
      await sendMissingDiverAlerts(db, {
        now: new Date(crashedAt.getTime() + MISSING_DIVER_LEASE_MS + 1_000),
        provider: late.provider,
      }),
    ).toMatchObject({ checked: 1, alerted: 1 });
    expect(late.sent.length).toBeGreaterThan(0);
    expect(await sentAtOf(target.reportId)).toBeInstanceOf(Date);
  });

  it("never pages for a cancelled departure", async () => {
    const { db, target, trip } = await draft(missing);
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, trip.id));
    const { sent, provider } = recorder();
    await fileIncidentReport(db, { ...target, provider });
    expect(sent).toHaveLength(0);
    expect(push.sent).toHaveLength(0);
  });

  it("emails but does not push for an incident long before the filing", async () => {
    const { db, target } = await draft({
      ...missing,
      occurredAt: new Date(nowDate().getTime() - 7 * 60 * 60 * 1000),
    });
    const { sent, provider } = recorder();
    await fileIncidentReport(db, { ...target, provider });
    expect(sent.length).toBeGreaterThan(0);
    expect(push.sent).toHaveLength(0);
  });

  it("pushes up to six hours after the incident and fifteen minutes after the filing", async () => {
    const minutes = (count: number) => count * 60 * 1000;
    const filedAt = nowDate().getTime();
    const { db, target } = await draft({
      ...missing,
      occurredAt: new Date(filedAt - minutes(6 * 60)),
    });
    const { provider } = recorder("failed");
    await fileIncidentReport(db, { ...target, provider });
    expect(push.sent).toHaveLength(1);
    await sendMissingDiverAlerts(db, { now: new Date(filedAt + minutes(15)), provider });
    expect(push.sent).toHaveLength(2);
    await sendMissingDiverAlerts(db, { now: new Date(filedAt + minutes(15) + 1), provider });
    expect(push.sent).toHaveLength(2);
  });

  it("sends no push a moment past six hours after the incident", async () => {
    const { db, target } = await draft({
      ...missing,
      occurredAt: new Date(nowDate().getTime() - 6 * 60 * 60 * 1000 - 1),
    });
    const { sent, provider } = recorder();
    await fileIncidentReport(db, { ...target, provider });
    expect(sent.length).toBeGreaterThan(0);
    expect(push.sent).toHaveLength(0);
  });

  it("carries the incident time and the emergency reference link in the mail", async () => {
    const { db, target } = await draft(missing);
    const { sent, provider } = recorder();
    await fileIncidentReport(db, { ...target, provider });
    const first = sent[0];
    if (first?.kind !== "incident_missing_diver") throw new Error("wrong kind");
    expect(first.reportedAt).toEqual(missing.occurredAt);
    expect(first.emergencyUrl).toBe(
      `https://www.dive.day/shop/${ctx.shop.slug}/settings/emergency-reference`,
    );
  });

  it("counts a report still untold once the overdue wait is up", async () => {
    const { db, target } = await draft(missing);
    await fileIncidentReport(db, { ...target, provider: recorder("failed").provider });
    const soon = new Date(nowDate().getTime() + 5 * 60 * 1000);
    expect(
      await sendMissingDiverAlerts(db, { now: soon, provider: recorder("failed").provider }),
    ).toMatchObject({ released: 1, overdue: 0 });
    expect(MISSING_DIVER_OVERDUE_MS).toBe(1_800_000);
    const later = new Date(nowDate().getTime() + MISSING_DIVER_OVERDUE_MS);
    expect(
      await sendMissingDiverAlerts(db, { now: later, provider: recorder("failed").provider }),
    ).toMatchObject({ released: 1, overdue: 1 });
  });

  it("tells the report's reader whether the owners were reached", async () => {
    const { db, shop, owner, target } = await draft(missing);
    const read = () =>
      getIncidentReport(db, {
        shopId: shop.id,
        reportId: target.reportId,
        viewerPersonId: owner.id,
      });
    // A draft has told nobody anything.
    expect((await read())?.ownersAlert).toBeNull();
    await fileIncidentReport(db, { ...target, provider: recorder("failed").provider });
    expect((await read())?.ownersAlert).toEqual({
      sentAt: null,
      foundAt: null,
      foundByName: null,
      allClear: null,
    });
    await sendMissingDiverAlerts(db, { provider: recorder().provider });
    expect((await read())?.ownersAlert?.sentAt).toBeInstanceOf(Date);
  });

  it("stays filed when the send path throws, gives the claim back, and rethrows from the pass", async () => {
    // A database of its own: a statement that fails would abort the file's shared transaction.
    const { db, target } = await draft(missing, undefined, await seededShopContext());
    // The database refuses to write down who is about to be told, as an outage would.
    await db.execute(
      sql`alter table ${incidentAlertRecipients} add constraint outage check (false) not valid`,
    );
    expect(
      await fileIncidentReport(db, { ...target, provider: recorder("failed").provider }),
    ).toEqual({ ok: true });
    const [row] = await db
      .select({ status: incidentReports.status })
      .from(incidentReports)
      .where(eq(incidentReports.id, target.reportId));
    expect(row?.status).toBe("filed");
    expect(await claimed(target.reportId, db)).toBe(false);

    await expect(
      sendMissingDiverAlerts(db, { provider: recorder("failed").provider }),
    ).rejects.toMatchObject({ cause: { constraint: "outage" } });
    await db.execute(sql`alter table ${incidentAlertRecipients} drop constraint outage`);
    expect(await sendMissingDiverAlerts(db, { provider: recorder().provider })).toMatchObject({
      alerted: 1,
    });
  });

  it("leaves a report older than the look-back to a human", async () => {
    const { db, target } = await draft(missing);
    await fileIncidentReport(db, { ...target, provider: recorder("failed").provider });
    const later = new Date(nowDate().getTime() + MISSING_DIVER_ALERT_LOOKBACK_MS + 60_000);
    const { sent, provider } = recorder();
    expect(await sendMissingDiverAlerts(db, { now: later, provider })).toMatchObject({
      checked: 0,
    });
    expect(sent).toHaveLength(0);
  });

  it("re-reads the owners at send time: a demoted owner hears nothing, the new owner does", async () => {
    const { db, shop, target, owner } = await draft(missing);
    const successor = (await listStaff(db, shop.id)).find(
      (member) => !member.roles.includes("owner"),
    )?.person;
    if (!successor) throw new Error("expected a second staff member");
    await insertRoles(db, successor.id, "owner");
    const emailOf = async (personId: string) => {
      const [account] = await db
        .select({ email: userAccounts.email })
        .from(userAccounts)
        .where(eq(userAccounts.personId, personId));
      if (!account) throw new Error("expected a login");
      return account.email;
    };
    const demotedEmail = await emailOf(owner.id);
    const successorEmail = await emailOf(successor.id);
    await demoteOwnerToManager(db, owner.id);
    const { sent, provider } = recorder();
    await fileIncidentReport(db, { ...target, provider });
    const to = sent.map((notification) => notification.to);
    expect(to).toContain(successorEmail);
    expect(to).not.toContain(demotedEmail);
  });

  it("sends nothing when the public origin is not known, keeps the claim free and counts it overdue", async () => {
    const { db, target } = await draft(missing);
    await fileIncidentReport(db, { ...target, provider: recorder("failed").provider });
    const { sent, provider } = recorder();
    const later = new Date(nowDate().getTime() + MISSING_DIVER_OVERDUE_MS + 60_000);
    expect(await sendMissingDiverAlerts(db, { origin: null, now: later, provider })).toMatchObject({
      checked: 1,
      overdue: 1,
    });
    expect(sent).toHaveLength(0);
    expect(await claimed(target.reportId)).toBe(false);
  });
});

/** Owners are texted at most once per report, and the all-clear too: H-20261220-text-owners-missing-diver */
describe("texting the owners about a missing diver", () => {
  const OWNER_PHONE = "+13055550101";
  const SECOND_PHONE = "+13055550102";

  async function phones(db: AppDb, shopId: string, numbers: Record<string, string>) {
    await db
      .update(peopleWithRemoved)
      .set({ phone: null })
      .where(eq(peopleWithRemoved.shopId, shopId));
    for (const [personId, phone] of Object.entries(numbers)) {
      await db.update(peopleWithRemoved).set({ phone }).where(eq(peopleWithRemoved.id, personId));
    }
  }

  async function secondOwner(db: AppDb, shopId: string) {
    const second = (await listStaff(db, shopId)).find(
      (member) => !member.roles.includes("owner"),
    )?.person;
    if (!second) throw new Error("expected a second staff member");
    await insertRoles(db, second.id, "owner");
    return second;
  }

  async function markFound(reportId: string, byPersonId: string) {
    await ctx.db
      .update(incidentReports)
      .set({ missingFoundAt: nowDate(), missingFoundByPersonId: byPersonId })
      .where(eq(incidentReports.id, reportId));
  }

  it("texts an owner with a textable phone once, naming the shop and departure and nobody", async () => {
    const { db, shop, trip, owner, target } = await draft(missing);
    await phones(db, shop.id, { [owner.id]: OWNER_PHONE });
    const sms = fakeSms();
    await fileIncidentReport(db, {
      ...target,
      provider: recorder().provider,
      smsProvider: sms.provider,
    });
    expect(sms.sent.map((message) => message.to)).toEqual([OWNER_PHONE]);
    const body = sms.sent[0]?.body ?? "";
    expect(body).toContain(shop.name);
    expect(body).toContain(trip.title);
    expect(body).not.toContain("Ana Ruiz");
    expect(body).not.toContain("18 m");
    expect(body).not.toContain("North wall");
  });

  it("does not text again on a retry, which emails only the owner not reached", async () => {
    const { db, shop, owner, target } = await draft(missing);
    const second = await secondOwner(db, shop.id);
    await phones(db, shop.id, { [owner.id]: OWNER_PHONE, [second.id]: SECOND_PHONE });
    const [account] = await db
      .select({ email: userAccounts.email })
      .from(userAccounts)
      .where(eq(userAccounts.personId, owner.id));
    if (!account) throw new Error("expected a login");
    const sms = fakeSms();
    await fileIncidentReport(db, {
      ...target,
      provider: failingFor([account.email]).provider,
      smsProvider: sms.provider,
    });
    expect(sms.sent.map((message) => message.to).sort()).toEqual([OWNER_PHONE, SECOND_PHONE]);

    const again = fakeSms();
    const retry = recorder();
    expect(
      await sendMissingDiverAlerts(db, { provider: retry.provider, smsProvider: again.provider }),
    ).toMatchObject({ alerted: 1, emails: 1, texts: 0 });
    expect(retry.sent.map((notification) => notification.to)).toEqual([account.email]);
    expect(again.sent).toHaveLength(0);
  });

  it("sends the all-clear by text to the owners texted, once", async () => {
    const { db, shop, owner, target } = await draft(missing);
    const second = await secondOwner(db, shop.id);
    await phones(db, shop.id, { [owner.id]: OWNER_PHONE });
    await fileIncidentReport(db, {
      ...target,
      provider: recorder().provider,
      smsProvider: fakeSms().provider,
    });
    await phones(db, shop.id, { [owner.id]: OWNER_PHONE, [second.id]: SECOND_PHONE });
    await markFound(target.reportId, owner.id);
    const sms = fakeSms();
    const mail = recorder();
    await sendMissingDiverAllClear(db, {
      shopId: shop.id,
      reportId: target.reportId,
      provider: mail.provider,
      smsProvider: sms.provider,
    });
    expect(sms.sent.map((message) => message.to)).toEqual([OWNER_PHONE]);
    expect(sms.sent[0]?.body).toContain(shop.name);
    expect(mail.sent.length).toBeGreaterThan(0);

    const again = fakeSms();
    await sendMissingDiverAllClear(db, {
      shopId: shop.id,
      reportId: target.reportId,
      provider: recorder().provider,
      smsProvider: again.provider,
    });
    expect(again.sent).toHaveLength(0);
  });

  it("texts no stop-listed or untextable phone, and still emails those owners", async () => {
    const { db, shop, owner, target } = await draft(missing);
    const stopped = await secondOwner(db, shop.id);
    const local = await secondOwner(db, shop.id);
    await phones(db, shop.id, {
      [owner.id]: OWNER_PHONE,
      [stopped.id]: SECOND_PHONE,
      [local.id]: "555-1234",
    });
    await recordSmsKeyword(db, { phone: SECOND_PHONE, optedOut: true, keywordAt: nowDate() });
    const sms = fakeSms();
    const mail = recorder();
    await fileIncidentReport(db, { ...target, provider: mail.provider, smsProvider: sms.provider });
    expect(sms.sent.map((message) => message.to)).toEqual([OWNER_PHONE]);
    const emailed = await db
      .select({ email: userAccounts.email })
      .from(userAccounts)
      .where(inArray(userAccounts.personId, [stopped.id, local.id]));
    expect(emailed).toHaveLength(2);
    for (const { email } of emailed) {
      expect(mail.sent.map((notification) => notification.to)).toContain(email);
    }
    expect(await sentAtOf(target.reportId)).toBeInstanceOf(Date);
  });

  it("texts nobody the alarm for a report found before its pass", async () => {
    const found = await draft(missing);
    await phones(found.db, found.shop.id, { [found.owner.id]: OWNER_PHONE });
    await fileIncidentReport(found.db, { ...found.target, provider: recorder("failed").provider });
    await markFound(found.target.reportId, found.owner.id);
    const live = await draft(missing);
    await fileIncidentReport(live.db, { ...live.target, provider: recorder("failed").provider });

    const sms = fakeSms();
    await sendMissingDiverAlerts(found.db, {
      provider: recorder().provider,
      smsProvider: sms.provider,
    });
    expect(sms.sent).toHaveLength(1);
  });

  it("counts every email, text and all-clear its pass sent", async () => {
    const { db, shop, owner, target } = await draft(missing);
    const second = await secondOwner(db, shop.id);
    await phones(db, shop.id, { [owner.id]: OWNER_PHONE, [second.id]: SECOND_PHONE });
    vi.stubEnv("APP_HOST", "");
    await fileIncidentReport(db, target);
    vi.unstubAllEnvs();
    const mail = recorder();
    const sms = fakeSms();
    const senders = { provider: mail.provider, smsProvider: sms.provider };
    const pass = await sendMissingDiverAlerts(db, { ...senders, reportId: target.reportId });
    expect(pass).toMatchObject({ emails: mail.sent.length, texts: sms.sent.length });
    expect(mail.sent.length).toBeGreaterThan(1);
    expect(sms.sent).toHaveLength(2);

    await markFound(target.reportId, owner.id);
    const longAgo = new Date(nowDate().getTime() - 2 * MISSING_DIVER_LEASE_MS);
    await db
      .update(incidentReports)
      .set({ missingAllClearClaimedAt: longAgo })
      .where(eq(incidentReports.id, target.reportId));
    expect(
      await sendMissingDiverAlerts(db, { ...senders, reportId: target.reportId }),
    ).toMatchObject({ allClearsRetried: 0 });
    expect(await sendMissingDiverAlerts(db, senders)).toMatchObject({ allClearsRetried: 1 });
  });

  it("leaves a report untold at a shop with no owner to tell", async () => {
    const { db, owner, target } = await draft(missing);
    await demoteOwnerToManager(db, owner.id);
    const mail = recorder();
    await fileIncidentReport(db, { ...target, provider: mail.provider });
    expect(mail.sent).toEqual([]);
    expect(await sentAtOf(target.reportId)).toBeNull();
    expect(await claimed(target.reportId)).toBe(false);
  });
});
