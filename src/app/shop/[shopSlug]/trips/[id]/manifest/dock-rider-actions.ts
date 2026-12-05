"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import {
  addDockRider,
  type DockRiderOwes,
  type DockRiderRefusal,
} from "@/features/boarding/dock-rider";
import { blankAsAbsent, parseForm, single } from "@/features/platform/form-parse";
import { diverNameSchema, diverPhoneSchema } from "@/lib/people/person-fields";
import { shopPath } from "@/lib/platform/staff-notices";

/**
 * The Boat tab's "Add a rider" (batch 4, D6). Its own file so the manifest's
 * shared actions stay as they are; the whole consequence path is
 * `addDockRider` (`src/features/boarding/dock-rider.ts`). The shop comes off the session,
 * never the form, and so does the slug the paths are revalidated under.
 */

export type DockRiderState =
  | { status: "added"; bookingId: string; name: string; owes: DockRiderOwes[]; waiverPath?: string }
  | { status: "refused"; reason: DockRiderRefusal | "invalid" };

const dockRiderSchema = z.object({
  fullName: single(diverNameSchema, ""),
  phone: blankAsAbsent(diverPhoneSchema),
  emergencyContactName: single(diverNameSchema, ""),
  emergencyContactPhone: single(diverPhoneSchema.min(1), ""),
  dateOfBirth: blankAsAbsent(z.string().trim().max(10)),
  participantType: single(z.enum(["rider", "snorkeler"]), "rider"),
});

export async function addDockRiderAction(
  tripId: string,
  _previous: DockRiderState | undefined,
  formData: FormData,
): Promise<DockRiderState> {
  const session = await requireStaffSession();
  if (!z.uuid().safeParse(tripId).success) return { status: "refused", reason: "invalid" };
  const parsed = parseForm(dockRiderSchema, formData);
  if (!parsed.ok) return { status: "refused", reason: "invalid" };
  const db = await getDb();
  const result = await addDockRider(db, {
    shopId: session.user.shopId,
    tripId,
    actorPersonId: session.user.personId,
    ...parsed.data,
  });
  if (!result.ok) return { status: "refused", reason: result.reason };
  const shop = await getShopById(db, session.user.shopId);
  if (shop) {
    revalidatePath(shopPath(shop.slug, "trips", tripId, "manifest"));
    revalidatePath(shopPath(shop.slug, "trips", tripId));
  }
  return {
    status: "added",
    bookingId: result.bookingId,
    name: parsed.data.fullName,
    owes: result.owes,
    waiverPath: result.waiverPath,
  };
}
