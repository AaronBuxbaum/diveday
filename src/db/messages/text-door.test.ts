import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { sendCourtesyMessage } from "@/lib/messages/notifications";
import { unseededTestDb } from "@/test/db";
import { fakeCourtesy, fakeSms } from "@/test/fakes";
import { insertShop } from "@/test/rows";
import { recordSmsKeyword } from "./sms-opt-outs";
import { textDoors, textsFor, textsWithheld } from "./text-door";

const PHONE = "+13055550134";
const at = (minute: number) => new Date(Date.UTC(2026, 9, 7, 12, minute));
const HELD = { status: "withheld", reason: "demo_shop" };

const shopWith = async (db: AppDb, isDemo: boolean) => (await insertShop(db, { isDemo })).id;

describe("the text door and the STOP list", () => {
  it("refuses to text a number that replied STOP, without calling the provider", async () => {
    const db = await unseededTestDb();
    const shopId = await shopWith(db, false);
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: at(1) });
    const inner = { send: vi.fn().mockResolvedValue({ status: "sent", providerMessageId: "m" }) };
    const provider = textsFor(db, shopId, inner);

    expect(await provider.send({ to: PHONE, body: "hi" })).toEqual({
      status: "failed",
      retryable: false,
      errorCode: "opted_out",
    });
    expect(inner.send).not.toHaveBeenCalled();
  });

  it("does not send a WhatsApp courtesy message to a number that replied STOP", async () => {
    const db = await unseededTestDb();
    const shopId = await shopWith(db, false);
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: at(1) });
    const inner = { send: vi.fn() };
    const whatsapp = {
      send: vi.fn().mockResolvedValue({ status: "sent", providerMessageId: "w" }),
    };

    const result = await sendCourtesyMessage(
      { to: PHONE, body: "hi", shopName: "Shop", locale: "en-US" },
      { sms: textsFor(db, shopId, inner), whatsapp },
    );

    expect(whatsapp.send).not.toHaveBeenCalled();
    expect(inner.send).not.toHaveBeenCalled();
    expect(result).toEqual({
      channel: "sms",
      delivery: { status: "failed", retryable: false, errorCode: "opted_out" },
    });
  });

  it("texts every other number, and one that replied START, as before", async () => {
    const db = await unseededTestDb();
    const shopId = await shopWith(db, false);
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: at(1) });
    await recordSmsKeyword(db, { phone: PHONE, optedOut: false, keywordAt: at(2) });
    const inner = { send: vi.fn().mockResolvedValue({ status: "sent", providerMessageId: "m" }) };
    const provider = textsFor(db, shopId, inner);

    for (const to of [PHONE, "+13055550199"]) {
      expect(await provider.send({ to, body: "hi" })).toEqual({
        status: "sent",
        providerMessageId: "m",
      });
    }
  });

  it("forwards the bounded abort signal through the door", async () => {
    const db = await unseededTestDb();
    const shopId = await shopWith(db, false);
    const controller = new AbortController();
    const inner = { send: vi.fn().mockResolvedValue({ status: "sent", providerMessageId: "m" }) };
    const provider = textsFor(db, shopId, inner);

    await provider.send({ to: PHONE, body: "hi" }, { signal: controller.signal });

    expect(inner.send).toHaveBeenCalledWith(
      { to: PHONE, body: "hi" },
      { signal: controller.signal },
    );
  });

  it("uses healthy SMS after an aborted WhatsApp attempt through the door", async () => {
    const db = await unseededTestDb();
    const shopId = await shopWith(db, false);
    const smsSend = vi.fn(async (_message: unknown, options?: { signal?: AbortSignal }) => {
      expect(options?.signal?.aborted).toBe(false);
      return { status: "sent" as const, providerMessageId: "sms-fallback" };
    });
    const sms = textsFor(db, shopId, {
      send: smsSend,
    });
    const whatsapp = {
      send: vi.fn(async (_message, options?: { signal?: AbortSignal }) => {
        options?.signal?.throwIfAborted();
        return { status: "failed" as const, retryable: true, errorCode: "timeout" };
      }),
    };
    const result = await sendCourtesyMessage(
      { to: PHONE, body: "hi", locale: "en-US", shopName: "DiveDay" },
      { sms, whatsapp },
    );

    expect(result).toMatchObject({ channel: "sms", delivery: { status: "sent" } });
    expect(whatsapp.send).toHaveBeenCalledOnce();
    expect(smsSend).toHaveBeenCalledOnce();
  });
});

describe("the text door and a demo shop", () => {
  it("holds every text from a demo shop, without calling the provider", async () => {
    const db = await unseededTestDb();
    const demo = await shopWith(db, true);
    const sms = fakeSms();
    const door = textsFor(db, demo, sms.provider);
    expect(await textsWithheld(db, demo)).toEqual(HELD);
    expect(await door.mayNotReach(PHONE)).toBe(true);
    expect(await door.isStopListed(PHONE)).toBe(false);
    expect(await door.send({ to: PHONE, body: "hi" })).toEqual(HELD);
    expect(sms.sent).toEqual([]);
  });

  it("holds the shop's own WhatsApp with it", async () => {
    const db = await unseededTestDb();
    const demo = await shopWith(db, true);
    const [sms, whatsapp] = [fakeSms(), fakeCourtesy()];
    expect(
      await sendCourtesyMessage(
        { to: PHONE, body: "hi", locale: "en-US", shopName: "Shop" },
        { sms: textsFor(db, demo, sms.provider), whatsapp: whatsapp.provider },
      ),
    ).toEqual({ channel: "sms", delivery: HELD });
    expect([...sms.sent, ...whatsapp.sent]).toEqual([]);
  });

  it("says a number that sent STOP refused, at a demo shop too", async () => {
    const db = await unseededTestDb();
    const demo = await shopWith(db, true);
    await recordSmsKeyword(db, { phone: PHONE, optedOut: true, keywordAt: at(1) });
    expect(
      await textsFor(db, demo, fakeSms().provider).send({ to: PHONE, body: "hi" }),
    ).toMatchObject({ status: "failed", errorCode: "opted_out" });
  });

  it("says texting is not set up where it is not, at a demo shop too", async () => {
    const db = await unseededTestDb();
    const demo = await shopWith(db, true);
    const off = fakeSms({ status: "not_configured" }, { configured: false });
    const door = textsFor(db, demo, off.provider);
    expect(door.configured).toBe(false);
    expect(await door.send({ to: PHONE, body: "hi" })).toEqual({ status: "not_configured" });
  });

  it("opens each shop's own door in a pass over many", async () => {
    const db = await unseededTestDb();
    const sms = fakeSms();
    const doors = textDoors(sms.provider);
    const [demo, real] = [await shopWith(db, true), await shopWith(db, false)];
    expect(await textsWithheld(db, real)).toBeNull();
    expect(await doors(db, demo).send({ to: PHONE, body: "demo" })).toEqual(HELD);
    expect(await doors(db, real).send({ to: PHONE, body: "real" })).toMatchObject({
      status: "sent",
    });
    expect(sms.sent.map((message) => message.body)).toEqual(["real"]);
  });

  it("loses one text to one failed read, never the rest of the boat's", async () => {
    const db = await unseededTestDb();
    const sms = fakeSms();
    const door = textsFor(db, await shopWith(db, false), sms.provider);
    const select = vi.spyOn(db, "select");
    const sends = [1, 2, 3, 4].map((n) => door.send({ to: `+1305555016${n}`, body: "hi" }));
    select.mockImplementationOnce(() => {
      throw new Error("connection terminated");
    });
    const settled = await Promise.allSettled(sends);
    select.mockRestore();
    expect(settled.filter((send) => send.status === "rejected")).toHaveLength(1);
    expect(sms.sent).toHaveLength(3);
  });
});
