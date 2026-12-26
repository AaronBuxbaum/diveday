import { eq, ne, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { leaseClaim, missingAlertLease } from "@/db/platform/lease";
import { raiseMissingDiverAlert } from "@/db/safety/missing-diver-report";
import {
  incidentReports,
  peopleWithRemoved,
  personRoles,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import type { NotificationProvider } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { insertRoles } from "@/test/rows";
import {
  alertLeasesOf,
  alertRecipientsOf,
  writeAlertFact,
} from "@/test/substrate-fixtures/db/alert-recipients-test-fixtures";
import {
  MARKED_AT,
  mark,
  missingSeat,
  recorder,
  secondSeat,
  stateOf,
} from "@/test/substrate-fixtures/db/missing-diver-test-fixtures";
import {
  MISSING_DIVER_LEASE_MS,
  sendMissingDiverAlerts,
  sendMissingDiverAllClear,
} from "./missing-diver-alerts";

const ctx = fileScopedShopContext();
const ALARM = "incident_missing_diver";
const CLEAR = "incident_missing_diver_found";

const logged: Record<string, unknown>[] = [];
beforeEach(() => {
  logged.length = 0;
  for (const method of ["log", "warn", "error"] as const)
    vi.spyOn(console, method).mockImplementation((line: unknown) => {
      logged.push(JSON.parse(String(line)));
    });
});
afterEach(() => vi.restoreAllMocks());
const linesOf = (event: string) => logged.filter((line) => line.event === event);

type Seat = Awaited<ReturnType<typeof missingSeat>>;

async function raise({ db, f, input }: Seat, subject = input.subject): Promise<string> {
  const raised = await raiseMissingDiverAlert(db, {
    ...input,
    subject,
    actorPersonId: f.crew.id,
    provider: recorder("failed").provider,
  });
  if (!raised.ok || !raised.reportId) throw new Error("raise refused");
  return raised.reportId;
}

async function untold() {
  const seat = await missingSeat(ctx.db, ctx.shop.id);
  await insertRoles(seat.db, seat.f.crew.id, "owner");
  await seat.db
    .update(peopleWithRemoved)
    .set({ phone: null })
    .where(eq(peopleWithRemoved.shopId, ctx.shop.id));
  return { ...seat, seat, reportId: await raise(seat) };
}

async function markFound(db: AppDb, reportId: string, byPersonId: string) {
  await db
    .update(incidentReports)
    .set({ missingFoundAt: nowDate(), missingFoundByPersonId: byPersonId })
    .where(eq(incidentReports.id, reportId));
}

const setPhone = (db: AppDb, personId: string, phone: string) =>
  db.update(peopleWithRemoved).set({ phone }).where(eq(peopleWithRemoved.id, personId));

function sending(during: (kind: string) => Promise<unknown>): NotificationProvider {
  return {
    async send(notification) {
      await during(notification.kind);
      return { status: "sent", providerMessageId: "msg" };
    },
  };
}

describe("the alarm's pass", () => {
  it("pages nobody for a diver the roll call has back aboard since", async () => {
    const { db, f, reportId } = await untold();
    await mark(db, {
      shopId: ctx.shop.id,
      f,
      bookingId: f.seat.booking.id,
      status: "boarded",
      occurredAt: nowDate(),
      observation: { observesPrevious: true },
    });
    const { provider, sent } = recorder("sent");
    const pass = await sendMissingDiverAlerts(db, { origin: "https://dive.day", provider });
    expect(pass).toMatchObject({ checked: 1 });
    expect(sent).toEqual([]);
    expect(await stateOf(db, reportId)).toMatchObject({ sentAt: null });
  });

  it("still tells every owner about a report somebody filed, whatever the roll call says", async () => {
    const { db, f, reportId } = await untold();
    await db
      .update(incidentReports)
      .set({
        status: "filed",
        filedAt: nowDate(),
        filedByPersonId: f.crew.id,
        occurredAt: nowDate(),
        whatHappened: "Did not surface with the group",
        firstAidGiven: false,
        oxygenGiven: false,
        emergencyServicesCalled: false,
        locationText: "North wall",
        missingAlertRaisedAt: null,
        missingAlertRaisedByPersonId: null,
      })
      .where(eq(incidentReports.id, reportId));
    await mark(db, {
      shopId: ctx.shop.id,
      f,
      bookingId: f.seat.booking.id,
      status: "boarded",
      occurredAt: nowDate(),
      observation: { observesPrevious: true },
    });
    const { provider, sent } = recorder("sent");
    const pass = await sendMissingDiverAlerts(db, { origin: "https://dive.day", provider });
    expect(pass).toMatchObject({ checked: 1, alerted: 1, emails: 2, texts: 0, released: 0 });
    expect(sent.map((notification) => notification.kind)).toEqual([ALARM, ALARM]);
  });

  it("leaves a report to the pass that took it after both had read it as free", async () => {
    const { db, f, seat, reportId } = await untold();
    const bookingId = await secondSeat(db, f);
    await mark(db, {
      shopId: ctx.shop.id,
      f,
      bookingId,
      status: "not_boarded",
      occurredAt: MARKED_AT,
    });
    const other = await raise(seat, { kind: "diver", bookingId });
    const told: string[] = [];
    const provider: NotificationProvider = {
      async send(notification) {
        if (notification.kind !== ALARM) throw new Error("wrong kind");
        told.push(notification.incidentReportId);
        await db
          .update(incidentReports)
          .set(leaseClaim(missingAlertLease, nowDate(), MISSING_DIVER_LEASE_MS).set)
          .where(ne(incidentReports.id, notification.incidentReportId));
        return { status: "sent", providerMessageId: "msg" };
      },
    };
    expect(await sendMissingDiverAlerts(db, { provider })).toMatchObject({
      checked: 2,
      alerted: 1,
      released: 0,
    });
    const [first] = told;
    expect(new Set(told)).toEqual(new Set([first]));
    const left = first === reportId ? other : reportId;
    expect((await alertLeasesOf(db, left)).alarm).toBe(true);
    expect((await stateOf(db, left)).sentAt).toBeNull();
  });

  it("dates a report with no time of its own from the raise, and sends no push or text for it", async () => {
    const { db, f, reportId } = await untold();
    await setPhone(db, f.owner.id, "+13055550101");
    await db
      .update(incidentReports)
      .set({ occurredAt: null })
      .where(eq(incidentReports.id, reportId));
    const mail = recorder();
    const sms = fakeSms();
    expect(
      await sendMissingDiverAlerts(db, { provider: mail.provider, smsProvider: sms.provider }),
    ).toMatchObject({ alerted: 1, pushes: 0, texts: 0 });
    const { raisedAt } = await stateOf(db, reportId);
    expect(raisedAt).toBeInstanceOf(Date);
    expect(mail.sent).toHaveLength(2);
    for (const notification of mail.sent)
      expect(notification).toMatchObject({ reportedAt: raisedAt });
    expect(sms.sent).toEqual([]);
  });

  it("texts the all-clear to an owner whose alarm text went out as the diver was found", async () => {
    const { db, f, reportId } = await untold();
    await setPhone(db, f.owner.id, "+13055550101");
    const sms = fakeSms();
    const smsProvider = {
      ...sms.provider,
      async send(message: { to: string; body: string }) {
        await markFound(db, reportId, f.crew.id);
        return sms.provider.send(message);
      },
    };
    const mail = recorder();
    await sendMissingDiverAlerts(db, { provider: mail.provider, smsProvider });
    expect(sms.sent.map((message) => message.to)).toEqual(["+13055550101", "+13055550101"]);
    expect(mail.kinds(ALARM)).toBe(2);
    expect(mail.kinds(CLEAR)).toBe(2);
    expect((await alertRecipientsOf(db, reportId)).allClearTexted).toEqual([f.owner.id]);
  });

  it("still sends the all-clear when the diver is found during a text that fails", async () => {
    const { db, f, reportId } = await untold();
    await setPhone(db, f.owner.id, "+13055550101");
    const failing = fakeSms({ status: "failed", retryable: false, errorCode: "test" });
    const smsProvider = {
      ...failing.provider,
      async send(message: { to: string; body: string }) {
        await markFound(db, reportId, f.crew.id);
        return failing.provider.send(message);
      },
    };
    const mail = recorder();
    const pass = await sendMissingDiverAlerts(db, { provider: mail.provider, smsProvider });
    expect(pass).toMatchObject({ emails: 2, texts: 0 });
    expect(mail.kinds(CLEAR)).toBe(2);
    expect(linesOf("incident.missing_diver_text_failed")).toMatchObject([
      { level: "warn", reportId, sent: 0, failed: 1 },
    ]);
  });

  it("counts the texts it sent, and logs the pass by its counts", async () => {
    const { db, f } = await untold();
    await setPhone(db, f.owner.id, "+13055550101");
    logged.length = 0;
    const pass = await sendMissingDiverAlerts(db, {
      provider: recorder().provider,
      smsProvider: fakeSms().provider,
    });
    expect(pass).toMatchObject({ alerted: 1, emails: 2, texts: 1 });
    expect(linesOf("incident.missing_diver_text_failed")).toEqual([]);
    expect(linesOf("incident.missing_diver_alert_pass")).toMatchObject([
      { level: "info", alerted: 1, emails: 2, texts: 1 },
    ]);
  });

  it("never reads as told in a shop with no owner to tell", async () => {
    const { db, reportId } = await untold();
    await db.delete(personRoles).where(eq(personRoles.role, "owner"));
    const mail = recorder();
    expect(await sendMissingDiverAlerts(db, { provider: mail.provider })).toMatchObject({
      checked: 1,
      alerted: 0,
      released: 1,
    });
    expect(mail.sent).toEqual([]);
    expect((await stateOf(db, reportId)).sentAt).toBeNull();
  });

  it("leaves another report's owed all-clear to the hourly pass when told to send one report", async () => {
    const { db, f, reportId } = await untold();
    await writeAlertFact(db, reportId, "reached", f.owner.id);
    await markFound(db, reportId, f.crew.id);
    const failed = recorder("failed").provider;
    await sendMissingDiverAllClear(db, { shopId: ctx.shop.id, reportId, provider: failed });
    const { provider } = recorder();
    expect(await sendMissingDiverAlerts(db, { reportId, provider })).toMatchObject({
      allClearsRetried: 0,
    });
    expect(await sendMissingDiverAlerts(db, { provider })).toMatchObject({ allClearsRetried: 1 });
  });

  it("throws, and says which owner, when an alarm's outcome cannot be written down", async () => {
    const { db, reportId } = await untold();
    const provider = sending(async () => {
      await db.execute(
        sql`create function pg_temp.refuse_outcome() returns trigger language plpgsql as 'begin raise exception ''refused''; end'`,
      );
      await db.execute(
        sql`create trigger refuse_outcome before insert or update on incident_alert_recipients for each row execute function pg_temp.refuse_outcome()`,
      );
    });
    await expect(sendMissingDiverAlerts(db, { provider })).rejects.toThrow();
    expect(linesOf("incident.missing_diver_alert_unrecorded")).toMatchObject([
      { level: "error", reportId, personId: expect.any(String) },
    ]);
  });
});

describe("the all-clear", () => {
  async function foundAfterTheAlarm() {
    const told = await untold();
    await writeAlertFact(told.db, told.reportId, "reached", told.f.owner.id);
    await markFound(told.db, told.reportId, told.f.crew.id);
    return { ...told, target: { shopId: ctx.shop.id, reportId: told.reportId } };
  }

  it("is never sent for a rehearsal, by email or by text", async () => {
    const { db, f, reportId, target } = await foundAfterTheAlarm();
    await setPhone(db, f.owner.id, "+13055550101");
    await writeAlertFact(db, reportId, "texted", f.owner.id);
    await db
      .update(tripsWithDeleted)
      .set({ isRehearsal: true, isPrivate: true })
      .where(eq(tripsWithDeleted.id, f.trip.id));
    const mail = recorder();
    const sms = fakeSms();
    expect(
      await sendMissingDiverAllClear(db, {
        ...target,
        provider: mail.provider,
        smsProvider: sms.provider,
      }),
    ).toBe("skipped");
    expect(mail.sent).toEqual([]);
    expect(sms.sent).toEqual([]);
  });

  it("reads partial and stays unsent when every email goes and a text does not", async () => {
    const { db, f, reportId, target } = await foundAfterTheAlarm();
    await setPhone(db, f.owner.id, "+13055550101");
    await writeAlertFact(db, reportId, "texted", f.owner.id);
    const sms = fakeSms({ status: "failed", retryable: true, errorCode: "x" });
    const mail = recorder();
    expect(
      await sendMissingDiverAllClear(db, {
        ...target,
        provider: mail.provider,
        smsProvider: sms.provider,
      }),
    ).toBe("partial");
    expect(mail.sent).toHaveLength(1);
    expect((await stateOf(db, reportId)).allClearAt).toBeNull();
  });

  it("settles once a text that was owed goes, with no email left to send", async () => {
    const { db, f, reportId, target } = await foundAfterTheAlarm();
    await setPhone(db, f.owner.id, "+13055550101");
    await writeAlertFact(db, reportId, "texted", f.owner.id);
    await writeAlertFact(db, reportId, "allClearSent", f.owner.id);
    const sms = fakeSms();
    const mail = recorder();
    expect(
      await sendMissingDiverAllClear(db, {
        ...target,
        provider: mail.provider,
        smsProvider: sms.provider,
      }),
    ).toBe("sent");
    expect(mail.sent).toEqual([]);
    expect((await stateOf(db, reportId)).allClearAt).toBeInstanceOf(Date);
  });

  it("reads partial, is logged as an error and stays unsent while an email fails", async () => {
    const { db, reportId, target } = await foundAfterTheAlarm();
    expect(
      await sendMissingDiverAllClear(db, { ...target, provider: recorder("failed").provider }),
    ).toBe("partial");
    expect((await stateOf(db, reportId)).allClearAt).toBeNull();
    expect(linesOf("incident.missing_diver_all_clear")).toMatchObject([
      { level: "error", sent: 0, failed: 1 },
    ]);
    expect(linesOf("incident.missing_diver_all_clear_revoked")).toEqual([]);
    logged.length = 0;
    expect(await sendMissingDiverAllClear(db, { ...target, provider: recorder().provider })).toBe(
      "sent",
    );
    expect((await stateOf(db, reportId)).allClearAt).toBeInstanceOf(Date);
    expect(linesOf("incident.missing_diver_all_clear")).toMatchObject([
      { level: "info", sent: 1, failed: 0 },
    ]);
    logged.length = 0;
    await sendMissingDiverAllClear(db, { ...target, provider: recorder().provider });
    expect(linesOf("incident.missing_diver_all_clear")).toEqual([]);
    expect(linesOf("incident.missing_diver_all_clear_revoked")).toEqual([]);
  });

  it("goes round again for an owner the alarm reached while it was sending", async () => {
    const { db, f, reportId, target } = await foundAfterTheAlarm();
    const provider = sending(() => writeAlertFact(db, reportId, "reached", f.crew.id));
    expect(await sendMissingDiverAllClear(db, { ...target, provider })).toBe("sent");
    expect((await alertRecipientsOf(db, reportId)).allClearSent.sort()).toEqual(
      [f.owner.id, f.crew.id].sort(),
    );
  });

  it("goes round again for an owner texted the alarm while it was sending", async () => {
    const { db, f, reportId, target } = await foundAfterTheAlarm();
    await setPhone(db, f.crew.id, "+13055550102");
    const sms = fakeSms();
    const provider = sending(() => writeAlertFact(db, reportId, "texted", f.crew.id));
    expect(
      await sendMissingDiverAllClear(db, { ...target, provider, smsProvider: sms.provider }),
    ).toBe("sent");
    expect(sms.sent.map((message) => message.to)).toEqual(["+13055550102"]);
  });

  it("finishes when an owner texted the alarm no longer has a phone to text", async () => {
    const { db, f, reportId, target } = await foundAfterTheAlarm();
    await writeAlertFact(db, reportId, "texted", f.owner.id);
    const mail = recorder();
    const sms = fakeSms();
    expect(
      await sendMissingDiverAllClear(db, {
        ...target,
        provider: mail.provider,
        smsProvider: sms.provider,
      }),
    ).toBe("sent");
    expect(mail.kinds(CLEAR)).toBe(1);
    expect(sms.sent).toEqual([]);
  });

  it("leaves out an owner whose login the shop has turned off, and says so", async () => {
    const { db, f, reportId, target } = await foundAfterTheAlarm();
    await writeAlertFact(db, reportId, "reached", f.crew.id);
    await db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, f.crew.id));
    const mail = recorder();
    expect(await sendMissingDiverAllClear(db, { ...target, provider: mail.provider })).toBe("sent");
    expect(mail.kinds(CLEAR)).toBe(1);
    expect((await alertRecipientsOf(db, reportId)).allClearSent).toEqual([f.owner.id]);
    expect(linesOf("incident.missing_diver_all_clear_revoked")[0]).toMatchObject({
      level: "warn",
      revoked: 1,
    });
  });
});
