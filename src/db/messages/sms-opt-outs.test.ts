import { describe, expect, it } from "vitest";
import { unseededTestDb } from "@/test/db";
import { isSmsOptedOut, recordSmsKeyword } from "./sms-opt-outs";

const PHONE = "+13055550134";
const at = (minute: number) => new Date(Date.UTC(2026, 9, 7, 12, minute));

describe("the SMS stop list", () => {
  it("records a STOP and clears it on a later START", async () => {
    const db = await unseededTestDb();
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: at(1) });
    expect(await isSmsOptedOut(db, PHONE)).toBe(true);
    expect(await isSmsOptedOut(db, "+13055550199")).toBe(false);

    await recordSmsKeyword(db, { phone: PHONE, optedOut: false, keywordAt: at(2) });
    expect(await isSmsOptedOut(db, PHONE)).toBe(false);
  });

  it("keeps a STOP when an older START is delivered after it", async () => {
    const db = await unseededTestDb();
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: at(5) });
    await recordSmsKeyword(db, { phone: PHONE, optedOut: false, keywordAt: at(4) });
    expect(await isSmsOptedOut(db, PHONE)).toBe(true);
  });

  it("takes a redelivered STOP without error", async () => {
    const db = await unseededTestDb();
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: at(1) });
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: at(1) });
    expect(await isSmsOptedOut(db, PHONE)).toBe(true);
  });
});
