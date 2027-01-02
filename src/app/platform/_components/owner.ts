import { notFound } from "next/navigation";
import { type AppDb, getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { accountAddress, isPlatformOwner } from "@/features/platform/platform-health";
import { founderDigestRecipient } from "@/lib/platform/platform-mail";

/** DiveDay's own pages open for its owner alone; every other signed-in person gets a 404. */
export async function openForPlatformOwner(): Promise<AppDb> {
  const session = await requireStaffSession();
  const db = await getDb();
  const account = await accountAddress(db, session.user.personId);
  if (!isPlatformOwner(account, founderDigestRecipient())) notFound();
  return db;
}
