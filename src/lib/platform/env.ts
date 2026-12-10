import type { ENV_GROUPS } from "../../../config/env-registry.mjs";
import type { InlinedKey } from "./inlined-env";

export type EnvKey = (typeof ENV_GROUPS)[number]["keys"][number]["key"];

export type RuntimeSwitch = "DIVEDAY_E2E" | "DIVEDAY_CLOCK";

export interface Environment extends Readonly<Partial<Record<EnvKey, string>>> {}

export function liveEnvironment(): Environment {
  return process.env;
}

export type ReadableEnvKey = Exclude<EnvKey, RuntimeSwitch | InlinedKey>;

export function readEnv<K extends ReadableEnvKey>(key: K): string | undefined {
  return liveEnvironment()[key];
}
