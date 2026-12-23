import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { log } from "@/lib/platform/log";
import { runtimeMode } from "@/lib/platform/runtime-mode";

export const E2E_DB_SNAPSHOT_DATABASE = "db.tar";
export const E2E_DB_SNAPSHOT_PLAN = "plan.json";

export type E2eDbSnapshot = { database: string; clockMs: number; plan: unknown };

export function e2eDbSnapshot(env: Environment = liveEnvironment()): E2eDbSnapshot | null {
  const dir = env.DIVEDAY_E2E_DB_SNAPSHOT;
  if (!dir || !runtimeMode(env).e2eHarness || env.PGLITE_DATA_DIR !== "memory") return null;
  const database = path.join(dir, E2E_DB_SNAPSHOT_DATABASE);
  if (!existsSync(database)) return null;
  const planFile = path.join(dir, E2E_DB_SNAPSHOT_PLAN);
  const plan: unknown = JSON.parse(readFileSync(planFile, "utf8"));
  const clockMs =
    typeof plan === "object" && plan !== null && "clockMs" in plan ? plan.clockMs : undefined;
  if (typeof clockMs !== "number") throw new Error(`${planFile} names no clock`);
  return { database, clockMs, plan };
}

export function e2eDbSnapshotTakenAt(
  clockMs: number,
  env: Environment = liveEnvironment(),
): E2eDbSnapshot | null {
  const snapshot = e2eDbSnapshot(env);
  if (!snapshot || snapshot.clockMs === clockMs) return snapshot;
  log("e2e_db_snapshot.other_clock", "warn", { snapshotClockMs: snapshot.clockMs, clockMs });
  return null;
}
