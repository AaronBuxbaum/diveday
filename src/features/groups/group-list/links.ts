import { mintCapability, openCapability } from "@/db/accounts/capabilities";
import type { DbExecutor } from "@/db/client";
import type { GroupList } from "@/db/schema";
import { authSecret } from "@/lib/accounts/auth-secret";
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

/** The end of the trip day, plus `days`, in the trip's own zone. */
export function groupLinkExpiry(
  list: Pick<GroupList, "tripDate" | "timeZone">,
  purpose: GroupPurpose,
): Date {
  const midnight = parseWallTime(list.tripDate, "00:00");
  if (!midnight) throw new Error("a group list's trip date is not a date");
  return wallTimeToUtc(addCalendarDays(midnight, DAYS_AFTER_TRIP[purpose] + 1), list.timeZone);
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
