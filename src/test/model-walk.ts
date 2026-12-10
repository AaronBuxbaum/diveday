import type { AppDb } from "@/db/client";

export type ModelStepOutcome<State, Real> = { accepted: boolean; state: State; real: Real };

export type ModelWorld<State, Step, Real> = {
  db: AppDb;
  start: State;
  startReal: Real;
  steps: (state: State) => readonly Step[];
  take: (
    inside: AppDb,
    from: { state: State; real: Real },
    step: Step,
  ) => Promise<ModelStepOutcome<State, Real>>;
  check?: (state: State) => void;
  maxDepth?: number;
};

export type ModelWalk = { states: number; steps: number; refused: number };

class Unwind extends Error {}

export async function walkEveryState<State, Step, Real>(
  world: ModelWorld<State, Step, Real>,
): Promise<ModelWalk> {
  const shallowest = new Map<string, number>();
  const tally = { steps: 0, refused: 0 };
  const limit = world.maxDepth ?? Number.POSITIVE_INFINITY;

  async function explore(at: AppDb, state: State, real: Real, depth: number): Promise<void> {
    world.check?.(state);
    if (depth >= limit) return;
    for (const step of world.steps(state)) {
      await at
        .transaction(async (tx) => {
          const inside = tx as unknown as AppDb;
          const outcome = await world.take(inside, { state, real }, step);
          tally.steps += 1;
          if (!outcome.accepted) tally.refused += 1;
          const key = JSON.stringify(outcome.state);
          const seenAt = shallowest.get(key);
          const shallower = Number.isFinite(limit) && seenAt !== undefined && seenAt > depth + 1;
          if (outcome.accepted && (seenAt === undefined || shallower)) {
            shallowest.set(key, depth + 1);
            await explore(inside, outcome.state, outcome.real, depth + 1);
          }
          throw new Unwind();
        })
        .catch((error: unknown) => {
          if (!(error instanceof Unwind)) throw error;
        });
    }
  }

  shallowest.set(JSON.stringify(world.start), 0);
  await explore(world.db, world.start, world.startReal, 0);
  return { states: shallowest.size, steps: tally.steps, refused: tally.refused };
}
