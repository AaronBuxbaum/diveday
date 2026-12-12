import type { AppDb } from "@/db/client";
import { listStaff } from "@/db/trips/trips";

export async function cardReviewerId(db: AppDb, shopId: string): Promise<string> {
  const [staff] = await listStaff(db, shopId);
  if (!staff) throw new Error("the shop has no staff to review a card");
  return staff.person.id;
}
