import { and, eq, inArray, isNotNull, min } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { activityEvents, includingRemoved, peopleWithRemoved, waiverRecords } from "@/db/schema";
import { HOUR_MS } from "@/lib/time/clock";
import { at } from "./clock";

type Role = "instructor" | "divemaster" | "captain";

/**
 * Who copied a diver the link to sign their release, by the diver's index in `customerDefs`
 * (`cast.ts`), a line per copy. The app keeps no other record of the act, so the line can
 * disagree with nothing but the signature, and `linkCopiedAt` keeps it before that.
 */
const TRAIL_PLANS: { diverIndex: number; by: Role[] }[] = [
  { diverIndex: 0, by: ["divemaster", "instructor", "divemaster", "captain"] },
  { diverIndex: 1, by: ["divemaster"] },
  { diverIndex: 3, by: ["captain"] },
  { diverIndex: 4, by: ["instructor"] },
  { diverIndex: 6, by: ["captain"] },
  { diverIndex: 12, by: ["instructor"] },
  { diverIndex: 15, by: ["divemaster"] },
];

/** The last copy a day before the diver first signed, or two days ago; each earlier one four days before the next. */
function linkCopiedAt(firstSigned: Date | null, copiesAfter: number): Date {
  const last = firstSigned ? firstSigned.getTime() - 24 * HOUR_MS : at(-2, 10, 40).getTime();
  return new Date(last - copiesAfter * 96 * HOUR_MS);
}

export async function seedDiverTrail(
  db: DbExecutor,
  shopId: string,
  ctx: {
    /** The cast, in `customerDefs` order: `TRAIL_PLANS` indexes into this. */
    divers: (typeof peopleWithRemoved.$inferSelect)[];
    /** A minted demo may have found no captain or divemaster; their lines are left out. */
    staffIds: Record<Role, string | undefined>;
  },
): Promise<void> {
  const staff = await db
    .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      inArray(
        peopleWithRemoved.id,
        Object.values(ctx.staffIds).filter((id) => id !== undefined),
      ),
    );
  const signed = await db
    .select({ personId: waiverRecords.personId, first: min(waiverRecords.signedAt) })
    .from(waiverRecords)
    .where(and(eq(waiverRecords.shopId, shopId), isNotNull(waiverRecords.signedAt)))
    .groupBy(waiverRecords.personId);
  const firstSigned = new Map(signed.map((row) => [row.personId, row.first]));
  const rows = TRAIL_PLANS.flatMap(({ diverIndex, by }) => {
    const diver = ctx.divers[diverIndex];
    if (!diver) return [];
    return by.flatMap((role, index) => {
      const actor = staff.find((person) => person.id === ctx.staffIds[role]);
      if (!actor) return [];
      return {
        shopId,
        actorPersonId: actor.id,
        subjectPersonId: diver.id,
        code: "waiver_link_copied" as const,
        params: { actor: actor.fullName, diver: diver.fullName },
        occurredAt: linkCopiedAt(firstSigned.get(diver.id) ?? null, by.length - 1 - index),
      };
    });
  });
  // Chronological, so `seq` breaks a tie in the order a reader should see.
  rows.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  if (rows.length > 0) await db.insert(activityEvents).values(rows);
}
