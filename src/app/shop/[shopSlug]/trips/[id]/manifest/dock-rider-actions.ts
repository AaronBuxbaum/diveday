"use server";

import { z } from "zod";
import {
  addDockRider,
  type DockRiderOwes,
  type DockRiderRefusal,
} from "@/features/boarding/dock-rider";
import { blankAsAbsent, single } from "@/features/platform/form-parse";
import { defineAnswer } from "@/features/platform/server-action";
import { diverNameSchema, diverPhoneSchema } from "@/lib/people/person-fields";

/**
 * The Boat tab's "Add a rider". The whole consequence path is `addDockRider`
 * (`src/features/boarding/dock-rider.ts`). The shop comes off the session,
 * never the form, and so does every path revalidated.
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

export const addDockRiderAction = defineAnswer({
  gate: "staff",
  bound: z.string(),
  takes: "state",
  input: dockRiderSchema,
  invalid: (): DockRiderState => ({ status: "refused", reason: "invalid" }),
  async run(ctx, input, tripId): Promise<DockRiderState> {
    if (!z.uuid().safeParse(tripId).success) return { status: "refused", reason: "invalid" };
    const result = await addDockRider(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      actorPersonId: ctx.personId,
      ...input,
    });
    if (!result.ok) return { status: "refused", reason: result.reason };
    ctx.revalidate(ctx.path("trips", tripId, "manifest"));
    ctx.revalidate(ctx.path("trips", tripId));
    return {
      status: "added",
      bookingId: result.bookingId,
      name: input.fullName,
      owes: result.owes,
      waiverPath: result.waiverPath,
    };
  },
});
