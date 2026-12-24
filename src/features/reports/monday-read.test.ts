import { eq } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import { assistResults, shops } from "@/db/schema/index";
import type { WeeklyDigestEmailSection } from "@/lib/messages/notifications/kinds-messages";
import { fileScopedShopContext } from "@/test/db";
import { fakeClaude, fakeClaudeMessage } from "@/test/fakes";
import { mondayReadFor } from "./monday-read";

const ctx = fileScopedShopContext();
const now = new Date("2026-10-19T12:00:00.000Z");
const env = { ANTHROPIC_API_KEY: "test-anthropic-key" };
const sections = [
  { kind: "waivers", divers: 3, departures: 2, url: "https://diveday.test/shop/x/waivers" },
] satisfies WeeklyDigestEmailSection[];

beforeEach(async () => {
  await ctx.db
    .update(shops)
    .set({ isDemo: false, claudeSuggestionsEnabled: true })
    .where(eq(shops.id, ctx.shop.id));
});

async function readBack(value: Record<string, unknown>) {
  const provider = fakeClaude({
    reply: () => fakeClaudeMessage({ text: JSON.stringify({ sentences: [] }) }),
  });
  const read = () =>
    mondayReadFor(
      ctx.db,
      { shopId: ctx.shop.id, weekOf: "2026-10-19", grade: "reports", locale: "en-US", sections },
      { provider, env, now },
    );
  await read();
  await ctx.db.update(assistResults).set({ value }).where(eq(assistResults.shopId, ctx.shop.id));
  const answer = await read();
  expect(provider.requests).toHaveLength(1);
  return answer;
}

it("reads the stored sentences that are whole and skips the ones that are not", async () => {
  const whole = { section: "waivers", text: "{waivers.divers} divers still owe a waiver." };
  expect(await readBack({ sentences: [null, { section: "waivers" }, "words", whole] })).toEqual([
    { section: "waivers", text: "3 divers still owe a waiver." },
  ]);
});

it.each([{}, { sentences: "words" }])("reads no sentences from %j", async (value) => {
  expect(await readBack(value)).toEqual([]);
});
