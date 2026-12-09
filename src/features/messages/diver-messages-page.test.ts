import { describe, expect, it } from "vitest";
import { GALLERY_MESSAGE_IDS, getDiverMessagesPage } from "./diver-messages-page";

const shop = { id: "shop", name: "Reef Shop", timezone: "America/New_York", dockCallMinutes: 30 };
const sample = { diverName: "Ana", tripTitle: "Two-Tank", alternativeTitle: "Night Dive" };
const now = new Date("2026-12-04T12:00:00Z");

describe("getDiverMessagesPage (notifications-15)", () => {
  it("renders every message a diver gets, in both languages", () => {
    const en = getDiverMessagesPage(shop, "en-US", sample, now).messages;
    const es = getDiverMessagesPage(shop, "es-ES", sample, now).messages;
    expect(en.map((m) => m.id)).toEqual([...GALLERY_MESSAGE_IDS]);
    for (const [i, message] of en.entries()) {
      expect(message.email.subject).not.toBe("");
      expect(message.email.subject).not.toBe(es[i].email.subject);
      expect(message.text).toBeTruthy();
    }
  });
});
