import { describe, expect, it } from "vitest";
import { fakeSms, openDoor } from "@/test/fakes";
import { missingDiverAllClearText, missingDiverText, textOwnersOnce } from "./missing-diver-text";
import { smsPlainText, smsSegments } from "./sms";

const URL = "https://www.dive.day/shop/reef-co/trips/t/incidents/r";

describe("the missing-diver texts", () => {
  it.each(["en-US", "es-ES"])(
    "name the shop, the departure and the link in %s, in GSM-7",
    (locale) => {
      const body = missingDiverText(locale, { shopName: "Reef Co", title: "Two-tank", url: URL });
      expect(body).toContain("Reef Co");
      expect(body).toContain("Two-tank");
      expect(body).toContain(URL);
      expect(smsSegments(smsPlainText(body))).toEqual({ encoding: "gsm7", segments: 1 });
    },
  );

  it.each(["en-US", "es-ES"])(
    "say the all-clear in %s, with how many are still missing",
    (locale) => {
      const words = { shopName: "Reef Co", title: "Two-tank" };
      const clear = missingDiverAllClearText(locale, { ...words, stillMissing: 0 });
      const two = missingDiverAllClearText(locale, { ...words, stillMissing: 2 });
      expect(clear).toContain("Two-tank");
      expect(clear).not.toMatch(/\d/);
      expect(two).toContain("2");
      expect(smsSegments(smsPlainText(two))).toEqual({ encoding: "gsm7", segments: 1 });
    },
  );
});

describe("textOwnersOnce", () => {
  const owner = (personId: string, phone: string | null) => ({ personId, locale: null, phone });
  const body = () => "alarm";

  it("texts each owner whose claim it wins, and only a textable, unlisted phone", async () => {
    const claimed: string[] = [];
    const inner = fakeSms();
    const stopListed = async (phone: string) => phone === "+13055550103";
    const sms = { ...openDoor(inner.provider), isStopListed: stopListed };
    const result = await textOwnersOnce({
      owners: [
        owner("a", "+13055550101"),
        owner("b", "+13055550102"),
        owner("c", "+13055550103"),
        owner("d", "555-1234"),
        owner("e", null),
      ],
      sms,
      claim: async (personId) => {
        claimed.push(personId);
        return personId !== "b";
      },
      body,
    });
    expect(claimed).toEqual(["a", "b"]);
    expect(inner.sent.map((message) => message.to)).toEqual(["+13055550101"]);
    expect(result).toEqual({ sent: 1, failed: 0 });
  });

  it("counts a failed send, claims nothing with no texting set up, and stops when told", async () => {
    const failing = fakeSms({ status: "failed", retryable: true, errorCode: "x" });
    const owners = [owner("a", "+13055550101")];
    const claim = async () => true;
    expect(await textOwnersOnce({ owners, sms: openDoor(failing.provider), claim, body })).toEqual({
      sent: 0,
      failed: 1,
    });
    const off = fakeSms(undefined, { configured: false });
    let claims = 0;
    const counted = async () => {
      claims += 1;
      return true;
    };
    await textOwnersOnce({ owners, sms: openDoor(off.provider), claim: counted, body });
    const stopped = fakeSms();
    await textOwnersOnce({
      owners,
      sms: openDoor(stopped.provider),
      claim: counted,
      body,
      stop: async () => true,
    });
    expect(claims).toBe(0);
    expect([...off.sent, ...stopped.sent]).toEqual([]);
  });

  it("goes on to the next owner when one owner's reads or claim throw", async () => {
    const inner = fakeSms();
    const dropped = async () => {
      throw new Error("connection terminated");
    };
    const door = openDoor(inner.provider);
    const sms = {
      ...door,
      isStopListed: async (phone: string) => (phone === "+13055550101" ? dropped() : false),
    };
    const result = await textOwnersOnce({
      owners: [owner("a", "+13055550101"), owner("b", "+13055550102"), owner("c", "+13055550103")],
      sms,
      claim: async (personId) => (personId === "b" ? dropped() : true),
      body,
    });
    expect(inner.sent.map((message) => message.to)).toEqual(["+13055550103"]);
    expect(result).toEqual({ sent: 1, failed: 2 });
  });

  it("keeps texting when it cannot read whether the diver was found", async () => {
    const inner = fakeSms();
    const result = await textOwnersOnce({
      owners: [owner("a", "+13055550101"), owner("b", "+13055550102")],
      sms: openDoor(inner.provider),
      claim: async () => true,
      body,
      stop: async () => {
        throw new Error("connection terminated");
      },
    });
    expect(result).toEqual({ sent: 2, failed: 0 });
  });
});
