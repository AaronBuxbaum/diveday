import { z } from "zod";
import { emailSchema } from "@/lib/people/person-fields";
import { calendarDateSchema, localeSchema } from "./kind-fields";

/**
 * **A trip leader's group list's mail** (glossary, "Group list"). No shop:
 * the list belongs to its leader, so these go as plain DiveDay through
 * `notify()`, one attempt, never the shop-keyed retry queue. Each event
 * carries one link and the words that frame it; nothing a diver typed rides
 * in mail to anyone but that diver, except the names the boat's list is for.
 *
 * - `leader_link`: the leader's own page, to the address they gave.
 * - `diver_link`: a diver's own answers, to the address they gave.
 * - `nudge`: the same link, from the leader, to a diver who is not ready.
 * - `boat_list`: the finished list, to the address the leader typed.
 */
const groupText = z.string().trim().min(1).max(120);
const groupBase = {
  kind: z.literal("group_list"),
  groupListId: z.uuid(),
  to: emailSchema,
  locale: localeSchema,
  groupName: groupText,
  leaderName: groupText,
  tripDate: calendarDateSchema,
  url: z.url().max(2_000),
};

export const groupListMailSchema = z.discriminatedUnion("event", [
  z.object({
    ...groupBase,
    event: z.literal("leader_link"),
    /** The shared diver link, so the leader can forward it straight from the email. */
    joinUrl: z.url().max(2_000),
  }),
  z.object({
    ...groupBase,
    event: z.enum(["diver_link", "nudge"]),
    diverId: z.uuid(),
    diverName: groupText,
    /** Which day's nudge this is, so one day sends one. */
    sentOn: calendarDateSchema,
  }),
  z.object({
    ...groupBase,
    event: z.literal("boat_list"),
    place: z.string().trim().min(1).max(200),
    divers: z.number().int().min(0),
    /** Which send this is: a second Send to the boat is a second email. */
    sentAt: z.date(),
  }),
]);
