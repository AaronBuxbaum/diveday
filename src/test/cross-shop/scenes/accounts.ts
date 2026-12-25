import { and, eq } from "drizzle-orm";
import { getAccountSecurityPage } from "@/db/accounts/account-security";
import {
  canPerson,
  canPersonActOnKind,
  canPersonReadMedicalAlert,
  canPersonReadMedicalAlertOnTrip,
  emergencyMedicalAlertStanding,
  readActiveStaffRoles,
  requireActiveStaffId,
} from "@/db/accounts/authz";
import {
  issueCapability,
  livePersonCapabilities,
  liveShopCapability,
  mintCapability,
  recordSetupLinkSpentBy,
  revokePersonCapabilities,
  revokePersonReleaseLinks,
  spendCapability,
  withdrawUnspentCapabilities,
} from "@/db/accounts/capabilities";
import {
  changeStaffCredential,
  createStaffCredential,
  ratingCredentialsByPerson,
} from "@/db/accounts/staff-credentials";
import {
  dismissOrientation,
  getAccountIdForPerson,
  isOrientationDismissed,
} from "@/db/accounts/user-accounts";
import type { AppDb } from "@/db/client";
import { setupRequests, waiverTemplates } from "@/db/schema";
import { insertPerson, insertStaff, insertTrip, insertWaiverRecord } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import { ACCOUNTS_FACTOR_SCENES } from "./accounts-factors";

async function hired(db: AppDb, a: ShopA) {
  const owner = await insertStaff(db, a.shopId, ["owner"], { fullName: "Hired Owner" });
  await dismissOrientation(db, { shopId: a.shopId, personId: owner.id });
  const trip = await insertTrip(db, a.shopId, { title: "Staffed reef", startsAt: a.now });
  const rating = {
    kind: "instructor_rating" as const,
    name: "Open Water Instructor",
    issuingBody: "PADI",
    identifier: "OWSI-7781",
    issuedAt: "2025-03-01",
    renewsAt: "2027-03-01",
  };
  const credential = await createStaffCredential(db, {
    shopId: a.shopId,
    personId: owner.id,
    ...rating,
  });
  if (!credential) throw new Error("no staff credential was written");
  return { personId: owner.id, tripId: trip.id, credential, rating };
}

async function linked(db: AppDb, a: ShopA) {
  const diver = await insertPerson(db, a.shopId, { fullName: "Linked Diver" });
  const [template] = await db
    .select({ id: waiverTemplates.id })
    .from(waiverTemplates)
    .where(and(eq(waiverTemplates.shopId, a.shopId)))
    .limit(1);
  if (!template) throw new Error("shop A has no waiver template");
  const record = await insertWaiverRecord(db, {
    shopId: a.shopId,
    personId: diver.id,
    templateId: template.id,
  });
  await issueCapability(db, { purpose: "waiver_link", shopId: a.shopId, subjectId: record.id });
  await issueCapability(db, {
    purpose: "courtesy_email_unsubscribe",
    shopId: a.shopId,
    subjectId: diver.id,
  });
  await issueCapability(db, { purpose: "dock_board", shopId: a.shopId, subjectId: a.staffId });
  return { personId: diver.id };
}

async function spentSetupLink(db: AppDb) {
  const [request] = await db
    .insert(setupRequests)
    .values({
      shopName: "Onboarded Reef",
      region: "Florida Keys",
      currentSystem: "paper",
      contactName: "Onboarding Owner",
      email: "onboarding.owner@example.com",
      source: "onboard",
      locale: "en-US",
    })
    .returning({ id: setupRequests.id });
  if (!request) throw new Error("no set-up request was written");
  const token = await issueCapability(db, {
    purpose: "shop_setup",
    shopId: null,
    subjectId: request.id,
  });
  await spendCapability(db, { purpose: "shop_setup", token });
  return { token };
}

export const ACCOUNTS_SCENES: readonly Scene[] = [
  scene(hired, ({ shopId, now }, held) => {
    const staffer = { shopId, personId: held.personId };
    return [
      call(readActiveStaffRoles, shopId, held.personId),
      call(requireActiveStaffId, shopId, held.personId),
      call(canPerson, shopId, held.personId, "exportShopData"),
      call(canPersonActOnKind, shopId, held.personId, "blocked_aboard"),
      call(canPersonReadMedicalAlert, shopId, held.personId),
      call(canPersonReadMedicalAlertOnTrip, { ...staffer, tripId: held.tripId }),
      call(emergencyMedicalAlertStanding, { ...staffer, tripId: held.tripId, now }),
      call(getAccountIdForPerson, staffer),
      call(isOrientationDismissed, staffer),
      call(dismissOrientation, staffer, new Date(now.getTime() + 1)),
      call(getAccountSecurityPage, staffer),
      call(ratingCredentialsByPerson, shopId, [held.personId]),
      call(createStaffCredential, { ...staffer, ...held.rating, identifier: "OWSI-9902" }),
      call(changeStaffCredential, {
        ...staffer,
        ...held.rating,
        credentialId: held.credential.id,
        expectedRevision: held.credential.revision,
        renewsAt: "2028-03-01",
        change: "renewed",
      }),
    ];
  }),
  scene(linked, ({ shopId }, held, a) => {
    const person = { shopId, personId: held.personId };
    const purposes = ["courtesy_email_unsubscribe"] as const;
    return [
      call(livePersonCapabilities, { ...person, purposes }),
      call(revokePersonCapabilities, { ...person, purposes }),
      call(revokePersonReleaseLinks, person),
      call(liveShopCapability, { purpose: "dock_board", shopId }),
      call(withdrawUnspentCapabilities, { purpose: "dock_board", shopId }),
      call(issueCapability, {
        purpose: "calendar_assignments",
        shopId,
        subjectId: a.staffId,
      }),
      call(mintCapability, { purpose: "calendar_shop_trips", shopId, subjectId: a.staffId }),
    ];
  }),
  scene(spentSetupLink, ({ shopId }, held) => [
    call(recordSetupLinkSpentBy, { token: held.token, shopId }),
  ]),
  ...ACCOUNTS_FACTOR_SCENES,
];
