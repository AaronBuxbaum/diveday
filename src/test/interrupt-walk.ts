import { sql } from "drizzle-orm";
import { Pool, type PoolClient } from "pg";
import type { AppDb } from "@/db/client";
import { instance } from "./narrow";
import type { PostgresTestDatabase } from "./postgres";

const LOCK_POLL_MS = 4;
const LANES = 4;

type Operation<World> = (db: AppDb, world: World) => Promise<unknown>;

export type Interruption<World> = {
  makeWorld: (db: AppDb) => Promise<World>;
  paused: Operation<World>;
  meanwhile: readonly Operation<World>[];
  check: (
    db: AppDb,
    world: World,
    answers: { paused: unknown; meanwhile: unknown[] },
  ) => Promise<string | null>;
};

export type InterruptionWalk = {
  stops: number;
  waited: number;
  broken: string[];
};

type Statement = { text: string; backend: number };

const statementText = (query: unknown): string =>
  typeof query === "string"
    ? query
    : typeof query === "object" && query !== null && "text" in query
      ? String(query.text)
      : "";

function watchStatements(db: AppDb, before: (statement: Statement) => Promise<void> | void) {
  const pool = instance<Pool>(db.$client, Pool);
  pool.on("connect", (client: PoolClient & { processID?: number }) => {
    const send = client.query.bind(client);
    const query = async (...args: Parameters<typeof send>) => {
      await before({ text: statementText(args[0]), backend: client.processID ?? 0 });
      return send(...args);
    };
    Object.assign(client, { query });
  });
}

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

async function waitsForALock(watcher: AppDb, backend: number): Promise<boolean> {
  const { rows } = await watcher.execute<{ blocked: boolean }>(
    sql`select cardinality(pg_blocking_pids(${backend}::int)) > 0 as blocked`,
  );
  return rows[0]?.blocked === true;
}

async function finishesOrWaits(watcher: AppDb, work: Promise<unknown>, backend: () => number) {
  const done = work.then(
    () => true,
    () => true,
  );
  for (;;) {
    const poll = new Promise<false>((resolve) => setTimeout(() => resolve(false), LOCK_POLL_MS));
    if (await Promise.race([done, poll])) return "finished";
    if (backend() !== 0 && (await waitsForALock(watcher, backend()))) return "waits";
  }
}

const briefly = (text: string) => text.replaceAll(/\s+/g, " ").slice(0, 90);

async function stopOnce<World>(
  lane: { main: AppDb; other: AppDb; watcher: AppDb; hooks: LaneHooks },
  scenario: Interruption<World>,
  stop: number,
) {
  const world = await scenario.makeWorld(lane.watcher);
  const reached = gate();
  const resume = gate();
  let sent = 0;
  let stoppedAt: string | null = null;
  let otherBackend = 0;
  lane.hooks.main = async ({ text }) => {
    sent += 1;
    if (sent !== stop) return;
    stoppedAt = text;
    reached.open();
    await resume.opened;
  };
  lane.hooks.other = ({ backend }) => {
    otherBackend = backend;
  };
  const settle = (work: Promise<unknown>) =>
    work.catch((error: unknown) => ({ threw: String(error) }));
  const paused = settle(scenario.paused(lane.main, world));
  await Promise.race([reached.opened, paused]);
  const answers: unknown[] = [];
  const others = (async () => {
    for (const step of scenario.meanwhile) answers.push(await settle(step(lane.other, world)));
  })();
  const met = await finishesOrWaits(lane.watcher, others, () => otherBackend);
  resume.open();
  const [first] = await Promise.all([paused, others]);
  lane.hooks.main = undefined;
  lane.hooks.other = undefined;
  if (stoppedAt === null) return null;
  const thrown = [first, ...answers].find(
    (answer) => typeof answer === "object" && answer !== null && "threw" in answer,
  );
  const wrong = thrown
    ? JSON.stringify(thrown)
    : await scenario.check(lane.watcher, world, { paused: first, meanwhile: answers });
  return { met, broken: wrong ? `before #${stop} ${briefly(stoppedAt)}: ${wrong}` : null };
}

type Hook = (statement: Statement) => Promise<void> | void;
type LaneHooks = { main?: Hook; other?: Hook };

function openLane(pg: PostgresTestDatabase) {
  const hooks: LaneHooks = {};
  const main = pg.connect();
  const other = pg.connect();
  watchStatements(main, (statement) => hooks.main?.(statement));
  watchStatements(other, (statement) => hooks.other?.(statement));
  return { main, other, watcher: pg.db, hooks };
}

const lanesOf = new WeakMap<PostgresTestDatabase, ReturnType<typeof openLane>[]>();

function openLanes(pg: PostgresTestDatabase) {
  const open = lanesOf.get(pg) ?? Array.from({ length: LANES }, () => openLane(pg));
  lanesOf.set(pg, open);
  return open;
}

export async function interruptAtEveryStatement<World>(
  pg: PostgresTestDatabase,
  scenario: Interruption<World>,
): Promise<InterruptionWalk> {
  const walk: InterruptionWalk = { stops: 0, waited: 0, broken: [] };
  let next = 1;
  let finished = false;
  await Promise.all(
    openLanes(pg).map(async (lane) => {
      while (!finished) {
        const stop = next;
        next += 1;
        const outcome = await stopOnce(lane, scenario, stop);
        if (outcome === null) {
          finished = true;
          return;
        }
        walk.stops += 1;
        if (outcome.met === "waits") walk.waited += 1;
        if (outcome.broken) walk.broken.push(outcome.broken);
      }
    }),
  );
  return walk;
}
