import type * as schema from "@/db/schema";
import { accountsFacts } from "./accounts";
import { activityFacts } from "./activity";
import { assistsFacts } from "./assists";
import { billingFacts } from "./billing";
import { boatSafetySnapshotsFacts } from "./boat-safety-snapshots";
import { boatsFacts } from "./boats";
import { bookingReferralsFacts } from "./booking-referrals";
import { bookingsFacts } from "./bookings";
import { capabilitiesFacts } from "./capabilities";
import { certificationsFacts } from "./certifications";
import { checkoutBookingsFacts } from "./checkout-bookings";
import { computerDivesFacts } from "./computer-dives";
import { conservationFacts } from "./conservation";
import { coreFacts } from "./core";
import { courseElearningCodesFacts } from "./course-elearning-codes";
import { courseFormsFacts } from "./course-forms";
import { coursesFacts } from "./courses";
import { crewFacts } from "./crew";
import { departureDeskFacts } from "./departure-desk";
import { diveDayFacts } from "./dive-day";
import { diveSitesFacts } from "./dive-sites";
import { erasureFacts } from "./erasure";
import { funnelFacts } from "./funnel";
import { gearFacts } from "./gear";
import { groupListsFacts } from "./group-lists";
import { importedPaymentsFacts } from "./imported-payments";
import { incidentsFacts } from "./incidents";
import { integrationsFacts } from "./integrations";
import { interestsFacts } from "./interests";
import { notificationsFacts } from "./notifications";
import { offlineManifestsFacts } from "./offline-manifests";
import { passkeysFacts } from "./passkeys";
import { paymentsFacts } from "./payments";
import { personRolesFacts } from "./person-roles";
import { platformHealthFacts } from "./platform-health";
import { rateLimitsFacts } from "./rate-limits";
import { recoveryActivitiesFacts } from "./recovery-activities";
import { retentionFacts } from "./retention";
import { reviewsFacts } from "./reviews";
import { safetyDrillsFacts } from "./safety-drills";
import { siteAnalyticsFacts } from "./site-analytics";
import { stripeWebhookEventsFacts } from "./stripe-webhook-events";
import type { PersonRowsOf, TableFactsOf, TablesKept } from "./table-facts";
import { tripCreditFacts } from "./trip-credit";
import { tripHelpRequestsFacts } from "./trip-help-requests";
import { tripSightingsFacts } from "./trip-sightings";
import { tripsFacts } from "./trips";
import { userAccountsFacts } from "./user-accounts";
import { waiversFacts } from "./waivers";
import { walletPassesFacts } from "./wallet-passes";
import { websiteSetupFacts } from "./website-setup";
import { weeklyDigestFacts } from "./weekly-digest";
import { workOrderFollowUpFacts } from "./work-order-follow-up";
import { workOrdersFacts } from "./work-orders";

export const TABLE_FACTS = {
  ...accountsFacts,
  ...activityFacts,
  ...assistsFacts,
  ...billingFacts,
  ...boatSafetySnapshotsFacts,
  ...boatsFacts,
  ...bookingReferralsFacts,
  ...bookingsFacts,
  ...capabilitiesFacts,
  ...certificationsFacts,
  ...checkoutBookingsFacts,
  ...computerDivesFacts,
  ...conservationFacts,
  ...coreFacts,
  ...courseElearningCodesFacts,
  ...courseFormsFacts,
  ...coursesFacts,
  ...crewFacts,
  ...departureDeskFacts,
  ...diveDayFacts,
  ...diveSitesFacts,
  ...erasureFacts,
  ...funnelFacts,
  ...gearFacts,
  ...groupListsFacts,
  ...importedPaymentsFacts,
  ...incidentsFacts,
  ...integrationsFacts,
  ...interestsFacts,
  ...notificationsFacts,
  ...offlineManifestsFacts,
  ...passkeysFacts,
  ...paymentsFacts,
  ...personRolesFacts,
  ...platformHealthFacts,
  ...rateLimitsFacts,
  ...recoveryActivitiesFacts,
  ...retentionFacts,
  ...reviewsFacts,
  ...safetyDrillsFacts,
  ...siteAnalyticsFacts,
  ...stripeWebhookEventsFacts,
  ...tripCreditFacts,
  ...tripHelpRequestsFacts,
  ...tripSightingsFacts,
  ...tripsFacts,
  ...userAccountsFacts,
  ...waiversFacts,
  ...walletPassesFacts,
  ...websiteSetupFacts,
  ...weeklyDigestFacts,
  ...workOrderFollowUpFacts,
  ...workOrdersFacts,
} satisfies TableFactsOf<typeof schema>;

export type RetainedTable = TablesKept<typeof schema, typeof TABLE_FACTS, "window">;

export type PersonRow = PersonRowsOf<typeof schema, typeof TABLE_FACTS>;
