import { canPerson } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import type { Capability } from "@/lib/accounts/authz";

/** A capability, every one of a list, or a check of its own (a feature switch, say). */
export type PersonGate =
  | Capability
  | readonly Capability[]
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
