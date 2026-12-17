import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import type { Permission, PermissionList } from "@/lib/accounts/authz";

/** A permission, every one of a list, or a check of its own (a feature switch, say). */
export type PersonGate =
  | Permission
  | PermissionList
  | ((db: AppDb, shopId: string, personId: string) => Promise<boolean>);

export function passesGate(
  db: AppDb,
  shopId: string,
  personId: string,
  gate: PersonGate,
): Promise<boolean> {
  return typeof gate === "function"
    ? gate(db, shopId, personId)
    : canPerson(db, shopId, personId, gate);
}
