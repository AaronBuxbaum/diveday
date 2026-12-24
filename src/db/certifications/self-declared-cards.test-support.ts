import { and, eq, isNull } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { findOrCreatePerson } from "@/db/people/people";
import { cards } from "@/db/schema";
import { asLevelCard } from "@/lib/certifications/card-ledger";
import { toEmail } from "@/lib/people/email";

/** A diver the desk typed in: the one door every case here starts from. */
export const bornAtCounter = (db: AppDb, shopId: string, fullName: string, email: string) =>
  findOrCreatePerson(db, { shopId, fullName, email: toEmail(email), origin: "counter" });

export async function liveCards(db: AppDb, shopId: string) {
  return db
    .select()
    .from(cards)
    .where(and(eq(cards.kind, "level"), eq(cards.shopId, shopId), isNull(cards.deletedAt)))
    .then((rows) => rows.map(asLevelCard));
}
