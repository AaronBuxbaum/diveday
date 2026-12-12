import type { DbExecutor } from "@/db/client";
import { tripAssignments } from "@/db/schema";

type CrewRow = Omit<typeof tripAssignments.$inferInsert, "shopId">;

export function shopCrew(db: DbExecutor, shopId: string) {
  return {
    values: (rows: CrewRow[]) =>
      db.insert(tripAssignments).values(rows.map((row) => ({ ...row, shopId }))),
  };
}
