import { describe, expect, it, vi } from "vitest";
import type { Notification } from "@/lib/messages/notifications";
import { type Email, toEmail } from "@/lib/people/email";
import { fileScopedShopContext } from "@/test/db";
import {
  addDiversAsLeader,
  deleteListAsLeader,
  joinAsDiver,
  nudgeDivers,
  readBoatList,
  readDiverAnswers,
  readJoinPage,
  readLeaderPage,
  recordDiverAnswers,
  sendListToBoat,
  startGroupList,
} from ".";
import { mintGroupLink } from "./links";
import { GROUP_LIST_MAX_DIVERS, type GroupDiverAnswerInput } from "./store";

/**
 * The group list's door, through the same calls its pages make: a leader
 * starts it, divers join by the shared link, the leader nudges and sends it
 * to the boat. Mail is returned, never sent, so nothing here leaves the test.
 */
const ctx = fileScopedShopContext();

// The mail provider is the edge: what would have been mailed is kept here.
const mailed = vi.hoisted((): { to: string; url: string }[] => []);
vi.mock("@/lib/messages/notifications", async (original) => ({
  ...(await original<typeof import("@/lib/messages/notifications")>()),
  notify: async (mail: Notification) => {
    if (mail.kind === "group_list" && "url" in mail) mailed.push({ to: mail.to, url: mail.url });
    return { status: "sent" };
  },
}));

const inboxLink = (to: string) =>
  new URL(mailed.findLast((mail) => mail.to === to)?.url ?? "https://none.example/x").pathname
    .split("/")
    .at(-1) ?? "";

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

async function started(leaderEmail: Email) {
  const { db } = ctx;
  const { list } = await startGroupList(db, {
    name: "Reef Rats",
    leaderName: "Maya Chen",
    leaderEmail,
    locale: "en-US",
    tripDate: "2099-03-06",
    timeZone: "America/New_York",
    place: "Key Largo",
    boatName: null,
  });
  const leader = await mintGroupLink(db, { purpose: "group_leader", list, subjectId: list.id });
  const page = await readLeaderPage(db, leader);
  if (!page) throw new Error("leader page missing");
  const join = new URL(page.joinUrl).pathname.split("/").at(-1) ?? "";
  return { list, leader, join };
}

describe("a group list", () => {
  it("counts a diver ready only once every answer the boat needs is in", async () => {
    const { db } = ctx;
    const { leader, join } = await started(toEmail("maya.ready@example.com"));
    expect(await readJoinPage(db, join)).not.toBeNull();

    const ana = await joinAsDiver(db, {
      token: join,
      fullName: "Ana Ruiz",
      email: toEmail("Ana@Example.com"),
      locale: "en-US",
    });
    const ben = await joinAsDiver(db, {
      token: join,
      fullName: "Ben Okafor",
      email: toEmail("ben@example.com"),
      locale: "en-US",
    });
    if (!ana?.diverToken || !ben?.diverToken) throw new Error("join refused");
    await recordDiverAnswers(db, ana.diverToken, { ...ANSWERS, rents: [] });
    await recordDiverAnswers(db, ben.diverToken, {
      ...ANSWERS,
      fullName: "Ben Okafor",
      emergencyName: null,
      emergencyPhone: null,
    });

    const page = await readLeaderPage(db, leader);
    expect(page?.summary).toMatchObject({ total: 2, ready: 1 });
    expect(page?.divers.map((diver) => [diver.fullName, diver.status, diver.gaps])).toEqual([
      ["Ana Ruiz", "ready", []],
      ["Ben Okafor", "halfway", ["emergency"]],
    ]);
  });

  it("opens an address that already has answers only from that diver's inbox", async () => {
    const { db } = ctx;
    const { join } = await started(toEmail("maya.inbox@example.com"));
    const first = await joinAsDiver(db, {
      token: join,
      fullName: "Ana Ruiz",
      email: toEmail("ana@example.com"),
      locale: "en-US",
    });
    if (!first?.diverToken) throw new Error("join refused");
    await recordDiverAnswers(db, first.diverToken, { ...ANSWERS, rents: [] });

    const again = await joinAsDiver(db, {
      token: join,
      fullName: "Someone Else",
      email: toEmail("ana@example.com"),
      locale: "en-US",
    });
    expect(again).toMatchObject({ outcome: "answered", diverToken: null });
    const answers = await readDiverAnswers(db, first.diverToken);
    expect(answers?.diver.fullName).toBe("Ana Ruiz");
  });

  it("nudges each diver who is not ready at most once a day", async () => {
    const { db } = ctx;
    const { leader } = await started(toEmail("maya.nudge@example.com"));
    await addDiversAsLeader(db, leader, "Ana Ruiz, ana@example.com\nBen Okafor <ben@example.com>");
    expect((await nudgeDivers(db, leader))?.nudged).toBe(2);
    expect((await nudgeDivers(db, leader))?.nudged).toBe(0);
    expect((await readLeaderPage(db, leader))?.nudgeable).toBe(0);
  });

  it("gives the boat every diver, and a deleted list opens nothing", async () => {
    const { db } = ctx;
    const { list, leader, join } = await started(toEmail("maya.boat@example.com"));
    await addDiversAsLeader(db, leader, "Ana Ruiz, ana@example.com");
    expect(await sendListToBoat(db, leader, toEmail("Trips@BlueHeron.example.com"))).not.toBeNull();
    const boat = await mintGroupLink(db, { purpose: "group_boat", list, subjectId: list.id });
    const sheet = await readBoatList(db, boat);
    expect(sheet?.divers.map((diver) => diver.fullName)).toEqual(["Ana Ruiz"]);
    expect(sheet?.list.boatEmail).toBe("trips@blueheron.example.com");

    await deleteListAsLeader(db, leader);
    expect(await readLeaderPage(db, leader)).toBeNull();
    expect(await readJoinPage(db, join)).toBeNull();
    expect(await readBoatList(db, boat)).toBeNull();
  });

  it("takes a claimed address's earlier link back from whoever held it", async () => {
    const { db } = ctx;
    const { leader, join } = await started(toEmail("maya.claim@example.com"));
    await addDiversAsLeader(db, leader, "Ana Ruiz, ana@example.com");
    const early = await joinAsDiver(db, {
      token: join,
      fullName: "Not Ana",
      email: toEmail("ana@example.com"),
      locale: "en-US",
    });
    const real = await joinAsDiver(db, {
      token: join,
      fullName: "Ana Ruiz",
      email: toEmail("ana@example.com"),
      locale: "en-US",
    });
    if (!early?.diverToken || !real?.diverToken) throw new Error("join refused");
    expect(await readDiverAnswers(db, early.diverToken)).toBeNull();
    expect(await readDiverAnswers(db, real.diverToken)).not.toBeNull();
  });

  it("closes the link handed to whoever typed a diver's address once that diver answers from their inbox", async () => {
    const { db } = ctx;
    const { leader, join } = await started(toEmail("maya.inbox-wins@example.com"));
    await addDiversAsLeader(db, leader, "Ana Ruiz, ana.inbox@example.com");
    // Someone else on the trip types Ana's address into the shared link first.
    const early = await joinAsDiver(db, {
      token: join,
      fullName: "Not Ana",
      email: toEmail("ana.inbox@example.com"),
      locale: "en-US",
    });
    if (!early?.diverToken) throw new Error("join refused");
    await early.send();
    const fromInbox = inboxLink("ana.inbox@example.com");

    // Ana opens the link in her mail and answers.
    expect(await recordDiverAnswers(db, fromInbox, ANSWERS)).not.toBeNull();

    expect(await readDiverAnswers(db, early.diverToken)).toBeNull();
    expect((await readDiverAnswers(db, fromInbox))?.diver.cardNumber).toBe(ANSWERS.cardNumber);
  });

  it("keeps a diver's mailed link working after they answer on the page they joined from", async () => {
    const { db } = ctx;
    const { join } = await started(toEmail("maya.same-sitting@example.com"));
    const joined = await joinAsDiver(db, {
      token: join,
      fullName: "Ana Ruiz",
      email: toEmail("ana.sitting@example.com"),
      locale: "en-US",
    });
    if (!joined?.diverToken) throw new Error("join refused");
    await joined.send();
    await recordDiverAnswers(db, joined.diverToken, ANSWERS);
    expect(await readDiverAnswers(db, joined.diverToken)).not.toBeNull();
    expect(await readDiverAnswers(db, inboxLink("ana.sitting@example.com"))).not.toBeNull();
  });

  it("takes nobody new past a boat's worth of divers", async () => {
    const { db } = ctx;
    const { leader, join } = await started(toEmail("maya.full@example.com"));
    const lines = Array.from(
      { length: GROUP_LIST_MAX_DIVERS + 5 },
      (_, n) => `Diver ${n}, diver${n}@example.com`,
    ).join("\n");
    expect((await addDiversAsLeader(db, leader, lines))?.added).toBe(GROUP_LIST_MAX_DIVERS);
    const late = await joinAsDiver(db, {
      token: join,
      fullName: "Late Comer",
      email: toEmail("late@example.com"),
      locale: "en-US",
    });
    expect(late?.outcome).toBe("full");
  });

  it("takes the list back from a boat address the leader corrected", async () => {
    const { db } = ctx;
    const { list, leader } = await started(toEmail("maya.resend@example.com"));
    await sendListToBoat(db, leader, toEmail("wrong@example.com"));
    const first = await mintGroupLink(db, { purpose: "group_boat", list, subjectId: list.id });
    await sendListToBoat(db, leader, toEmail("trips@example.com"));
    expect(await readBoatList(db, first)).toBeNull();
  });
});
