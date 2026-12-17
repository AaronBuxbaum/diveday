import { and, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { type CardKind, cards, includingRemoved, peopleWithRemoved } from "@/db/schema/index";

/** An undo offer arrives as URL params a stranger can type, so its inverse asks these first. */

/** An Undo never brings back an erased person's data (ADR 20260802-diver-data-erasure). A person this shop does not hold reads as not erased; the record gate refuses it first. */
export async function isPersonErased(
  db: DbExecutor,
  shopId: string,
  personId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ anonymizedAt: peopleWithRemoved.anonymizedAt })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  return row?.anonymizedAt != null;
}

/** Lets a card's Undo refuse an offer pairing one diver's record with another's card, or the wrong card kind. */
export async function cardOwner(
  db: DbExecutor,
  shopId: string,
  cardType: CardKind,
  cardId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ personId: cards.personId })
    .from(cards)
    .where(and(eq(cards.id, cardId), eq(cards.shopId, shopId), eq(cards.kind, cardType)))
    .limit(1);
  return row?.personId ?? null;
}
