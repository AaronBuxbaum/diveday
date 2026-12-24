import { revokeSubjectCapabilities } from "@/db/accounts/capabilities";
import type { DbExecutor } from "@/db/client";
import type { GroupList, GroupListDiver } from "@/db/schema";
import {
  type GroupDiverGap,
  type GroupDiverStatus,
  groupDiverGaps,
  groupDiverStatus,
  groupListSummary,
} from "@/features/groups/diver-status";
import type { DiverLocale } from "@/i18n/settings";
import { type Notification, notify } from "@/lib/messages/notifications";
import { type Email, toEmail } from "@/lib/people/email";
import { log } from "@/lib/platform/log";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  closeLesserDiverLinks,
  groupJoinToken,
  groupLinkUrl,
  mintGroupLink,
  mintJoinedDiverLinks,
  openGroupLink,
} from "./links";
import {
  deleteGroupDiver,
  deleteGroupList,
  editGroupDiverAnswers,
  type GroupDiverAnswerInput,
  type GroupListInput,
  joinGroupList,
  markGroupDiversNudged,
  readGroupDiver,
  readGroupDivers,
  readGroupList,
  recordBoatSend,
  recordGroupList,
  recordLeaderDivers,
} from "./store";

/**
 * **A trip leader's group list** (glossary, "Group list"): the door every
 * group page and action goes through. The leader holds one emailed link, the
 * divers one shared link and each their own, the boat one read-only link.
 * Every reader here starts from a live link and reads only what that link
 * opens: the shared link opens no diver's answers, a diver's link opens only
 * theirs, and the boat's link opens the list and nothing it can change.
 */

/** One email, one attempt. A failure is logged and never stops the page. */
async function send(mail: Extract<Notification, { kind: "group_list" }>) {
  try {
    await notify(mail);
  } catch {
    log("group_list.mail_failed", "warn", { groupListId: mail.groupListId, event: mail.event });
  }
}

const mailBase = (list: GroupList, locale: DiverLocale) => ({
  kind: "group_list" as const,
  groupListId: list.id,
  locale,
  groupName: list.name,
  leaderName: list.leaderName,
  tripDate: list.tripDate,
});

/**
 * Makes the list and both its standing links, and returns the leader's
 * email to send. The shared link's row is minted here so the leader's page
 * only ever derives it.
 */
export async function startGroupList(db: DbExecutor, input: GroupListInput) {
  const list = await recordGroupList(db, input);
  const leaderToken = await mintGroupLink(db, {
    purpose: "group_leader",
    list,
    subjectId: list.id,
  });
  await mintGroupLink(db, {
    purpose: "group_join",
    list,
    subjectId: list.id,
    token: groupJoinToken(list.id),
  });
  const locale = list.locale;
  return {
    list,
    sendLeaderMail: () =>
      send({
        ...mailBase(list, locale),
        event: "leader_link",
        to: list.leaderEmail,
        url: groupLinkUrl("group_leader", leaderToken),
        joinUrl: groupLinkUrl("group_join", groupJoinToken(list.id)),
      }),
  };
}

type LeaderDiverRow = {
  id: string;
  fullName: string;
  email: string;
  status: GroupDiverStatus;
  gaps: GroupDiverGap[];
  nudgedToday: boolean;
};

function today(list: GroupList, now: Date) {
  return calendarDateInTimezone(now, list.timeZone);
}

function nudgedToday(list: GroupList, diver: GroupListDiver, now: Date) {
  return diver.nudgedAt !== null && today(list, diver.nudgedAt) === today(list, now);
}

async function leaderList(db: DbExecutor, token: string) {
  const id = await openGroupLink(db, "group_leader", token);
  return id ? readGroupList(db, id) : null;
}

/** The leader's page: every diver with one word, the count, the shared link. */
export async function readLeaderPage(db: DbExecutor, token: string) {
  const list = await leaderList(db, token);
  if (!list) return null;
  const now = nowDate();
  const divers = await readGroupDivers(db, list.id);
  const rows: LeaderDiverRow[] = divers.map((diver) => ({
    id: diver.id,
    fullName: diver.fullName,
    email: diver.email,
    status: groupDiverStatus(diver),
    gaps: groupDiverGaps(diver),
    nudgedToday: nudgedToday(list, diver, now),
  }));
  return {
    list,
    divers: rows,
    summary: groupListSummary(divers, list.tripDate),
    joinUrl: groupLinkUrl("group_join", groupJoinToken(list.id)),
    nudgeable: rows.filter((row) => row.status !== "ready" && !row.nudgedToday).length,
  };
}

/** Lines of "Name, email" or "Name <email>"; a line with no address is skipped. */
function parseDiverLines(text: string): { fullName: string; email: Email }[] {
  const divers: { fullName: string; email: Email }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const email = /[^\s<>,;]+@[^\s<>,;]+\.[^\s<>,;]+/.exec(line)?.[0];
    if (!email) continue;
    const fullName = line
      .replace(email, "")
      .replace(/[<>,;]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    divers.push({
      fullName: (fullName || email.split("@")[0] || email).slice(0, 120),
      email: toEmail(email),
    });
  }
  return divers;
}

export async function addDiversAsLeader(db: DbExecutor, token: string, text: string) {
  const list = await leaderList(db, token);
  if (!list) return null;
  const added = await recordLeaderDivers(db, list.id, parseDiverLines(text));
  return { added: added.length };
}

export async function removeDiverAsLeader(db: DbExecutor, token: string, diverId: string) {
  const list = await leaderList(db, token);
  if (!list) return null;
  await deleteGroupDiver(db, { groupListId: list.id, diverId });
  return { removed: true };
}

/**
 * One email to each diver who is not ready and was not nudged today, in the
 * leader's language, carrying that diver's own link.
 */
export async function nudgeDivers(db: DbExecutor, token: string) {
  const list = await leaderList(db, token);
  if (!list) return null;
  const now = nowDate();
  const due = (await readGroupDivers(db, list.id)).filter(
    (diver) => groupDiverStatus(diver) !== "ready" && !nudgedToday(list, diver, now),
  );
  await markGroupDiversNudged(
    db,
    due.map((diver) => diver.id),
    now,
  );
  const mails: Extract<Notification, { kind: "group_list" }>[] = [];
  for (const diver of due) {
    const diverToken = await mintGroupLink(db, {
      purpose: "group_diver",
      list,
      subjectId: diver.id,
    });
    mails.push({
      ...mailBase(list, list.locale),
      event: "nudge" as const,
      to: diver.email,
      diverId: diver.id,
      diverName: diver.fullName,
      sentOn: today(list, now),
      url: groupLinkUrl("group_diver", diverToken),
    });
  }
  return {
    nudged: due.length,
    send: async () => {
      for (const mail of mails) await send(mail);
    },
  };
}

export async function sendListToBoat(db: DbExecutor, token: string, boatEmail: Email) {
  const list = await leaderList(db, token);
  if (!list) return null;
  const now = nowDate();
  if (list.boatEmail && list.boatEmail !== boatEmail) {
    // A list resent to a corrected address takes it back from the first one.
    await revokeSubjectCapabilities(db, { purpose: "group_boat", subjectId: list.id, now });
  }
  const boatToken = await mintGroupLink(db, { purpose: "group_boat", list, subjectId: list.id });
  await recordBoatSend(db, { id: list.id, boatEmail, now });
  const divers = await readGroupDivers(db, list.id);
  const mail = {
    ...mailBase(list, list.locale),
    event: "boat_list" as const,
    to: boatEmail,
    place: list.place,
    divers: divers.length,
    sentAt: now,
    url: groupLinkUrl("group_boat", boatToken),
  };
  return { send: () => send(mail) };
}

export async function deleteListAsLeader(db: DbExecutor, token: string) {
  const list = await leaderList(db, token);
  if (!list) return null;
  await deleteGroupList(db, list.id);
  return { deleted: true };
}

/** What the shared link shows: the trip, never anybody on it. */
export async function readJoinPage(db: DbExecutor, token: string) {
  const id = await openGroupLink(db, "group_join", token);
  const list = id ? await readGroupList(db, id) : null;
  return list ? { list } : null;
}

/**
 * A diver gave their name and address on the shared link. They get their own
 * link by email either way; the page goes on to their answers unless the
 * address already has answers saved, which only the emailed link opens.
 */
export async function joinAsDiver(
  db: DbExecutor,
  input: { token: string; fullName: string; email: Email; locale: DiverLocale },
) {
  const page = await readJoinPage(db, input.token);
  if (!page) return null;
  const { list } = page;
  const joined = await joinGroupList(db, {
    groupListId: list.id,
    fullName: input.fullName,
    email: input.email,
  });
  if (joined.outcome === "full")
    return { outcome: "full" as const, diverToken: null, send: async () => {} };
  if (joined.outcome === "claimed") {
    // Whoever holds a link minted before this claim is not this diver.
    await revokeSubjectCapabilities(db, { purpose: "group_diver", subjectId: joined.diverId });
  }
  // An address with answers is opened from its inbox only; otherwise the page
  // that typed it is handed a lesser link than the one mailed.
  const links =
    joined.outcome === "answered"
      ? {
          mailed: await mintGroupLink(db, {
            purpose: "group_diver",
            list,
            subjectId: joined.diverId,
          }),
          handed: null,
        }
      : await mintJoinedDiverLinks(db, { list, diverId: joined.diverId, now: nowDate() });
  const found = await readGroupDiver(db, joined.diverId);
  const mail = {
    ...mailBase(list, input.locale),
    event: "diver_link" as const,
    to: input.email,
    diverId: joined.diverId,
    diverName: found?.diver.fullName ?? input.fullName,
    sentOn: today(list, nowDate()),
    url: groupLinkUrl("group_diver", links.mailed),
  };
  return {
    outcome: joined.outcome,
    diverToken: links.handed,
    send: () => send(mail),
  };
}

async function diverOf(db: DbExecutor, token: string) {
  const id = await openGroupLink(db, "group_diver", token);
  return id ? readGroupDiver(db, id) : null;
}

/** A diver's own answers, behind their own link. */
export async function readDiverAnswers(db: DbExecutor, token: string) {
  const found = await diverOf(db, token);
  if (!found) return null;
  return { ...found, status: groupDiverStatus(found.diver), gaps: groupDiverGaps(found.diver) };
}

export async function recordDiverAnswers(
  db: DbExecutor,
  token: string,
  answers: GroupDiverAnswerInput,
) {
  const found = await diverOf(db, token);
  if (!found) return null;
  await editGroupDiverAnswers(db, found.diver.id, answers);
  await closeLesserDiverLinks(db, token);
  const after = await readGroupDiver(db, found.diver.id);
  return { status: after ? groupDiverStatus(after.diver) : ("not_started" as const) };
}

/** The boat's list: the trip, the figures, every diver with what the boat asks. */
export async function readBoatList(db: DbExecutor, token: string) {
  const id = await openGroupLink(db, "group_boat", token);
  const list = id ? await readGroupList(db, id) : null;
  if (!list) return null;
  const divers = await readGroupDivers(db, list.id);
  return {
    list,
    summary: groupListSummary(divers, list.tripDate),
    divers: divers.map((diver) => ({ ...diver, status: groupDiverStatus(diver) })),
  };
}

export type BoatList = NonNullable<Awaited<ReturnType<typeof readBoatList>>>;
