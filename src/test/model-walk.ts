import { expect } from "vitest";
import type { AppDb } from "@/db/client";
import { appDb } from "./app-db";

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
          const inside = appDb(tx);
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

export type ChartLabels<State, Step> = {
  name: string;
  state: (state: State) => string;
  step: (step: Step) => string;
};

export type ChartEdge = { from: string; step: string; to: string; refused: boolean };

const chartId = (label: string) =>
  `s${[...label].reduce((hash, ch) => (hash * 31 + ch.charCodeAt(0)) >>> 0, 7)}`;

export function mermaidChart(start: string, edges: readonly ChartEdge[]): string {
  const states = [...new Set([start, ...edges.flatMap((edge) => [edge.from, edge.to])])].sort();
  const lines = new Set(
    edges
      .filter((edge) => !edge.refused && edge.from !== edge.to)
      .map((edge) => `  ${chartId(edge.from)} --> ${chartId(edge.to)}: ${edge.step}`),
  );
  return [
    "stateDiagram-v2",
    ...states.map((state) => `  ${chartId(state)}: ${state}`),
    `  [*] --> ${chartId(start)}`,
    ...[...lines].sort(),
    "",
  ].join("\n");
}

export const CHARTS_DIR = "docs/engineering/model-charts";

export async function walkAndChart<State, Step, Real>(
  world: ModelWorld<State, Step, Real>,
  labels: ChartLabels<State, Step>,
): Promise<ModelWalk & { chart: string }> {
  const edges: ChartEdge[] = [];
  const walk = await walkEveryState({
    ...world,
    take: async (inside, from, step) => {
      const outcome = await world.take(inside, from, step);
      edges.push({
        from: labels.state(from.state),
        step: labels.step(step),
        to: labels.state(outcome.state),
        refused: !outcome.accepted,
      });
      return outcome;
    },
  });
  const chart = mermaidChart(labels.state(world.start), edges);
  const { resolve } = await import("node:path");
  await expect(chart).toMatchFileSnapshot(resolve(CHARTS_DIR, `${labels.name}.mmd`));
  return { ...walk, chart };
}
