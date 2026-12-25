import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { capabilities, waiverRecords, waiverTemplates } from "@/db/schema";
import type { NotificationProvider } from "@/lib/messages/notifications";
import type { CourtesyProviders } from "@/lib/messages/notifications/courtesy";
import { fileScopedShopContext } from "@/test/db";
import { openDoor } from "@/test/fakes";
import { insertPerson } from "@/test/rows";
import { issueAndDeliverPersonWaiver } from "./waiver-person-send";

const ctx = fileScopedShopContext({ realShop: true });
const now = new Date("2026-07-18T12:00:00.000Z");

beforeEach(() => vi.stubEnv("APP_HOST", "https://diveday.example"));
afterEach(() => vi.unstubAllEnvs());

const email: NotificationProvider = {
  send: async () => ({ status: "sent", providerMessageId: "ses-1" }),
};
const text: CourtesyProviders = {
  whatsapp: null,
  sms: openDoor({ send: async () => ({ status: "sent", providerMessageId: "sms-1" }) }),
};

type Reach = { email: string | null; phone: string | null };

async function send(
  reach: Reach,
  options: NonNullable<Parameters<typeof issueAndDeliverPersonWaiver>[3]>,
) {
  const person = await insertPerson(ctx.db, ctx.shop.id, { fullName: "Unseated Diver", ...reach });
  const result = await issueAndDeliverPersonWaiver(ctx.db, ctx.shop.id, person.id, {
    provider: email,
    textProviders: text,
    now,
    ...options,
  });
  const releases = await ctx.db
    .select()
    .from(waiverRecords)
    .where(eq(waiverRecords.personId, person.id));
  const links = await ctx.db
    .select({ id: capabilities.id })
    .from(capabilities)
    .innerJoin(waiverRecords, eq(waiverRecords.id, capabilities.waiverRecordId))
    .where(eq(waiverRecords.personId, person.id));
  return { result, releases, links };
}

const PHONE_ONLY = { email: null, phone: "+13055550188" };
const EMAIL_ONLY = { email: "unseated@dive.day", phone: null };

it.each([
  ["a text to a diver with an email only", "sms", EMAIL_ONLY, "no_phone"],
  ["an email to a diver with a phone only", "email", PHONE_ONLY, "no_email"],
] as const)("mints no link for %s", async (_, channel, reach, delivery) => {
  const { result, links } = await send(reach, { channel });
  expect(result).toMatchObject({ ok: true, token: null, delivery });
  expect(links).toEqual([]);
});

it.each([
  ["sms", PHONE_ONLY, "sms-1"],
  ["email", EMAIL_ONLY, "ses-1"],
] as const)("keeps the sender's own id for a release sent by %s", async (channel, reach, id) => {
  const { result, releases, links } = await send(reach, { channel });
  expect(result).toMatchObject({ ok: true, delivery: "sent" });
  expect(links).toHaveLength(1);
  expect(releases).toMatchObject([{ deliveryProviderMessageId: id }]);
});

it("refuses Copy link that names nobody", async () => {
  const { result, links } = await send(EMAIL_ONLY, { channel: "link" });
  expect(result).toEqual({
    ok: false,
    bookingId: null,
    diverName: "Unseated Diver",
    reason: "error",
  });
  expect(links).toEqual([]);
});

it("answers an error, never already signed, when the shop has no release to send", async () => {
  await ctx.db
    .update(waiverTemplates)
    .set({ deletedAt: now })
    .where(eq(waiverTemplates.shopId, ctx.shop.id));
  const { result } = await send(EMAIL_ONLY, { channel: "email" });
  expect(result).toMatchObject({ ok: false, reason: "error" });
});
