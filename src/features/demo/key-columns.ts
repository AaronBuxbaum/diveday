import type { ForeignKey } from "@/db/platform/catalog";
import { mustExist } from "@/lib/platform/must-exist";

export function keyColumns(
  key: Pick<ForeignKey, "name" | "childColumns" | "parentColumns">,
): { child: string; parent: string }[] {
  return key.childColumns.map((child, i) => ({
    child,
    parent: mustExist(key.parentColumns[i], `the parent column of ${key.name}.${child}`),
  }));
}
