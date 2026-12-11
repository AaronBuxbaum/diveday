import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { inboundMessages, peopleWithRemoved, personRoles, staffReplies } from "@/db/schema";
import { anonymizeDiver } from "@/features/records/anonymize";
import { fileScopedShopContext } from "@/test/db";
import { recordInboundMessage, recordStaffReply } from "./inbound-messages";

const ctx = fileScopedShopContext();

/**
 * Erasure reaches the inbox (ADR 20260907-two-way-inbox). A diver's message is
 * their own words under their own address, and the shop's reply names them in
 * its `To:`; both are personal data end to end. The rows stay — that the shop
 * heard from somebody on a given day is the shop's record — and everything
 * that says *who* goes, including a message from before the address matched a
 * record, which is the same fuzzy handle the course-inquiry sweep keeps.
 */
describe("anonymizeDiver — the inbox", () => {
  it("redacts what the diver wrote, what they wrote from, and what the shop wrote back", async () => {
    const { db, shop } = ctx;
    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
      .limit(1);
    if (!owner) throw new Error("expected the seeded owner");

    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({
        shopId: shop.id,
        fullName: "Erased Diver",
        email: "erased.diver@example.org",
        phone: "+1 (305) 555-0177",
      })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });

    const matched = await recordInboundMessage(db, {
      senderAuthenticated: true,
      shopId: shop.id,
      channel: "email",
      fromAddress: "erased.diver@example.org",
      subject: "About Saturday",
      body: "I have a bad knee, can I skip the ladder?",
      receivedAt: new Date("2026-07-20T10:00:00.000Z"),
      providerMessageId: "erase-1",
    });
    if (matched.status !== "recorded") throw new Error("not recorded");
    // What a Claude assist read in it (ADR 20261018-claude-assists): the
    // translation is the diver's words, and goes with them.
    await db
      .update(inboundMessages)
      .set({
        assistIntent: "question",
        assistLanguage: "es",
        assistTranslation: "Tengo la rodilla mal",
      })
      .where(eq(inboundMessages.id, matched.id));
    await recordStaffReply(db, {
      shopId: shop.id,
      personId: diver.id,
      inboundMessageId: matched.id,
      channel: "email",
      toAddress: "erased.diver@example.org",
      body: "Of course, we will lift you in from the platform.",
      locale: "en-US",
      sentByPersonId: owner.id,
      delivery: { status: "sent", providerMessageId: "ses-erase-1" },
      sentAt: new Date("2026-07-20T11:00:00.000Z"),
    });
    // A WhatsApp from before anybody linked the number to a record: person_id
    // null, reachable only by the address.
    await db.insert(inboundMessages).values({
      shopId: shop.id,
      personId: null,
      channel: "whatsapp",
      fromAddress: "13055550177",
      body: "hi it’s me from the reef trip",
      receivedAt: new Date("2026-07-19T10:00:00.000Z"),
      providerMessageId: "erase-2",
    });

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const messages = await db
      .select({
        body: inboundMessages.body,
        subject: inboundMessages.subject,
        fromAddress: inboundMessages.fromAddress,
        assistTranslation: inboundMessages.assistTranslation,
      })
      .from(inboundMessages)
      .where(
        and(
          eq(inboundMessages.shopId, shop.id),
          // Both rows, by the ids they were filed under.
          eq(inboundMessages.providerMessageId, "erase-1"),
        ),
      );
    const [byNumber] = await db
      .select({ body: inboundMessages.body, fromAddress: inboundMessages.fromAddress })
      .from(inboundMessages)
      .where(eq(inboundMessages.providerMessageId, "erase-2"));
    const [reply] = await db
      .select({ body: staffReplies.body, toAddress: staffReplies.toAddress })
      .from(staffReplies)
      .where(eq(staffReplies.providerMessageId, "ses-erase-1"));

    expect(messages).toHaveLength(1);
    for (const row of messages) {
      expect(row.body).not.toContain("knee");
      expect(row.subject).toBeNull();
      expect(row.fromAddress).not.toContain("@");
      expect(row.assistTranslation).toBeNull();
    }
    expect(byNumber?.body).not.toContain("reef");
    expect(byNumber?.fromAddress).not.toBe("13055550177");
    expect(reply?.body).not.toContain("platform");
    expect(reply?.toAddress).not.toContain("@");
  });
});
