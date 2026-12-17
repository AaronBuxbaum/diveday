import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { staffShifts } from "@/db/schema";
import { can } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, type SeededStaffRole, signInAs } from "@/test/harness";
import { SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { createShiftAction } from "./actions";

const ctx = fileScopedShopContext();
const week = "2026-11-02";
const NOTE = "Walked by role";
const ROLES: SeededStaffRole[] = ["owner", "instructor", "divemaster", "captain"];

function shiftFor(personId: string) {
  const form = new FormData();
  form.set("personId", personId);
  form.set("date", week);
  form.set("startTime", "07:00");
  form.set("endTime", "15:00");
  form.set("note", NOTE);
  return form;
}

async function shiftsFor(personId: string) {
  return ctx.db
    .select({ createdBy: staffShifts.createdByPersonId })
    .from(staffShifts)
    .where(
      and(
        eq(staffShifts.shopId, ctx.shop.id),
        eq(staffShifts.personId, personId),
        eq(staffShifts.note, NOTE),
      ),
    );
}

function landing(notice: string) {
  return `/shop/${ctx.shop.slug}/staffing?notice=${notice}&week=${week}&view=plan`;
}

describe("staffing shift action authorization", () => {
  it.each(ROLES)(
    "lets a %s add a shift for somebody else only with the live manager check",
    async (role) => {
      const { personId, session } = await signInAs(role);
      const other =
        role === "captain"
          ? await seededStaffPersonId(ctx.db, ctx.shop.id, "marcus@demo.invalid")
          : await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
      const mayManage = can(session.user.roles, "manageStaffAccounts");

      const destination = await redirectedTo(() => createShiftAction(week, shiftFor(other)));

      expect(destination).toBe(landing(mayManage ? "shift-saved" : "not-authorized"));
      expect(await shiftsFor(other)).toEqual(mayManage ? [{ createdBy: personId }] : []);
    },
  );

  it.each(ROLES)("lets a %s add their own shift", async (role) => {
    const { personId } = await signInAs(role);

    await redirectedTo(() => createShiftAction(week, shiftFor(personId)));

    expect(await shiftsFor(personId)).toEqual([{ createdBy: personId }]);
  });
});
