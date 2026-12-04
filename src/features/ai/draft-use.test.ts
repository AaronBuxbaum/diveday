import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { assistResults } from "@/db/schema/index";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { countDraftUses, draftUse, recordDraftUse } from "./draft-use";

const DRAFT =
  "Hi Ana, there are two seats left on Saturday's wreck dive. Bring your Advanced card to the dock by 7:30.";

describe("draftUse", () => {
  it("reads the draft sent as it was as used, whitespace and case aside", () => {
    expect(draftUse(DRAFT, `  ${DRAFT.toUpperCase()}\n`)).toBe("used");
  });

  it("reads a reply that kept most of the draft's words as edited", () => {
    const edited = DRAFT.replace("two seats", "three seats").replace("7:30", "7:15 sharp");
    expect(draftUse(DRAFT, edited)).toBe("edited");
  });

  it("reads a reply that kept little of the draft as discarded", () => {
    expect(draftUse(DRAFT, "Call me, Ana.")).toBe("discarded");
  });

  it("counts a repeated word only as often as the reply says it", () => {
    expect(draftUse("the the the the dock", "the dock")).toBe("discarded");
  });
});

describe("recording a sent reply's draft use", () => {
  const ctx = fileScopedShopContext();

  it("records nothing for a reply written with no draft", async () => {
    const replyId = randomUUID();
    expect(
      await recordDraftUse(ctx.db, { shopId: ctx.shop.id, replyId, draft: " ", sent: "Hello" }),
    ).toBeNull();
    const rows = await ctx.db
      .select()
      .from(assistResults)
      .where(eq(assistResults.subjectKey, `reply:${replyId}`));
    expect(rows).toEqual([]);
  });

  it("keeps the code only, never the words, and counts it by use", async () => {
    const before = await countDraftUses(ctx.db, {
      startsAt: new Date(nowDate().getTime() - HOUR_MS),
      endsAt: new Date(nowDate().getTime() + HOUR_MS),
    });
    const replyId = randomUUID();
    await recordDraftUse(ctx.db, { shopId: ctx.shop.id, replyId, draft: DRAFT, sent: DRAFT });
    await recordDraftUse(ctx.db, {
      shopId: ctx.shop.id,
      replyId: randomUUID(),
      draft: DRAFT,
      sent: "Call me.",
    });
    const [row] = await ctx.db
      .select({ value: assistResults.value })
      .from(assistResults)
      .where(eq(assistResults.subjectKey, `reply:${replyId}`));
    expect(row?.value).toEqual({ use: "used" });
    const after = await countDraftUses(ctx.db, {
      startsAt: new Date(nowDate().getTime() - HOUR_MS),
      endsAt: new Date(nowDate().getTime() + HOUR_MS),
    });
    expect(after.used - before.used).toBe(1);
    expect(after.discarded - before.discarded).toBe(1);
    expect(after.edited - before.edited).toBe(0);
  });
});
