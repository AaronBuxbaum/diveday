import "@/test/harness";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cancelBooking, moveBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { interruptAtEveryStatement } from "@/test/interrupt-walk";
import {
  type BoatAtSea,
  boatAtSea,
  diverOnTheCount,
  type SavedCopy,
  saveCopy,
  sendTap,
  storedCounts,
  tapLive,
  type Word,
} from "@/test/offline-phone";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { raceShop } from "@/test/postgres-shop";
import { insertStaff } from "@/test/rows";

beforeAll(() => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1"));
afterAll(() => vi.unstubAllEnvs());

type World = { boat: BoatAtSea; copy: SavedCopy; ids: Record<"mine" | "theirs", string> };
type Door = (db: AppDb, world: World) => Promise<unknown>;

const worldWith =
  (countedAtTheDock: boolean) =>
  async (db: AppDb): Promise<World> => {
    const shop = await raceShop(db);
    const owner = await insertStaff(db, shop.id, ["owner"]);
    const boat = await boatAtSea(db, shop, owner.id, { countedAtTheDock });
    const copy = await saveCopy(db, boat);
    return { boat, copy, ids: { mine: randomUUID(), theirs: randomUUID() } };
  };

const phone =
  (whose: keyof World["ids"], word: Word): Door =>
  (db, { boat, copy, ids }) =>
    sendTap(db, boat, copy, { id: ids[whose], word, observed: [] });
const live =
  (word: Word): Door =>
  (db, { boat }) =>
    tapLive(db, boat, word, []);

const MOVE = "the desk moves the seat";
const DOORS: Record<string, Door> = {
  "the phone sends Back": phone("mine", "back"),
  "the phone sends Not back": phone("mine", "not back"),
  "another phone sends Not back": phone("theirs", "not back"),
  "a live screen says Back": live("back"),
  "a live screen says Not back": live("not back"),
  [MOVE]: (db, { boat }) =>
    moveBooking(db, {
      shopId: boat.shop.id,
      fromTripId: boat.tripId,
      toTripId: boat.otherTripId,
      bookingId: boat.bookingId,
    }),
  "the desk removes the diver": (db, { boat }) => cancelBooking(db, boat.shop.id, boat.bookingId),
};

const saysOk = (answer: unknown) =>
  typeof answer === "object" && answer !== null && "ok" in answer && answer.ok === true;

async function promiseBroken(db: AppDb, { boat, ids }: World, sent: [string, unknown][]) {
  const stored = await storedCounts(db, boat);
  const say = (what: string) => `${what}: ${JSON.stringify({ sent, stored })}`;
  for (const [whose, id] of Object.entries(ids)) {
    const kept = stored.filter((row) => row.id === `client:${id}`).length;
    const answered = sent.filter(([name]) => (whose === "theirs") === name.startsWith("another"));
    const applied = answered.some(([name, answer]) => name.includes("phone") && saysOk(answer));
    if (kept !== (applied ? 1 : 0))
      return say(`${whose} tap was answered ${applied}, kept ${kept}`);
  }
  const unseen = stored.findIndex((row, at) => row.source === "offline" && at > 0);
  if (unseen > 0) return say("a phone's tap landed on top of a count it had not seen");
  const count = await diverOnTheCount(db, boat);
  if (!count) {
    const takenOffByTheDesk = sent.some(
      ([name, answer]) => name.includes("desk") && saysOk(answer),
    );
    return takenOffByTheDesk && stored.length === 0 ? null : say("a counted diver left the count");
  }
  if (stored.some((row) => row.word === "not back") && count.readsBack)
    return say("someone said Not back and the count reads Back");
  if (new Set(stored.map((row) => row.word)).size > 1 && !count.conflict)
    return say("two crew disagree and the count does not say so");
  return null;
}

async function walkPairs(pairs: [string, string][], countedAtTheDock: boolean) {
  const pg = await postgresTestDb();
  const broken: string[] = [];
  const answered = new Set<string>();
  let waited = 0;
  for (const [name, other] of pairs) {
    const walk = await interruptAtEveryStatement(pg, {
      makeWorld: worldWith(countedAtTheDock),
      paused: DOORS[name],
      meanwhile: [DOORS[other]],
      check: (db, world, answers) => {
        const sent: [string, unknown][] = [
          [name, answers.paused],
          [other, answers.meanwhile[0]],
        ];
        for (const [door, answer] of sent) if (saysOk(answer)) answered.add(door);
        return promiseBroken(db, world, sent);
      },
    });
    broken.push(...walk.broken.map((line) => `${name} / ${other}, ${line}`));
    waited += walk.waited;
  }
  return { broken, waited, answered };
}

const NAMES = Object.keys(DOORS);

describePostgres("an offline roll call meeting live taps, stopped at every statement", () => {
  it.each(NAMES)("%s, about a diver counted aboard", async (name) => {
    const walk = await walkPairs(
      NAMES.map((other) => [name, other]),
      true,
    );
    expect(walk.broken).toEqual([]);
    expect(walk.waited).toBeGreaterThan(0);
    expect([...walk.answered].filter((door) => door.includes("desk"))).toEqual([]);
  });

  it("moves a diver nobody has counted, or counts them, never both", async () => {
    const taps = NAMES.filter((name) => name !== MOVE);
    const walk = await walkPairs(
      taps.flatMap((tap): [string, string][] => [
        [MOVE, tap],
        [tap, MOVE],
      ]),
      false,
    );
    expect(walk.broken).toEqual([]);
    expect(walk.answered).toContain(MOVE);
    expect(walk.answered).toContain("the phone sends Not back");
  });
});
