import { describe, expect, it } from "vitest";
import { inviteStaffMember, listShopStaff } from "@/features/accounts/staff-accounts";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

// Withdrawing a pending invite, issue #4013.
const ctx = fileScopedShopContext();

import { signInAsPerson } from "@/test/harness";
import { cancelInviteAction } from "./actions";

async function pendingInvite(signInAs: "owner" | "captain") {
  const { db, shop } = ctx;
  const invited = await inviteStaffMember(db, {
    shopId: shop.id,
    fullName: "Pat Pending",
    email: "pat.pending@example.com",
    roles: ["crew"],
  });
  if (!invited.ok) throw new Error("invite refused");
  const personId = await seededStaffPersonId(
    db,
    shop.id,
    signInAs === "owner" ? SEEDED_OWNER_EMAIL : SEEDED_CAPTAIN_EMAIL,
  );
  await signInAsPerson(personId);
  const form = new FormData();
  form.set("personId", invited.personId);
  form.set("userAccountId", invited.userAccountId);
  form.set("fullName", "Pat Pending");
  return { db, shop, invited, form };
}

describe("cancelInviteAction", () => {
  it("lets an owner withdraw the invite and hands the toast its Undo", async () => {
    const { db, shop, invited, form } = await pendingInvite("owner");

    const to = await redirectedTo(() => cancelInviteAction(form));

    const url = new URL(to, "https://example.test");
    expect(url.pathname).toBe(`/shop/${shop.slug}/settings/team`);
    expect(url.searchParams.get("notice")).toBe("invite-canceled");
    expect(url.searchParams.get("undoPersonId")).toBe(invited.personId);
    expect(url.searchParams.get("undoRoles")).toBe("crew");
    expect(url.searchParams.get("undoName")).toBe("Pat Pending");
    const team = await listShopStaff(db, shop.id);
    expect(team.some((member) => member.personId === invited.personId)).toBe(false);
  });

  it("refuses a captain, leaving the invite in place", async () => {
    const { db, shop, invited, form } = await pendingInvite("captain");

    const to = await redirectedTo(() => cancelInviteAction(form));

    expect(to).toBe(`/shop/${shop.slug}/settings/team?notice=not-authorized`);
    const team = await listShopStaff(db, shop.id);
    expect(team.some((member) => member.personId === invited.personId)).toBe(true);
  });
});
