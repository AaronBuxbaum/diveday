import {
  mintCapability,
  openCapability,
  revokeSubjectCapabilities,
} from "@/db/accounts/capabilities";
import type { DbExecutor } from "@/db/client";
import type { GroupList } from "@/db/schema";
import { authSecret } from "@/lib/accounts/auth-secret";
import { GROUP_LINK_CEILING_MS } from "@/lib/accounts/capabilities";
import { publicAppUrl } from "@/lib/messages/notifications";
import { deriveLabelKey, signPayload } from "@/lib/platform/signed-token";
import { addCalendarDays, parseWallTime, wallTimeToUtc } from "@/lib/time/zoned";

/** How long after the trip each link keeps working: the list's own life, the boat's two weeks. */
const DAYS_AFTER_TRIP = { group_leader: 30, group_join: 30, group_diver: 30, group_boat: 14 };

type GroupPurpose = keyof typeof DAYS_AFTER_TRIP;

/** Where each link opens. */
const PATHS: Record<GroupPurpose, string> = {
  group_leader: "/group",
  group_join: "/join",
  group_diver: "/answers",
  group_boat: "/boat-list",
};

/** The end of the trip day, plus `days`, in the trip's own zone; never past the links' ceiling. */
function groupLinkExpiry(
  list: Pick<GroupList, "tripDate" | "timeZone" | "createdAt">,
  purpose: GroupPurpose,
): Date {
  const midnight = parseWallTime(list.tripDate, "00:00");
  if (!midnight) throw new Error("a group list's trip date is not a date");
  const afterTheTrip = wallTimeToUtc(
    addCalendarDays(midnight, DAYS_AFTER_TRIP[purpose] + 1),
    list.timeZone,
  );
  const ceilingForEveryLinkOfThisList = list.createdAt.getTime() + GROUP_LINK_CEILING_MS;
  return new Date(Math.min(afterTheTrip.getTime(), ceilingForEveryLinkOfThisList));
}

export function groupLinkUrl(purpose: GroupPurpose, token: string): string {
  const origin = publicAppUrl() ?? "http://localhost:3000";
  return new URL(`${PATHS[purpose]}/${token}`, `${origin}/`).toString();
}

/**
 * The shared diver link's token, derived from the list's id so the leader's
 * page can show the same link every time it opens: the table still keeps
 * only its digest. Anyone holding it can add themselves to the list and
 * nothing more.
 */
export function groupJoinToken(groupListId: string): string {
  if (!authSecret) throw new Error("AUTH_SECRET is not set");
  return signPayload(deriveLabelKey(authSecret, "diveday group join link"), groupListId);
}

export async function mintGroupLink(
  db: DbExecutor,
  input: { purpose: GroupPurpose; list: GroupList; subjectId: string; token?: string },
): Promise<string> {
  const minted = await mintCapability(db, {
    purpose: input.purpose,
    shopId: null,
    subjectId: input.subjectId,
    expiresAt: groupLinkExpiry(input.list, input.purpose),
    token: input.token,
  });
  return minted.token;
}

/**
 * How much sooner the link handed over on the join page ends than the one
 * mailed to the address. Nobody proved they read that inbox to get the handed
 * link, so it is the lesser of the two, and the deadline is where a link says
 * which it is: answers saved through a link close the diver's links that end
 * sooner (`closeLesserDiverLinks`).
 */
const HANDED_LINK_ENDS_SOONER_MS = 24 * 60 * 60 * 1000;

/**
 * A diver's two links from the shared join page: `mailed` goes to the address
 * typed, `handed` to the browser that typed it, or null when the list is so
 * near its end that only the mailed one is worth having.
 */
export async function mintJoinedDiverLinks(
  db: DbExecutor,
  input: { list: GroupList; diverId: string; now: Date },
): Promise<{ mailed: string; handed: string | null }> {
  const subject = { purpose: "group_diver" as const, shopId: null, subjectId: input.diverId };
  const mailed = await mintCapability(db, {
    ...subject,
    expiresAt: groupLinkExpiry(input.list, "group_diver"),
  });
  const handedUntil = mailed.expiresAt
    ? new Date(mailed.expiresAt.getTime() - HANDED_LINK_ENDS_SOONER_MS)
    : null;
  if (!handedUntil || handedUntil <= input.now) return { mailed: mailed.token, handed: null };
  const handed = await mintCapability(db, { ...subject, expiresAt: handedUntil });
  return { mailed: mailed.token, handed: handed.token };
}

/**
 * The diver saved answers through `token`: every link of theirs that ends
 * sooner stops opening, so whoever was handed one on the join page by typing
 * this diver's address cannot read what the diver then wrote from their inbox.
 * A save through the handed link closes nothing: the mailed one outlives it.
 */
export async function closeLesserDiverLinks(db: DbExecutor, token: string): Promise<void> {
  const used = await openCapability(db, { purpose: "group_diver", token });
  if (!used?.expiresAt) return;
  await revokeSubjectCapabilities(db, {
    purpose: "group_diver",
    subjectId: used.subjectId,
    endingBefore: used.expiresAt,
  });
}

/** The subject a live link of this purpose names, or null for a dead or forged one. */
export async function openGroupLink(
  db: DbExecutor,
  purpose: GroupPurpose,
  token: string,
): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const live = await openCapability(db, { purpose, token });
  return live?.subjectId ?? null;
}
