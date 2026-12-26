import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { loadShopExportBundleInput } from "@/db/export";
import { table } from "@/db/export/bundle-table.test-support";
import { raiseMissingDiverAlert } from "@/db/safety/missing-diver-report";
import {
  incidentReports,
  peopleWithRemoved,
  personRoles,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema";
import type { Notification, NotificationProvider } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext } from "@/test/db";
import { fakeSms } from "@/test/fakes";
import { insertRoles } from "@/test/rows";
import {
  type AlertFact,
  alertLeasesOf,
  alertRecipientsOf,
  crashedAlarmPass,
  crashedAllClearRun,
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

/** What the alarm writes down about each owner, and what each written fact makes the next pass do. */
const ctx = fileScopedShopContext();

const PHONES = { owner: "+13055550101", second: "+13055550102" };
const ALL_CLEAR_LEASE_MS = 10 * 60 * 1000;
const nothing: Record<AlertFact, string[]> = {
  attempting: [],
  reached: [],
  texted: [],
  allClearSent: [],
  allClearTexted: [],
};

async function emailOf(db: AppDb, personId: string): Promise<string> {
  const [account] = await db
    .select({ email: userAccounts.email })
    .from(userAccounts)
    .where(eq(userAccounts.personId, personId));
  if (!account) throw new Error("expected a login");
  return account.email;
}

async function twoOwners() {
  const { db, f, input } = await missingSeat(ctx.db, ctx.shop.id);
  await insertRoles(db, f.crew.id, "owner");
  await db
    .update(peopleWithRemoved)
    .set({ phone: null })
    .where(eq(peopleWithRemoved.shopId, ctx.shop.id));
  for (const [id, phone] of [
    [f.owner.id, PHONES.owner],
    [f.crew.id, PHONES.second],
  ] as const) {
    await db.update(peopleWithRemoved).set({ phone }).where(eq(peopleWithRemoved.id, id));
  }
  return {
    db,
    f,
    input,
    ownerEmail: await emailOf(db, f.owner.id),
    secondEmail: await emailOf(db, f.crew.id),
  };
}

async function raise(
  db: AppDb,
  input: Awaited<ReturnType<typeof missingSeat>>["input"],
  actorPersonId: string,
  provider: NotificationProvider,
): Promise<string> {
  const result = await raiseMissingDiverAlert(db, { ...input, actorPersonId, provider });
  if (!result.ok || !result.reportId) throw new Error("raise refused");
  return result.reportId;
}

/** A raised report whose first pass reached nobody: every email failed, no text provider. */
async function untold() {
  const s = await twoOwners();
  const reportId = await raise(s.db, s.input, s.f.crew.id, recorder("failed").provider);
  return { ...s, reportId };
}

async function markFound(db: AppDb, reportId: string, byPersonId: string) {
  await db
    .update(incidentReports)
    .set({ missingFoundAt: nowDate(), missingFoundByPersonId: byPersonId })
    .where(eq(incidentReports.id, reportId));
}

/** Sends everything, except to the named addresses; `during` runs while each send is in flight. */
function watching(
  during: (notification: Notification) => Promise<void>,
  failing: readonly string[] = [],
): NotificationProvider {
  return {
    async send(notification) {
      await during(notification);
      return "to" in notification && failing.includes(notification.to)
        ? { status: "failed", retryable: false, errorCode: "test" }
        : { status: "sent", providerMessageId: "msg" };
    },
  };
}

function watched(failing: readonly string[]) {
  const asked: Notification[] = [];
  return {
    asked,
    provider: watching(async (notification) => void asked.push(notification), failing),
  };
}

const to = (sent: readonly Notification[], kind: string) =>
  sent
    .filter((n) => n.kind === kind)
    .map((n) => ("to" in n ? n.to : ""))
    .sort();
const ALARM = "incident_missing_diver";
const CLEAR = "incident_missing_diver_found";

describe("what the alarm writes down about each owner", () => {
  it("writes an owner down before their email goes, and moves them on its outcome", async () => {
    const { db, f, reportId, ownerEmail, secondEmail } = await untold();
    expect(await alertRecipientsOf(db, reportId)).toEqual(nothing);
    const idOf: Record<string, string> = { [ownerEmail]: f.owner.id, [secondEmail]: f.crew.id };
    const inFlight: string[] = [];
    await sendMissingDiverAlerts(db, {
      provider: watching(
        async (notification) => {
          const { attempting, reached } = await alertRecipientsOf(db, reportId);
          const personId = "to" in notification ? (idOf[notification.to] ?? "") : "";
          expect(attempting).toEqual([personId]);
          expect(reached).not.toContain(personId);
          inFlight.push(personId);
        },
        [secondEmail],
      ),
    });
    expect(inFlight.sort()).toEqual([f.owner.id, f.crew.id].sort());
    expect(await alertRecipientsOf(db, reportId)).toEqual({ ...nothing, reached: [f.owner.id] });
  });

  it("keeps two reports' owners apart", async () => {
    const { db, f, input, reportId, ownerEmail, secondEmail } = await untold();
    await writeAlertFact(db, reportId, "reached", f.owner.id);
    await writeAlertFact(db, reportId, "texted", f.owner.id);
    const bookingId = await secondSeat(db, f);
    await mark(db, {
      shopId: ctx.shop.id,
      f,
      bookingId,
      status: "not_boarded",
      occurredAt: MARKED_AT,
    });
    const other = await raise(
      db,
      { ...input, subject: { kind: "diver", bookingId } },
      f.crew.id,
      recorder("failed").provider,
    );
    const mail = recorder();
    const sms = fakeSms();
    await sendMissingDiverAlerts(db, {
      reportId: other,
      provider: mail.provider,
      smsProvider: sms.provider,
    });
    expect(to(mail.sent, ALARM)).toEqual([ownerEmail, secondEmail].sort());
    expect(sms.sent.map((message) => message.to).sort()).toEqual([PHONES.owner, PHONES.second]);
    expect(await alertRecipientsOf(db, reportId)).toEqual({
      ...nothing,
      reached: [f.owner.id],
      texted: [f.owner.id],
    });
  });
});

describe("after a pass that died mid-send", () => {
  it("emails the alarm again to an owner left in flight, and leaves nobody in flight", async () => {
    const { db, f, reportId, ownerEmail, secondEmail } = await untold();
    await writeAlertFact(db, reportId, "attempting", f.owner.id);
    const retry = recorder();
    await sendMissingDiverAlerts(db, { provider: retry.provider });
    expect(to(retry.sent, ALARM)).toEqual([ownerEmail, secondEmail].sort());
    const { attempting, reached } = await alertRecipientsOf(db, reportId);
    expect(attempting).toEqual([]);
    expect(reached.sort()).toEqual([f.owner.id, f.crew.id].sort());
  });

  it("clears the reached and the in-flight owners once each, and nobody else", async () => {
    const { db, f, reportId, ownerEmail, secondEmail } = await untold();
    await writeAlertFact(db, reportId, "reached", f.owner.id);
    await writeAlertFact(db, reportId, "attempting", f.owner.id);
    await writeAlertFact(db, reportId, "attempting", f.crew.id);
    await markFound(db, reportId, f.crew.id);
    const clear = recorder();
    const target = { shopId: ctx.shop.id, reportId, provider: clear.provider };
    expect(await sendMissingDiverAllClear(db, target)).toBe("sent");
    expect(to(clear.sent, CLEAR)).toEqual([ownerEmail, secondEmail].sort());
    expect((await alertRecipientsOf(db, reportId)).allClearSent.sort()).toEqual(
      [f.owner.id, f.crew.id].sort(),
    );
    expect(await sendMissingDiverAllClear(db, target)).toBe("skipped");
    expect(clear.sent).toHaveLength(2);
  });

  it("sends the all-clear only to the owner a dead run had not cleared", async () => {
    const { db, f, reportId, secondEmail } = await untold();
    await writeAlertFact(db, reportId, "reached", f.owner.id);
    await writeAlertFact(db, reportId, "reached", f.crew.id);
    await writeAlertFact(db, reportId, "allClearSent", f.owner.id);
    await markFound(db, reportId, f.crew.id);
    const clear = recorder();
    await sendMissingDiverAllClear(db, {
      shopId: ctx.shop.id,
      reportId,
      provider: clear.provider,
    });
    expect(to(clear.sent, CLEAR)).toEqual([secondEmail]);
    expect((await stateOf(db, reportId)).allClearAt).toBeInstanceOf(Date);
  });

  it("sends no all-clear when the alarm in flight as the diver was found then failed", async () => {
    const { db, f, reportId, ownerEmail, secondEmail } = await untold();
    const kinds: string[] = [];
    await sendMissingDiverAlerts(db, {
      provider: watching(
        async (notification) => {
          kinds.push(notification.kind);
          await markFound(db, reportId, f.crew.id);
        },
        [ownerEmail, secondEmail],
      ),
    });
    expect(kinds).toEqual([ALARM]);
    expect(await alertRecipientsOf(db, reportId)).toEqual(nothing);
  });
});

describe("one text per owner", () => {
  it("claims each owner before their text, and a failed text is not tried again", async () => {
    const { db, f, reportId } = await untold();
    const seen: string[][] = [];
    const failed = fakeSms();
    const sms = {
      ...failed.provider,
      async send(message: { to: string; body: string }) {
        failed.sent.push(message);
        seen.push((await alertRecipientsOf(db, reportId)).texted);
        return { status: "failed" as const, retryable: false, errorCode: "test" };
      },
    };
    await sendMissingDiverAlerts(db, { provider: recorder("failed").provider, smsProvider: sms });
    expect(seen.map((ids) => ids.length)).toEqual([1, 2]);
    expect((await alertRecipientsOf(db, reportId)).texted.sort()).toEqual(
      [f.owner.id, f.crew.id].sort(),
    );
    const again = fakeSms();
    await sendMissingDiverAlerts(db, {
      provider: recorder("failed").provider,
      smsProvider: again.provider,
    });
    expect(again.sent).toEqual([]);
    expect((await alertRecipientsOf(db, reportId)).texted).toHaveLength(2);
  });

  it("texts only the owner a dead pass had not claimed", async () => {
    const { db, f, reportId } = await untold();
    await writeAlertFact(db, reportId, "texted", f.owner.id);
    const sms = fakeSms();
    await sendMissingDiverAlerts(db, {
      provider: recorder().provider,
      smsProvider: sms.provider,
    });
    expect(sms.sent.map((message) => message.to)).toEqual([PHONES.second]);
  });

  it("texts the all-clear to whoever was texted the alarm and not yet cleared by text", async () => {
    const { db, f, reportId } = await untold();
    await writeAlertFact(db, reportId, "texted", f.owner.id);
    await writeAlertFact(db, reportId, "texted", f.crew.id);
    await writeAlertFact(db, reportId, "allClearTexted", f.owner.id);
    await markFound(db, reportId, f.crew.id);
    const sms = fakeSms();
    const mail = recorder();
    await sendMissingDiverAllClear(db, {
      shopId: ctx.shop.id,
      reportId,
      provider: mail.provider,
      smsProvider: sms.provider,
    });
    expect(sms.sent.map((message) => message.to)).toEqual([PHONES.second]);
    expect(mail.sent).toEqual([]);
    const after = await alertRecipientsOf(db, reportId);
    expect(after.allClearTexted.sort()).toEqual([f.owner.id, f.crew.id].sort());
    expect(after.allClearSent).toEqual([]);
  });

  it("texts no all-clear to an owner who was only emailed the alarm", async () => {
    const { db, f, reportId, ownerEmail } = await untold();
    await writeAlertFact(db, reportId, "reached", f.owner.id);
    await markFound(db, reportId, f.crew.id);
    const sms = fakeSms();
    const mail = recorder();
    await sendMissingDiverAllClear(db, {
      shopId: ctx.shop.id,
      reportId,
      provider: mail.provider,
      smsProvider: sms.provider,
    });
    expect(to(mail.sent, CLEAR)).toEqual([ownerEmail]);
    expect(sms.sent).toEqual([]);
  });
});

describe("how long the hourly pass keeps trying", () => {
  const HOUR = 60 * 60 * 1000;

  it.each([
    ["seven hours", 7 * HOUR],
    ["a month", 30 * 24 * HOUR],
  ])(
    "still tries, and still reads overdue, %s after a raise no owner was told of",
    async (_, age) => {
      const { db, reportId, ownerEmail, secondEmail } = await untold();
      const now = new Date(nowDate().getTime() + age);
      expect(
        await sendMissingDiverAlerts(db, { now, provider: recorder("failed").provider }),
      ).toMatchObject({ checked: 1, released: 1, overdue: 1 });
      const mail = recorder();
      const sms = fakeSms();
      const senders = { now, provider: mail.provider, smsProvider: sms.provider };
      expect(await sendMissingDiverAlerts(db, senders)).toMatchObject({ alerted: 1, overdue: 0 });
      expect(to(mail.sent, ALARM)).toEqual([ownerEmail, secondEmail].sort());
      expect(await sendMissingDiverAlerts(db, senders)).toMatchObject({ checked: 0, overdue: 0 });
      expect(mail.sent).toHaveLength(2);
      expect((await stateOf(db, reportId)).sentAt).toEqual(now);
    },
  );

  it("tries the owner it missed for six hours when it reached another, and tells nobody twice", async () => {
    const s = await twoOwners();
    const mail = watched([s.secondEmail]);
    const reportId = await raise(s.db, s.input, s.f.crew.id, mail.provider);
    const raisedAt = (await stateOf(s.db, reportId)).raisedAt?.getTime() ?? Number.NaN;
    const pass = (ms: number) =>
      sendMissingDiverAlerts(s.db, { now: new Date(raisedAt + ms), provider: mail.provider });
    expect(await pass(6 * HOUR)).toMatchObject({ checked: 1, released: 1, overdue: 1 });
    expect(await pass(6 * HOUR + 1)).toMatchObject({ checked: 0, overdue: 0 });
    expect(to(mail.asked, ALARM)).toEqual([s.ownerEmail, s.secondEmail, s.secondEmail].sort());
  });

  it("asks about each report's own owners when another report reached one", async () => {
    const { db, input, f, reportId } = await untold();
    const subject = { kind: "diver" as const, bookingId: await secondSeat(db, f) };
    await mark(db, {
      shopId: ctx.shop.id,
      f,
      bookingId: subject.bookingId,
      status: "not_boarded",
      occurredAt: MARKED_AT,
    });
    const other = await raise(db, { ...input, subject }, f.crew.id, recorder("failed").provider);
    await writeAlertFact(db, other, "reached", f.owner.id);
    const now = new Date(nowDate().getTime() + 7 * HOUR);
    expect(await sendMissingDiverAlerts(db, { now, provider: recorder().provider })).toMatchObject({
      checked: 1,
      alerted: 1,
    });
    expect((await stateOf(db, reportId)).sentAt).toEqual(now);
    expect((await stateOf(db, other)).sentAt).toBeNull();
  });

  it("keeps the page red at a shop with no owner to reach, and sends nobody anything", async () => {
    const { db } = await untold();
    await db.delete(personRoles).where(eq(personRoles.role, "owner"));
    const mail = recorder();
    const sms = fakeSms();
    for (const age of [7, 10, 13]) {
      const now = new Date(nowDate().getTime() + age * HOUR);
      expect(
        await sendMissingDiverAlerts(db, {
          now,
          provider: mail.provider,
          smsProvider: sms.provider,
        }),
      ).toMatchObject({ checked: 1, alerted: 0, overdue: 1 });
    }
    expect([mail.sent, sms.sent]).toEqual([[], []]);
  });

  it("texts an owner whose email never goes once, however long it keeps trying", async () => {
    const { db } = await untold();
    const sms = fakeSms();
    for (const age of [7, 10, 13]) {
      await sendMissingDiverAlerts(db, {
        now: new Date(nowDate().getTime() + age * HOUR),
        provider: recorder("failed").provider,
        smsProvider: sms.provider,
      });
    }
    expect(sms.sent.map((text) => text.to).sort()).toEqual([PHONES.owner, PHONES.second]);
  });

  it.each([
    ["the diver is found", "found"],
    ["the departure is called off", "called off"],
    ["the departure is deleted", "departure deleted"],
  ])("stops once %s", async (_, end) => {
    const { db, f, reportId, input } = await untold();
    const trip = eq(tripsWithDeleted.id, input.tripId);
    if (end === "found") await markFound(db, reportId, f.crew.id);
    if (end === "called off") await db.update(tripsWithDeleted).set(calledOffColumns()).where(trip);
    if (end === "departure deleted")
      await db.update(tripsWithDeleted).set({ deletedAt: nowDate() }).where(trip);
    const mail = recorder();
    const now = new Date(nowDate().getTime() + 7 * HOUR);
    expect(await sendMissingDiverAlerts(db, { now, provider: mail.provider })).toMatchObject({
      checked: 0,
      overdue: 0,
    });
    expect(mail.sent).toEqual([]);
  });

  it("tries an all-clear still owed again up to a day after the diver was found", async () => {
    const { db, f, reportId, ownerEmail } = await untold();
    await writeAlertFact(db, reportId, "reached", f.owner.id);
    await markFound(db, reportId, f.crew.id);
    const foundAt = nowDate().getTime();
    const failed = recorder("failed").provider;
    expect(
      await sendMissingDiverAllClear(db, { shopId: ctx.shop.id, reportId, provider: failed }),
    ).toBe("partial");
    const mail = recorder();
    const pass = (ms: number) =>
      sendMissingDiverAlerts(db, { now: new Date(foundAt + ms), provider: mail.provider });
    expect(await pass(24 * HOUR + 1)).toMatchObject({ allClearsRetried: 0 });
    expect(mail.sent).toEqual([]);
    expect(await pass(24 * HOUR)).toMatchObject({ allClearsRetried: 1 });
    expect(to(mail.sent, CLEAR)).toEqual([ownerEmail]);
  });
});

describe("the two leases", () => {
  it("frees the alarm ten minutes after a dead pass took it, not a millisecond sooner", async () => {
    const { db, reportId } = await untold();
    const at = nowDate();
    await crashedAlarmPass(db, reportId, at);
    const early = recorder();
    expect(
      await sendMissingDiverAlerts(db, {
        now: new Date(at.getTime() + MISSING_DIVER_LEASE_MS - 1),
        provider: early.provider,
      }),
    ).toMatchObject({ checked: 0 });
    expect(early.sent).toEqual([]);
    expect((await alertLeasesOf(db, reportId)).alarm).toBe(true);
    expect(
      await sendMissingDiverAlerts(db, {
        now: new Date(at.getTime() + MISSING_DIVER_LEASE_MS),
        provider: recorder().provider,
      }),
    ).toMatchObject({ checked: 1, alerted: 1 });
  });

  it("frees the all-clear ten minutes after a dead run took it, not a millisecond sooner", async () => {
    const { db, f, reportId, ownerEmail } = await untold();
    await writeAlertFact(db, reportId, "reached", f.owner.id);
    await markFound(db, reportId, f.crew.id);
    const at = nowDate();
    await crashedAllClearRun(db, reportId, at);
    const mail = recorder();
    const target = { shopId: ctx.shop.id, reportId, provider: mail.provider };
    const early = new Date(at.getTime() + ALL_CLEAR_LEASE_MS - 1);
    expect(await sendMissingDiverAllClear(db, { ...target, now: early })).toBe("skipped");
    expect(mail.sent).toEqual([]);
    expect((await alertLeasesOf(db, reportId)).allClear).toBe(true);
    const free = new Date(at.getTime() + ALL_CLEAR_LEASE_MS);
    expect(await sendMissingDiverAllClear(db, { ...target, now: free })).toBe("sent");
    expect(to(mail.sent, CLEAR)).toEqual([ownerEmail]);
    expect((await alertLeasesOf(db, reportId)).allClear).toBe(false);
  });

  it("holds each for ten minutes from the pass that takes it", async () => {
    const { db, f, reportId } = await untold();
    const held: unknown[] = [];
    const during = watching(async () => {
      const [row] = await db
        .select({
          alarm: incidentReports.missingAlertLeaseUntil,
          allClear: incidentReports.missingAllClearLeaseUntil,
        })
        .from(incidentReports)
        .where(eq(incidentReports.id, reportId));
      held.push(row);
    });
    const now = nowDate();
    const until = new Date(now.getTime() + 10 * 60 * 1000);
    await sendMissingDiverAlerts(db, { now, provider: during });
    await markFound(db, reportId, f.crew.id);
    await sendMissingDiverAllClear(db, { shopId: ctx.shop.id, reportId, now, provider: during });
    const alarm = { alarm: until, allClear: null };
    const allClear = { alarm: null, allClear: until };
    expect(held).toEqual([alarm, alarm, allClear, allClear]);
  });

  it("holds the alarm while it sends, so a second pass finds nothing to do", async () => {
    const { db, reportId } = await untold();
    const second = recorder();
    const checked: number[] = [];
    await sendMissingDiverAlerts(db, {
      provider: watching(async () => {
        const pass = await sendMissingDiverAlerts(db, { reportId, provider: second.provider });
        checked.push(pass.checked);
      }),
    });
    expect(checked).toEqual([0, 0]);
    expect(second.sent).toEqual([]);
  });
});

describe("the shop's export of who was told", () => {
  const COLUMNS = [
    "missing_alert_reached_person_ids",
    "missing_alert_reached_names",
    "missing_all_clear_sent_person_ids",
    "missing_all_clear_sent_names",
  ];

  async function exported(db: AppDb, reportId: string) {
    const input = await loadShopExportBundleInput(db, ctx.shop.id);
    if (!input) throw new Error("shop failed to load");
    const csv = table(input, "incident_reports.csv");
    const row = csv.rows.find((cells) => cells[csv.header.indexOf("id")] === reportId);
    if (!row) throw new Error("report not exported");
    return COLUMNS.map((column) => row[csv.header.indexOf(column)]);
  }

  it("lists each owner reached and cleared, in the order they were, and nobody only in flight", async () => {
    const { db, f, reportId } = await untold();
    expect(await exported(db, reportId)).toEqual([null, null, null, null]);
    await writeAlertFact(db, reportId, "attempting", f.owner.id);
    await writeAlertFact(db, reportId, "texted", f.owner.id);
    expect(await exported(db, reportId)).toEqual([null, null, null, null]);
    await writeAlertFact(db, reportId, "reached", f.owner.id);
    await writeAlertFact(db, reportId, "reached", f.crew.id);
    await writeAlertFact(db, reportId, "allClearSent", f.crew.id);
    await writeAlertFact(db, reportId, "allClearSent", f.owner.id);
    expect(await exported(db, reportId)).toEqual([
      `${f.owner.id}; ${f.crew.id}`,
      `${f.owner.fullName}; ${f.crew.fullName}`,
      `${f.crew.id}; ${f.owner.id}`,
      `${f.crew.fullName}; ${f.owner.fullName}`,
    ]);
  });
});
