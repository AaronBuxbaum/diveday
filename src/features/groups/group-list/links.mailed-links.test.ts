import { afterEach, describe, expect, it, vi } from "vitest";
import type { Notification } from "@/lib/messages/notifications";
import { toEmail } from "@/lib/people/email";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { joinAsDiver, nudgeDivers, readDiverAnswers, recordDiverAnswers, startGroupList } from ".";
import { groupJoinToken, mintGroupLink } from "./links";
import type { GroupDiverAnswerInput } from "./store";

const ctx = fileScopedShopContext();

const mailed = vi.hoisted((): { to: string; url: string }[] => []);
vi.mock("@/lib/messages/notifications", async (original) => ({
  ...(await original<typeof import("@/lib/messages/notifications")>()),
  notify: async (mail: Notification) => {
    if (mail.kind === "group_list" && "url" in mail) mailed.push({ to: mail.to, url: mail.url });
    return { status: "sent" };
  },
}));

const ANA = "ana@example.com";
const inbox = () =>
  mailed
    .filter((mail) => mail.to === ANA)
    .map((mail) => new URL(mail.url).pathname.split("/").at(-1) ?? "");

const ANSWERS: GroupDiverAnswerInput = {
  fullName: "Ana Ruiz",
  cardAgency: "padi",
  cardLevel: "advanced_open_water",
  cardNumber: "1803A2291",
  nitrox: true,
  lastDiveMonth: "2026-01-01",
  rents: [],
  bcdSize: null,
  wetsuitSize: null,
  bootSize: null,
  finSize: null,
  weightPreference: null,
  emergencyName: "Luis Ruiz",
  emergencyPhone: "+1 305 555 0142",
};

async function joinedNudgedAndAnswered(tripInDays: number) {
  const { db } = ctx;
  mailed.length = 0;
  const { list } = await startGroupList(db, {
    name: "Reef Rats",
    leaderName: "Maya Chen",
    leaderEmail: toEmail("maya@example.com"),
    locale: "en-US",
    tripDate: new Date(nowMs() + tripInDays * DAY_MS).toISOString().slice(0, 10),
    timeZone: "America/New_York",
    place: "Key Largo",
    boatName: null,
  });
  const leader = await mintGroupLink(db, { purpose: "group_leader", list, subjectId: list.id });
  const joined = await joinAsDiver(db, {
    token: groupJoinToken(list.id),
    fullName: "Ana Ruiz",
    email: toEmail(ANA),
    locale: "en-US",
  });
  if (!joined?.diverToken) throw new Error("join refused");
  await joined.send();
  const aWeekLater = new Date(nowMs() + 7 * DAY_MS).toISOString();
  vi.stubEnv("DIVEDAY_CLOCK", aWeekLater);
  const nudge = await nudgeDivers(db, leader);
  await nudge?.send();
  const [first, second] = inbox();
  if (!first || !second) throw new Error("expected two mailed links");
  expect(await recordDiverAnswers(db, second, ANSWERS)).not.toBeNull();
  return { db, handed: joined.diverToken, first, second };
}

afterEach(() => vi.unstubAllEnvs());

describe("a diver with two mailed links who answers through the newer one", () => {
  it.each([60, 500])("keeps the older mailed link, trip %i days out", async (days) => {
    const { db, handed, first, second } = await joinedNudgedAndAnswered(days);
    expect(await readDiverAnswers(db, handed)).toBeNull();
    expect(await readDiverAnswers(db, second)).not.toBeNull();
    expect(await readDiverAnswers(db, first)).not.toBeNull();
  });
});
