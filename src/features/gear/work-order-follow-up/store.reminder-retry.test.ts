import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { recordSmsKeyword } from "@/db/messages/sms-opt-outs";
import { customerGearNotices } from "@/db/schema/index";
import type { NotificationDelivery } from "@/lib/messages/notifications/index";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import { insertShop } from "@/test/rows";
import { sendDueServiceReminders, serviceReminderStates } from "./store";
import { diver, piece } from "./store.test-support";

const ctx = fileScopedShopContext();
const SENT = { status: "sent", providerMessageId: "m-1" } as const;
const THROTTLED = { status: "failed", retryable: true, errorCode: "slow" } as const;
const REFUSED = { status: "failed", retryable: false, errorCode: "bounced" } as const;
const PHONE = "+13055550199";

async function due(contact: { email?: string | null; phone?: string }, db: AppDb = ctx.db) {
  const shop = await insertShop(db, {
    name: "Bench Divers",
    slug: "bench-retry",
    timezone: "America/New_York",
  });
  const maya = await diver(db, shop.id, "Maya Remind", contact);
  const reg = await piece(db, shop.id, maya.id, { serviceDueOn: "2026-08-15" });
  const pass = (email: NotificationDelivery = SENT, text = fakeSms()) => {
    const mail = fakeEmail(email);
    return sendDueServiceReminders(db, {
      emailProvider: mail.provider,
      smsProvider: text.provider,
      whatsAppProviders: new Map(),
      appOrigin: "https://diveday.test",
    }).then((summary) => ({
      summary,
      asked: mail.sent.filter((sent) => sent.to === maya.email).length,
      texted: text.sent.filter((sent) => sent.to === PHONE).length,
    }));
  };
  const notices = () =>
    db
      .select({ status: customerGearNotices.status, channel: customerGearNotices.channel })
      .from(customerGearNotices)
      .where(eq(customerGearNotices.customerGearItemId, reg.id));
  const lastSentAt = async () =>
    (await serviceReminderStates(db, shop.id, [reg.id])).get(reg.id)?.lastSentAt ?? null;
  return { shop, maya, pass, notices, lastSentAt };
}

describe("a service reminder that did not go", () => {
  it.each([
    ["the provider fails", THROTTLED],
    ["no provider is set up", { status: "not_configured" as const }],
  ])("goes on the next tick, once, when %s", async (_, failure) => {
    const { pass, notices, lastSentAt } = await due({});
    expect(await pass(failure)).toMatchObject({ asked: 1 });
    expect(await notices()).toEqual([]);
    expect(await lastSentAt()).toBeNull();

    expect(await pass()).toMatchObject({ asked: 1 });
    expect(await notices()).toEqual([{ status: "sent", channel: "email" }]);
    expect(await lastSentAt()).toBeInstanceOf(Date);
    expect(await pass()).toMatchObject({ asked: 0 });
  });

  it("goes on the next tick when it was a text", async () => {
    const { pass, notices } = await due({ email: null, phone: PHONE });
    expect(await pass(SENT, fakeSms(THROTTLED))).toMatchObject({ texted: 1 });
    expect(await pass()).toMatchObject({ texted: 1 });
    expect(await pass()).toMatchObject({ texted: 0 });
    expect(await notices()).toEqual([{ status: "sent", channel: "sms" }]);
  });
});

describe("a service reminder that never will go", () => {
  it("settles after one refusal for good", async () => {
    const { pass, notices } = await due({});
    expect(await pass(REFUSED)).toMatchObject({ asked: 1 });
    expect(await pass()).toMatchObject({ asked: 0 });
    expect(await notices()).toEqual([{ status: "failed", channel: "email" }]);
  });

  it("settles untexted for a number that replied STOP", async () => {
    const { pass, notices } = await due({ email: null, phone: PHONE });
    await recordSmsKeyword(ctx.db, { phone: PHONE, optedOut: true, keywordAt: nowDate() });
    expect(await pass()).toMatchObject({ texted: 0 });
    expect(await notices()).toEqual([{ status: "failed", channel: "sms" }]);
  });
});

describe("a database that fails part way", () => {
  async function two() {
    const { db } = await seededShopContext();
    const first = await due({}, db);
    const other = await diver(db, first.shop.id, "Zoe Remind");
    await piece(db, first.shop.id, other.id, { serviceDueOn: "2026-08-15" });
    const mail = fakeEmail();
    const run = () =>
      sendDueServiceReminders(db, {
        emailProvider: mail.provider,
        whatsAppProviders: new Map(),
        appOrigin: "https://diveday.test",
      });
    const told = () =>
      mail.sent
        .map((sent) => sent.to)
        .filter((to) => to === first.maya.email || to === other.email);
    return { db, maya: first.maya, other, run, told };
  }

  it("still reminds the others when one throws, fails the pass, and sends that one next time", async () => {
    const { db, maya, other, run, told } = await two();
    await db.execute(
      sql.raw(
        `alter table capabilities add constraint outage check (person_id <> '${maya.id}') not valid`,
      ),
    );
    await expect(run()).rejects.toMatchObject({ cause: { constraint: "outage" } });
    expect(told()).toEqual([other.email]);
    await db.execute(sql`alter table capabilities drop constraint outage`);
    await run();
    expect(told()).toEqual([other.email, maya.email]);
  });

  it("never reminds twice when only writing down that it went failed", async () => {
    const { db, run, told } = await two();
    await db.execute(
      sql`alter table customer_gear_notices add constraint outage check (status <> 'sent') not valid`,
    );
    await expect(run()).rejects.toMatchObject({ cause: { constraint: "outage" } });
    expect(told()).toHaveLength(2);
    await db.execute(sql`alter table customer_gear_notices drop constraint outage`);
    await run();
    expect(told()).toHaveLength(2);
  });
});
