import { and, eq } from "drizzle-orm";
import { people, userAccounts } from "@/db/schema/index";
import type { seededShopContext } from "@/test/db";

export async function personByEmail(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  shopId: string,
  email: string,
) {
  const [row] = await db
    .select()
    .from(people)
    .where(and(eq(people.shopId, shopId), eq(people.email, email)))
    .limit(1);
  return row ?? null;
}
export async function accountPersonId(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  email: string,
) {
  const [account] = await db
    .select({ personId: userAccounts.personId })
    .from(userAccounts)
    .where(eq(userAccounts.email, email))
    .limit(1);
  if (!account) throw new Error(`no account for ${email}`);
  return account.personId;
}
