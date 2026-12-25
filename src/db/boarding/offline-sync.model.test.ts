import "@/test/harness";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { clientRollCallEvidenceId } from "@/lib/boarding/roll-call-causality";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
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
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

vi.mock("@/lib/platform/log", () => ({ log: vi.fn() }));
beforeAll(() => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1"));
afterAll(() => vi.unstubAllEnvs());

const ctx = fileScopedShopContext();

type Statement = { name: string; word: Word; saw: string[] };
type QueuedTap = Statement & { copy: number; sent: "no" | "applied" | "review" };
type State = {
  stored: Statement[];
  copies: string[][];
  phone: QueuedTap[];
  screen: string[];
};
type Real = { ids: Record<string, string>; copies: SavedCopy[] };
type Step =
  | { kind: "tap live" | "tap the open screen" | "tap the phone"; word: Word }
  | { kind: "save the boat again" }
  | { kind: "send"; name: string };

const reachesTheShop = ({ kind }: Step) =>
  kind !== "tap the phone" && kind !== "save the boat again";

const TAPS = 2;
const LIVE_TAPS = 2;
const WORDS = ["back", "not back"] as const;
const tapId = (name: string) => `00000000-0000-4000-8000-0000000000a${name.slice(-1)}`;

function standing(stored: readonly Statement[]): Statement[] {
  const answered = new Set<string>();
  for (const statement of stored) {
    const seen = stored.filter((other) => statement.saw.includes(other.name));
    if (new Set(seen.map((other) => other.word)).size === 1)
      for (const other of seen) answered.add(other.name);
  }
  return stored.filter((statement) => !answered.has(statement.name));
}
const names = (statements: readonly Statement[]) => statements.map(({ name }) => name).sort();

function whatThePhoneSaw(state: State): string[] {
  const copy = state.copies.length - 1;
  const mine = state.phone.filter((tap) => tap.copy === copy).at(-1);
  return mine ? [mine.name] : (state.copies.at(-1) ?? []);
}

function stepsFrom(state: State): Step[] {
  const live = state.stored.filter(({ name }) => name.startsWith("live")).length;
  return [
    ...(live < LIVE_TAPS
      ? WORDS.flatMap((word): Step[] => [
          { kind: "tap live", word },
          { kind: "tap the open screen", word },
        ])
      : []),
    ...(state.phone.length < TAPS
      ? WORDS.map((word): Step => ({ kind: "tap the phone", word }))
      : []),
    ...(state.copies.length < 2 && state.stored.length > 0
      ? [{ kind: "save the boat again" } as const]
      : []),
    ...state.phone.map((tap): Step => ({ kind: "send", name: tap.name })),
  ];
}

async function take(inside: AppDb, boat: BoatAtSea, state: State, real: Real, step: Step) {
  const idsOf = (seen: readonly string[]) => seen.map((name) => real.ids[name] ?? "");
  const trail = JSON.stringify({ state, step });
  if (step.kind === "tap the phone") {
    const name = `phone ${state.phone.length + 1}`;
    const tap = {
      name,
      word: step.word,
      saw: whatThePhoneSaw(state),
      copy: state.copies.length - 1,
      sent: "no" as const,
    };
    const ids = { ...real.ids, [name]: clientRollCallEvidenceId(tapId(name)) };
    return { state: { ...state, phone: [...state.phone, tap] }, real: { ...real, ids } };
  }
  if (step.kind === "save the boat again") {
    const copy = await saveCopy(inside, boat);
    const seen = names(standing(state.stored));
    return {
      state: { ...state, copies: [...state.copies, seen] },
      real: { ...real, copies: [...real.copies, copy] },
    };
  }
  if (step.kind !== "send") {
    const saw = step.kind === "tap live" ? names(standing(state.stored)) : state.screen;
    const outcome = await tapLive(inside, boat, step.word, idsOf(saw));
    expect(outcome.ok, trail).toBe(true);
    const name = `live ${state.stored.filter((one) => one.name.startsWith("live")).length + 1}`;
    const id = outcome.ok ? `server:${outcome.eventId}` : "";
    return {
      state: { ...state, stored: [...state.stored, { name, word: step.word, saw }] },
      real: { ...real, ids: { ...real.ids, [name]: id } },
    };
  }
  const tap = state.phone.find(({ name }) => name === step.name);
  const copy = tap && real.copies[tap.copy];
  if (!tap || !copy) throw new Error(`no such tap: ${trail}`);
  const outcome = await sendTap(inside, boat, copy, {
    id: tapId(tap.name),
    word: tap.word,
    observed: idsOf(tap.saw),
  });
  const already = state.stored.some(({ name }) => name === tap.name);
  const sawEverything =
    JSON.stringify(names(standing(state.stored))) === JSON.stringify([...tap.saw].sort());
  expect(
    outcome.ok ? (outcome.duplicate ? "already here" : "applied") : outcome.reason,
    trail,
  ).toBe(already ? "already here" : sawEverything ? "applied" : "review_required");
  const sent = outcome.ok ? "applied" : "review";
  const { name, word, saw } = tap;
  return {
    state: {
      ...state,
      phone: state.phone.map((one) => (one.name === name ? { ...one, sent } : one)),
      stored: already || !outcome.ok ? state.stored : [...state.stored, { name, word, saw }],
    } satisfies State,
    real,
  };
}

async function expectTheCountTellsTheTruth(inside: AppDb, boat: BoatAtSea, state: State, r: Real) {
  const trail = JSON.stringify(state);
  const kept = await storedCounts(inside, boat);
  expect(kept.map(({ id }) => id).sort(), trail).toEqual(
    state.stored.map(({ name }) => r.ids[name]).sort(),
  );
  for (const tap of state.phone)
    expect(tap.sent === "applied", trail).toBe(kept.some(({ id }) => id === r.ids[tap.name]));
  const words = new Set(standing(state.stored).map(({ word }) => word));
  const count = await diverOnTheCount(inside, boat);
  expect(count?.readsBack, trail).toBe(words.has("back") && !words.has("not back"));
  expect(count?.conflict, trail).toBe(words.size > 1);
}

describe("a phone's saved roll call reaching the shop in every order", () => {
  it("keeps every tap once, or hands it back, and never hides a Not back", async () => {
    const { db, shop } = ctx;
    const boat = await boatAtSea(
      db,
      shop,
      await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
    );
    const walked = await walkEveryState<State, Step, Real>({
      db,
      start: { stored: [], copies: [[]], phone: [], screen: [] },
      startReal: { ids: {}, copies: [await saveCopy(db, boat)] },
      steps: stepsFrom,
      maxDepth: 5,
      take: async (inside, { state, real }, step) => {
        const next = await take(inside, boat, state, real, step);
        if (reachesTheShop(step))
          await expectTheCountTellsTheTruth(inside, boat, next.state, next.real);
        return { accepted: true, ...next };
      },
    });
    expect(walked).toMatchInlineSnapshot(`
      {
        "refused": 0,
        "states": 999,
        "steps": 1632,
      }
    `);
  }, 180_000);
});
