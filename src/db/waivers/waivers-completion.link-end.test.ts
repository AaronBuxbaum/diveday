import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { capabilities, waiverRecords } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { insertPerson } from "@/test/rows";
import {
  clearAnswers,
  now,
  openOnDevice,
  shopStaffer,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { signedElsewhereShop } from "./waiver-doors";
import { issueAndDeliverPersonWaiver } from "./waiver-person-send";

import { completeWaiver } from "./waivers-completion";
import { issueWaiverRequest } from "./waivers-requests";

const fileCtx = fileScopedShopContext();
const waiverContext = waiverContextFor(fileCtx);

afterEach(() => vi.unstubAllEnvs());

const signature = (name: string) => ({
  signerName: name,
  agreed: true,
  medicalAnswers: clearAnswers,
  now,
});

async function twoDoors(db: typeof fileCtx.db, shopId: string) {
  vi.stubEnv("APP_HOST", "https://diveday.example");
  const person = await insertPerson(db, shopId, {
    fullName: "Two Door Diver",
    email: "two.doors@dive.day",
  });
  const mailed = await issueWaiverRequest(db, { shopId, personId: person.id, now });
  if (!mailed.ok || mailed.key.kind !== "release") throw new Error("release link refused");
  const copied = await issueAndDeliverPersonWaiver(db, shopId, person.id, {
    channel: "link",
    actorPersonId: await shopStaffer(db, shopId),
    now,
  });
  if (!copied.ok || !copied.token) throw new Error("copy link refused");
  const counter = await openOnDevice(db, copied.token, now);
  if (counter?.door !== "counter") throw new Error("counter door expected");
  return { person, mailed: mailed.key, counter: counter.key, counterToken: copied.token };
}

describe("a link asked whether its release was signed elsewhere", () => {
  it("stops at the instant the link expires, and once the desk revokes it", async () => {
    const { db, shop } = await waiverContext();
    const { person, mailed, counter, counterToken } = await twoDoors(db, shop.id);
    await completeWaiver(db, mailed, signature(person.fullName));
    const justBefore = new Date(counter.expiresAt.getTime() - 1);
    expect(await signedElsewhereShop(db, counterToken, justBefore)).toEqual({ shopId: shop.id });
    expect(await signedElsewhereShop(db, counterToken, counter.expiresAt)).toBeNull();
    await db
      .update(capabilities)
      .set({ revokedAt: now })
      .where(eq(capabilities.id, counter.linkId));
    expect(await signedElsewhereShop(db, counterToken, now)).toBeNull();
    expect(await signedElsewhereShop(db, "", now)).toBeNull();
  });

  it("answers a mailed link for a release with no seat, and never for a seat's", async () => {
    const { db, shop, booking } = await waiverContext();
    const { person, mailed, counter } = await twoDoors(db, shop.id);
    await completeWaiver(db, counter, signature(person.fullName));
    expect(await signedElsewhereShop(db, mailed.token, now)).toEqual({ shopId: shop.id });
    await db
      .update(waiverRecords)
      .set({ bookingId: booking.id })
      .where(eq(waiverRecords.id, mailed.recordId));
    expect(await signedElsewhereShop(db, mailed.token, now)).toBeNull();
  });

  it("knows nothing of a word that is no link", async () => {
    const { db } = await waiverContext();
    expect(await signedElsewhereShop(db, "not-a-link", now)).toBeNull();
  });
});
