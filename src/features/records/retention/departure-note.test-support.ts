import type { AppDb } from "@/db/client";
import { departureNotes } from "@/db/schema";

/** A note sent to a departure's divers at `at`. */
export async function departureNoteRetentionFixture(
  { db, shop, reef }: { db: AppDb; shop: { id: string }; reef: { id: string } },
  at: Date,
) {
  const [row] = await db
    .insert(departureNotes)
    .values({ shopId: shop.id, tripId: reef.id, body: "Bring a jacket", sentAt: at })
    .returning({ id: departureNotes.id });
  if (!row) throw new Error("Departure note fixture insert returned nothing");
  return row.id;
}
