import { inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { activityEvents, includingRemoved, peopleWithRemoved } from "@/db/schema";
import type { ActivityCode } from "@/lib/records/activity";
import { at } from "./clock";

/** Whose line it is: a data export is an owner's or a manager's act, a release is anyone's. */
type TrailLine = {
  code: Extract<
    ActivityCode,
    "waiver_link_copied" | "waiver_counter_code_shown" | "record_exported"
  >;
  by: "owner" | "instructor" | "divemaster" | "captain";
  daysAgo: number;
};

/**
 * What the desk has done about a person, by their index in `customerDefs` (`cast.ts`): the
 * sentences the app writes itself for acts that leave no other record, so none of them can
 * disagree with the seat, the payment or the card beside it.
 */
const TRAIL_PLANS: { diverIndex: number; lines: TrailLine[] }[] = [
  {
    diverIndex: 0,
    lines: [
      { code: "record_exported", by: "owner", daysAgo: 24 },
      { code: "waiver_link_copied", by: "instructor", daysAgo: 9 },
      { code: "waiver_counter_code_shown", by: "divemaster", daysAgo: 5 },
      { code: "waiver_link_copied", by: "captain", daysAgo: 2 },
    ],
  },
  {
    diverIndex: 1,
    lines: [
      { code: "waiver_link_copied", by: "divemaster", daysAgo: 6 },
      { code: "waiver_counter_code_shown", by: "instructor", daysAgo: 4 },
    ],
  },
  { diverIndex: 3, lines: [{ code: "waiver_link_copied", by: "captain", daysAgo: 7 }] },
  {
    diverIndex: 4,
    lines: [
      { code: "waiver_link_copied", by: "instructor", daysAgo: 8 },
      { code: "waiver_counter_code_shown", by: "divemaster", daysAgo: 3 },
    ],
  },
  { diverIndex: 6, lines: [{ code: "waiver_counter_code_shown", by: "captain", daysAgo: 6 }] },
  { diverIndex: 8, lines: [{ code: "record_exported", by: "owner", daysAgo: 17 }] },
  { diverIndex: 12, lines: [{ code: "waiver_link_copied", by: "instructor", daysAgo: 11 }] },
  { diverIndex: 15, lines: [{ code: "waiver_link_copied", by: "divemaster", daysAgo: 13 }] },
];

export async function seedDiverTrail(
  db: DbExecutor,
  shopId: string,
  ctx: {
    /** The cast, in `customerDefs` order: `TRAIL_PLANS` indexes into this. */
    divers: (typeof peopleWithRemoved.$inferSelect)[];
    /** A minted demo may have found no captain or divemaster; their lines are left out. */
    staffIds: Record<TrailLine["by"], string | undefined>;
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
  const rows = TRAIL_PLANS.flatMap(({ diverIndex, lines }) => {
    const diver = ctx.divers[diverIndex];
    if (!diver) return [];
    return lines.flatMap(({ code, by, daysAgo }) => {
      const actor = staff.find((person) => person.id === ctx.staffIds[by]);
      if (!actor) return [];
      return {
        shopId,
        actorPersonId: actor.id,
        subjectPersonId: diver.id,
        code,
        params: { actor: actor.fullName, diver: diver.fullName },
        occurredAt: at(-daysAgo, 9 + (diverIndex % 8), (diverIndex * 7 + daysAgo) % 60),
      };
    });
  });
  // Chronological, so `seq` breaks a tie in the order a reader should see.
  rows.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  if (rows.length > 0) await db.insert(activityEvents).values(rows);
}
