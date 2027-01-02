import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "@/db/client";
import { groupLists } from "@/db/schema/index";
import { groupJoinToken, groupLinkUrl, mintGroupLink } from "@/features/groups/group-list/links";
import {
  editGroupDiverAnswers,
  joinGroupList,
  readGroupList,
  recordBoatSend,
  recordGroupList,
} from "@/features/groups/group-list/store";
import { toEmail } from "@/lib/people/email";
import {
  calendarDateInTimezone,
  shiftCalendarDate,
  shiftCalendarDateMonths,
} from "@/lib/time/calendar-date";
import { FactRefused } from "./refusal";

const ZONE = "America/New_York";

async function join(db: AppDb, groupListId: string, fullName: string, email: string) {
  const joined = await joinGroupList(db, { groupListId, fullName, email: toEmail(email) });
  if (joined.outcome === "full") throw new FactRefused("group-list-full");
  return joined;
}

export const groupListSceneArgs = z
  .object({
    leaderEmail: z.string().trim().pipe(z.email()),
    daysOut: z.number().int().min(-60).max(60),
  })
  .strict();

/**
 * **A trip leader's group list, filled in** (`groupListScene`): three divers,
 * one Ready, one Halfway and one Not started, already sent to a boat, with
 * every link a test or a capture opens. Platform rows, no shop: the real
 * links only ever travel by email, which this fleet cannot read. `daysOut`
 * puts the trip in the past for the expired-link case.
 */
export async function buildAGroupListScene(
  db: AppDb,
  { leaderEmail, daysOut }: z.output<typeof groupListSceneArgs>,
  now: Date,
) {
  const list = await recordGroupList(db, {
    name: "Reef Rats",
    leaderName: "Maya Chen",
    leaderEmail: toEmail(leaderEmail),
    locale: "en-US",
    tripDate: shiftCalendarDate(calendarDateInTimezone(now, ZONE), daysOut),
    timeZone: ZONE,
    place: "Key Largo",
    boatName: "Blue Heron",
  });
  const ready = await join(db, list.id, "Ana Ruiz", "ana.ruiz@example.com");
  await editGroupDiverAnswers(db, ready.diverId, {
    fullName: "Ana Ruiz",
    cardAgency: "padi",
    cardLevel: "advanced_open_water",
    cardNumber: "1803A2291",
    nitrox: true,
    lastDiveMonth: shiftCalendarDateMonths(
      `${calendarDateInTimezone(now, ZONE).slice(0, 7)}-01`,
      -2,
    ),
    rents: ["bcd", "wetsuit"],
    bcdSize: "M",
    wetsuitSize: "S",
    bootSize: "US 7",
    finSize: null,
    weightPreference: null,
    emergencyName: "Luis Ruiz",
    emergencyPhone: "+1 305 555 0142",
  });
  const halfway = await join(db, list.id, "Ben Okafor", "ben.okafor@example.com");
  await editGroupDiverAnswers(db, halfway.diverId, {
    fullName: "Ben Okafor",
    cardAgency: "ssi",
    cardLevel: "open_water",
    cardNumber: "SSI-44821",
    nitrox: false,
    lastDiveMonth: "2024-06-01",
    rents: ["bcd", "regulator", "wetsuit"],
    bcdSize: "L",
    wetsuitSize: null,
    bootSize: null,
    finSize: null,
    weightPreference: null,
    emergencyName: null,
    emergencyPhone: null,
  });
  await join(db, list.id, "Chloe Park", "chloe.park@example.com");
  await recordBoatSend(db, { id: list.id, boatEmail: toEmail("trips@blueheron.example.com"), now });
  await mintGroupLink(db, {
    purpose: "group_join",
    list,
    subjectId: list.id,
    token: groupJoinToken(list.id),
  });
  return linksFor(db, list.id, halfway.diverId);
}

export const groupListLinksArgs = z
  .object({ leaderEmail: z.string().trim().pipe(z.email()) })
  .strict();

/** **Fresh links to the newest live list a leader started** (`groupListLinks`), for a flow begun in the browser. */
export async function mintGroupListLinks(
  db: AppDb,
  { leaderEmail }: z.output<typeof groupListLinksArgs>,
) {
  const [row] = await db
    .select({ id: groupLists.id })
    .from(groupLists)
    .where(and(eq(groupLists.leaderEmail, toEmail(leaderEmail)), isNull(groupLists.deletedAt)))
    .orderBy(desc(groupLists.createdAt))
    .limit(1);
  if (!row) throw new FactRefused("no-group-list", 404);
  return linksFor(db, row.id, null);
}

async function linksFor(db: AppDb, listId: string, diverId: string | null) {
  const list = await readGroupList(db, listId);
  if (!list) throw new FactRefused("no-group-list", 404);
  const path = (url: string) => new URL(url).pathname;
  const leader = await mintGroupLink(db, { purpose: "group_leader", list, subjectId: list.id });
  const boat = await mintGroupLink(db, { purpose: "group_boat", list, subjectId: list.id });
  const diver = diverId
    ? await mintGroupLink(db, { purpose: "group_diver", list, subjectId: diverId })
    : null;
  return {
    leaderPath: path(groupLinkUrl("group_leader", leader)),
    joinPath: path(groupLinkUrl("group_join", groupJoinToken(list.id))),
    boatPath: path(groupLinkUrl("group_boat", boat)),
    diverPath: diver ? path(groupLinkUrl("group_diver", diver)) : null,
  };
}
