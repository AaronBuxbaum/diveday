import { eq } from "drizzle-orm";
import { askAnytime } from "@/db/bookings/interest-anytime";
import type { AppDb } from "@/db/client";
import { DEV_STAFF_LOGINS } from "@/db/demo/dev-credentials";
import { findOrCreatePerson } from "@/db/people/people";
import { userAccounts } from "@/db/schema";
import { issueWaiverRequest } from "@/db/waivers/waivers-requests";
import { joinGroupList, recordGroupList } from "@/features/groups/group-list/store";
import { recordSetupRequest } from "@/features/reports/funnel";
import { CAPABILITY_POLICY, type CapabilityPurpose } from "@/lib/accounts/capabilities";
import { toEmail } from "@/lib/people/email";

/** One row of every kind a capability can name, for `capabilities.test.ts`. */
export async function capabilitySubjects({ db, shop }: { db: AppDb; shop: { id: string } }) {
  const { person } = await findOrCreatePerson(db, {
    shopId: shop.id,
    fullName: "Nora Quinn",
    email: toEmail("nora-capability@example.com"),
    origin: "counter",
  });
  const joined = await askAnytime(db, {
    shopId: shop.id,
    fullName: "Ines Mora",
    email: "ines-capability@example.com",
  });
  const [account] = await db
    .select({ id: userAccounts.id })
    .from(userAccounts)
    .where(eq(userAccounts.email, DEV_STAFF_LOGINS.owner.email))
    .limit(1);
  if (!account) throw new Error("seeded owner account missing");
  const request = await recordSetupRequest(db, {
    shopName: "Capability Divers",
    region: "Key Largo",
    currentSystem: "paper",
    contactName: "Ana Ruiz",
    email: `ana-capability-${crypto.randomUUID().slice(0, 8)}@example.com`,
    phone: null,
    source: "pricing",
    locale: "en-US",
  });
  const release = await issueWaiverRequest(db, { shopId: shop.id, personId: person.id });
  if (!release.ok) throw new Error("release missing");
  const groupList = await recordGroupList(db, {
    name: "Reef Rats",
    leaderName: "Dana Holt",
    leaderEmail: toEmail("dana-capability@example.com"),
    locale: "en-US",
    tripDate: "2027-03-06",
    timeZone: "America/New_York",
    place: "Key Largo",
    boatName: null,
  });
  const joinedGroup = await joinGroupList(db, {
    groupListId: groupList.id,
    fullName: "Ola Park",
    email: toEmail("ola-capability@example.com"),
  });
  return {
    personId: person.id,
    interestId: joined.interestId,
    userAccountId: account.id,
    setupRequestId: request.id,
    waiverRecordId: release.recordId,
    groupListId: groupList.id,
    groupListDiverId: "diverId" in joinedGroup ? joinedGroup.diverId : "",
  };
}

export type Subjects = Awaited<ReturnType<typeof capabilitySubjects>>;

export const ADDRESS = "books@example.com";

export function subjectFor(purpose: CapabilityPurpose, ids: Subjects): string {
  switch (CAPABILITY_POLICY[purpose].subject) {
    case "interest":
      return ids.interestId;
    case "person":
      return ids.personId;
    case "shop_address":
      return ADDRESS;
    case "user_account":
      return ids.userAccountId;
    case "setup_request":
      return ids.setupRequestId;
    case "waiver_record":
      return ids.waiverRecordId;
    case "group_list":
      return ids.groupListId;
    case "group_list_diver":
      return ids.groupListDiverId;
  }
}
