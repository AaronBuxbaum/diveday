import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { type GroupList, type GroupListDiver, groupListDivers, groupLists } from "@/db/schema";
import type { DiverLocale } from "@/i18n/settings";
import { nowDate } from "@/lib/time/clock";

/**
 * **A trip leader's group list and its divers** (glossary, "Group list"): the
 * rows and the transitions on them. Nothing here names a shop. Every read
 * holds to live rows: a list the leader deleted, or a diver taken off it,
 * opens nothing, whatever link still points at it.
 */

export type GroupListInput = {
  name: string;
  leaderName: string;
  leaderEmail: string;
  locale: DiverLocale;
  tripDate: string;
  timeZone: string;
  place: string;
  boatName: string | null;
};

export async function recordGroupList(db: DbExecutor, input: GroupListInput): Promise<GroupList> {
  const [row] = await db
    .insert(groupLists)
    .values({ ...input, leaderEmail: input.leaderEmail.trim().toLowerCase() })
    .returning();
  if (!row) throw new Error("group list insert returned nothing");
  return row;
}

/** The live list, or null once the leader has deleted it. */
export async function readGroupList(db: DbExecutor, id: string): Promise<GroupList | null> {
  const [row] = await db
    .select()
    .from(groupLists)
    .where(and(eq(groupLists.id, id), isNull(groupLists.deletedAt)))
    .limit(1);
  return row ?? null;
}

export async function deleteGroupList(db: DbExecutor, id: string, now = nowDate()) {
  await db
    .update(groupLists)
    .set({ deletedAt: now })
    .where(and(eq(groupLists.id, id), isNull(groupLists.deletedAt)));
}

export async function recordBoatSend(
  db: DbExecutor,
  input: { id: string; boatEmail: string; now?: Date },
) {
  await db
    .update(groupLists)
    .set({ boatEmail: input.boatEmail.trim().toLowerCase(), sentToBoatAt: input.now ?? nowDate() })
    .where(and(eq(groupLists.id, input.id), isNull(groupLists.deletedAt)));
}

/** Every live diver on a list, in the order they joined. */
export async function readGroupDivers(db: DbExecutor, groupListId: string) {
  return db
    .select()
    .from(groupListDivers)
    .where(and(eq(groupListDivers.groupListId, groupListId), isNull(groupListDivers.deletedAt)))
    .orderBy(asc(groupListDivers.createdAt), asc(groupListDivers.fullName));
}

/** One live diver and their live list, or null. */
export async function readGroupDiver(
  db: DbExecutor,
  diverId: string,
): Promise<{ diver: GroupListDiver; list: GroupList } | null> {
  const [row] = await db
    .select({ diver: groupListDivers, list: groupLists })
    .from(groupListDivers)
    .innerJoin(groupLists, eq(groupLists.id, groupListDivers.groupListId))
    .where(
      and(
        eq(groupListDivers.id, diverId),
        isNull(groupListDivers.deletedAt),
        isNull(groupLists.deletedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The leader typed a name and an address. An address already on the list is
 * left as it is, so a leader pasting the club roster twice adds nobody twice.
 * Returns the rows that are new.
 */
/**
 * A boat's worth of divers, and then some. Past it a list takes nobody new:
 * every diver on it can be mailed by the leader, so the cap is what keeps a
 * list from being a mailing list.
 */
export const GROUP_LIST_MAX_DIVERS = 60;

async function countGroupDivers(db: DbExecutor, groupListId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(groupListDivers)
    .where(and(eq(groupListDivers.groupListId, groupListId), isNull(groupListDivers.deletedAt)));
  return row?.n ?? 0;
}

export async function recordLeaderDivers(
  db: DbExecutor,
  groupListId: string,
  divers: readonly { fullName: string; email: string }[],
) {
  const room = GROUP_LIST_MAX_DIVERS - (await countGroupDivers(db, groupListId));
  if (divers.length === 0 || room <= 0) return [];
  return db
    .insert(groupListDivers)
    .values(
      divers.slice(0, room).map((diver) => ({
        groupListId,
        fullName: diver.fullName.trim(),
        email: diver.email.trim().toLowerCase(),
        addedByLeader: true,
      })),
    )
    .onConflictDoNothing({
      target: [groupListDivers.groupListId, groupListDivers.email],
      where: sql`${groupListDivers.deletedAt} is null`,
    })
    .returning();
}

/**
 * A diver came in through the shared link. A new address is a new row; an
 * address the leader typed and nobody has answered for is claimed, taking the
 * name the diver gave. An address with answers already saved is `answered`:
 * the shared link never shows one diver's answers to whoever types their
 * address, so the caller emails that diver their own link instead.
 */
export async function joinGroupList(
  db: DbExecutor,
  input: { groupListId: string; fullName: string; email: string },
): Promise<{ diverId: string; outcome: "new" | "claimed" | "answered" } | { outcome: "full" }> {
  const email = input.email.trim().toLowerCase();
  const fullName = input.fullName.trim();
  const full = (await countGroupDivers(db, input.groupListId)) >= GROUP_LIST_MAX_DIVERS;
  const [inserted] = full
    ? []
    : await db
        .insert(groupListDivers)
        .values({ groupListId: input.groupListId, fullName, email })
        .onConflictDoNothing({
          target: [groupListDivers.groupListId, groupListDivers.email],
          where: sql`${groupListDivers.deletedAt} is null`,
        })
        .returning({ id: groupListDivers.id });
  if (inserted) return { diverId: inserted.id, outcome: "new" };
  const [existing] = await db
    .select({ id: groupListDivers.id, answeredAt: groupListDivers.answeredAt })
    .from(groupListDivers)
    .where(
      and(
        eq(groupListDivers.groupListId, input.groupListId),
        eq(groupListDivers.email, email),
        isNull(groupListDivers.deletedAt),
      ),
    )
    .limit(1);
  if (!existing && full) return { outcome: "full" };
  if (!existing) throw new Error("group diver vanished between insert and read");
  if (existing.answeredAt) return { diverId: existing.id, outcome: "answered" };
  await db
    .update(groupListDivers)
    .set({ fullName, updatedAt: nowDate() })
    .where(eq(groupListDivers.id, existing.id));
  return { diverId: existing.id, outcome: "claimed" };
}

export type GroupDiverAnswerInput = Pick<
  GroupListDiver,
  | "fullName"
  | "cardAgency"
  | "cardLevel"
  | "cardNumber"
  | "nitrox"
  | "lastDiveMonth"
  | "rents"
  | "bcdSize"
  | "wetsuitSize"
  | "bootSize"
  | "finSize"
  | "weightPreference"
  | "emergencyName"
  | "emergencyPhone"
>;

/** The diver's own answers, whole: the form always posts every field. */
export async function editGroupDiverAnswers(
  db: DbExecutor,
  diverId: string,
  answers: GroupDiverAnswerInput,
  now = nowDate(),
) {
  await db
    .update(groupListDivers)
    .set({
      ...answers,
      answeredAt: sql`coalesce(${groupListDivers.answeredAt}, ${now.toISOString()}::timestamptz)`,
      updatedAt: now,
    })
    .where(and(eq(groupListDivers.id, diverId), isNull(groupListDivers.deletedAt)));
}

/** The leader took a diver off the list. */
export async function deleteGroupDiver(
  db: DbExecutor,
  input: { groupListId: string; diverId: string; now?: Date },
) {
  await db
    .update(groupListDivers)
    .set({ deletedAt: input.now ?? nowDate() })
    .where(
      and(
        eq(groupListDivers.id, input.diverId),
        eq(groupListDivers.groupListId, input.groupListId),
        isNull(groupListDivers.deletedAt),
      ),
    );
}

export async function markGroupDiversNudged(
  db: DbExecutor,
  diverIds: readonly string[],
  now = nowDate(),
) {
  if (diverIds.length === 0) return;
  await db
    .update(groupListDivers)
    .set({ nudgedAt: now })
    .where(inArray(groupListDivers.id, [...diverIds]));
}
