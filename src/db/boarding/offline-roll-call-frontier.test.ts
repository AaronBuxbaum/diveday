import { expect, it } from "vitest";
import type { DbExecutor } from "@/db/client";
import {
  canonicalRollCallEvidenceId,
  clientRollCallEvidenceId,
} from "@/lib/boarding/roll-call-causality";
import { EMPTY_DB } from "@/test/sentinel-db";
import { offlineFrontierMatches, standingFrontier } from "./offline-roll-call-frontier";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const root = clientRollCallEvidenceId(uuid(1));
const input = {
  shopId: uuid(2),
  tripId: uuid(3),
  checkpoint: "departure" as const,
  meetingDay: 0,
  subject: { bookingId: uuid(4) },
  snapshotId: uuid(5),
  captured: [root],
};
function executor(rows: unknown[]): DbExecutor {
  const select = () => ({ from: () => ({ where: () => ({ limit: async () => rows }) }) });
  return new Proxy(EMPTY_DB, {
    get: (target, property) => (property === "select" ? select : Reflect.get(target, property)),
  });
}
function row(n: number, observed: string[]) {
  return {
    id: uuid(1000 + n),
    clientEventId: uuid(n),
    observedEvidenceIds: observed,
    captureContext: { offlineSnapshotId: input.snapshotId, offlineWitnessFrontier: [root] },
  };
}
it("checks converging same-copy ancestry once and reaches the signed baseline", async () => {
  const rows = [row(10, [root]), row(11, [root])];
  for (let n = 12; n < 52; n++)
    rows.push(
      row(n, [clientRollCallEvidenceId(uuid(n - 1)), clientRollCallEvidenceId(uuid(n - 2))]),
    );
  const last = clientRollCallEvidenceId(uuid(51));
  expect(
    await offlineFrontierMatches(executor(rows), { ...input, current: [last], observed: [last] }),
  ).toBe(true);
});
it("refuses a cyclic or disconnected ancestry", async () => {
  const first = clientRollCallEvidenceId(uuid(10));
  const second = clientRollCallEvidenceId(uuid(11));
  expect(
    await offlineFrontierMatches(executor([row(10, [second]), row(11, [first])]), {
      ...input,
      current: [first],
      observed: [first],
    }),
  ).toBe(false);
  expect(
    await offlineFrontierMatches(executor([row(10, [])]), {
      ...input,
      current: [first],
      observed: [first],
    }),
  ).toBe(false);
});

const client = (n: number) => clientRollCallEvidenceId(uuid(n));
const ask = (rows: unknown[], said: Partial<Parameters<typeof offlineFrontierMatches>[1]>) =>
  offlineFrontierMatches(executor(rows), { ...input, current: [], observed: [], ...said });

it("asks the device to have seen exactly what stands", async () => {
  expect(await ask([], { current: [root], observed: [root.toUpperCase()] })).toBe(true);
  expect(await ask([], { current: [root], observed: [] })).toBe(false);
  expect(await ask([], { current: [root], observed: [client(9)] })).toBe(false);
  expect(await ask([], { captured: [root, client(2)], current: [root], observed: [root] })).toBe(
    false,
  );
  const stands = { captured: [root], current: [root, client(10)] };
  expect(await ask([row(10, [root])], { ...stands, observed: [root, client(10)] })).toBe(true);
  expect(await ask([row(10, [root])], { ...stands, observed: [root, client(11)] })).toBe(false);
});

it("refuses a newer statement no device sent, even one that names the signed copy", async () => {
  const online = { ...row(10, [root]), clientEventId: null };
  const id = canonicalRollCallEvidenceId(online);
  expect(await ask([online], { current: [id], observed: [id] })).toBe(false);
  const both = [client(11), id];
  expect(await ask([online, row(11, [root])], { current: both, observed: both })).toBe(false);
});

it("refuses a descendant whose own copy started from something else", async () => {
  const drifted = {
    ...row(10, [root]),
    captureContext: { offlineSnapshotId: input.snapshotId, offlineWitnessFrontier: [client(2)] },
  };
  const said = { current: [client(10)], observed: [client(10)] };
  expect(await ask([row(10, [root])], said)).toBe(true);
  expect(await ask([drifted], said)).toBe(false);
  expect(await ask([{ ...drifted, captureContext: null }], said)).toBe(false);
});

it("needs every statement the copy signed to be reached or still standing", async () => {
  const signed = [root, client(2)];
  const newer = {
    ...row(10, [root]),
    captureContext: { offlineSnapshotId: input.snapshotId, offlineWitnessFrontier: signed },
  };
  const both = [client(10), client(2)];
  expect(await ask([newer], { captured: signed, current: both, observed: both })).toBe(true);
  expect(
    await ask([newer], { captured: signed, current: [client(10)], observed: [client(10)] }),
  ).toBe(false);
});

it("takes a first tap that observed nothing from a copy that held nothing", async () => {
  const first = {
    ...row(10, []),
    observedEvidenceIds: null,
    captureContext: { offlineSnapshotId: input.snapshotId, offlineWitnessFrontier: [] },
  };
  expect(await ask([first], { captured: [], current: [client(10)], observed: [client(10)] })).toBe(
    true,
  );
});

it("gives up on more history than one copy can hold", async () => {
  const said = { current: [client(10)], observed: [client(10)] };
  const padded = (rows: number) => [
    row(10, [root]),
    ...Array.from({ length: rows - 1 }, (_, n) => row(100 + n, [root])),
  ];
  expect(await ask(padded(10_000), said)).toBe(true);
  expect(await ask(padded(10_001), said)).toBe(false);
  const edges = (count: number) => [
    row(
      10,
      Array.from({ length: count }, () => root),
    ),
  ];
  expect(await ask(edges(200_000), said)).toBe(true);
  expect(await ask(edges(200_001), said)).toBe(false);
});

it("reads what stands for one person at one checkpoint, in order", () => {
  const seat = `seat:${uuid(0xab)}` as const;
  const observedEvidenceIds = [client(3), client(1), client(2)];
  const causal = { contexts: new Map([[`${seat}/departure`, { observedEvidenceIds }]]) };
  expect(standingFrontier(causal, `seat:${uuid(0xab).toUpperCase()}`, "departure")).toEqual([
    client(1),
    client(2),
    client(3),
  ]);
  expect(standingFrontier(causal, seat, "after_dive_1")).toEqual([]);
  expect(standingFrontier(causal, `seat:${uuid(1)}`, "departure")).toEqual([]);
});
