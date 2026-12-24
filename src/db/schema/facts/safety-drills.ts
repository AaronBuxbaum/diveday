import type * as tables from "../safety-drills";
import type { TableFactsOf } from "./table-facts";

export const safetyDrillsFacts = {
  safetyDrills: { retention: "unbounded", export: "file" },
  safetyDrillParticipants: { retention: "unbounded", export: "file" },
} satisfies TableFactsOf<typeof tables>;
