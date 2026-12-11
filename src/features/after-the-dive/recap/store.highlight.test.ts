import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { tripsWithDeleted } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { sendDueRecaps } from "@/test/words-wiring";
import { recapFixtureContext } from "./store.test-support";

const ctx = fileScopedShopContext();

describe("the recap email's warmth", () => {
  it("names the diver and carries the crew's highlight of the day", async () => {
    const { db, reef, bookingId, afterTrip } = await recapFixtureContext(ctx);
    await db
      .update(tripsWithDeleted)
      .set({ recapShoutout: "A hawksbill turtle at Molasses Reef." })
      .where(eq(tripsWithDeleted.id, reef.id));
    const email = fakeEmail();

    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      appOrigin: "https://diveday.test",
    });

    const recap = email.sent.find(
      (message) => message.kind === "trip_recap" && message.bookingId === bookingId,
    );
    expect(recap).toMatchObject({
      diverName: expect.any(String),
      highlight: "A hawksbill turtle at Molasses Reef.",
    });
  });
});
