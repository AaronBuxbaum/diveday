import { describe, expect, it } from "vitest";
import { peopleWithRemoved, personRoles } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { personThread, recordInboundMessage, recordStaffReply } from "./inbound-messages";

const ctx = fileScopedShopContext();
const ONE_INSTANT = new Date("2026-07-21T13:30:00.000Z");

describe("one diver's thread", () => {
  it("reads what was written in one instant back in the order it was written", async () => {
    const { db, shop } = ctx;
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Thread Order", phone: "+13055550199" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("person insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });

    const written = ["one", "two", "three", "four", "five", "six"];
    for (const [index, body] of written.entries()) {
      if (index % 3 === 1) {
        await recordStaffReply(db, {
          shopId: shop.id,
          personId: diver.id,
          inboundMessageId: null,
          channel: "whatsapp",
          toAddress: "13055550199",
          body,
          locale: "en-US",
          sentByPersonId: null,
          delivery: { status: "sent", providerMessageId: `thread-reply-${index}` },
          sentAt: ONE_INSTANT,
        });
      } else {
        await recordInboundMessage(db, {
          senderAuthenticated: true,
          shopId: shop.id,
          channel: "whatsapp",
          fromAddress: "13055550199",
          body,
          receivedAt: ONE_INSTANT,
          providerMessageId: `thread-inbound-${index}`,
        });
      }
    }

    const thread = await personThread(db, shop.id, diver.id);
    expect(
      thread.map((entry) =>
        entry.direction === "inbound" ? entry.message.body : entry.reply.body,
      ),
    ).toEqual(written);
  });
});
