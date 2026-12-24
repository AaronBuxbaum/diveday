import { and, asc, eq, getTableColumns, inArray, isNotNull, or } from "drizzle-orm";
import { splitRollCallRows } from "@/db/boarding/roll-call-subject";
import type { AppTransaction } from "@/db/client";
import {
  bookings,
  buddyTeamMembers,
  courses,
  divePackages,
  gearItems,
  gearReservations,
  includingDeleted,
  includingRemoved,
  orderLineItems,
  peopleWithRemoved,
  personRoles,
  recapPulses,
  reviewModerationEvents,
  shops,
  tripReviews,
  tripsWithDeleted,
  userAccounts,
  workOrderCare,
  workOrderLines,
} from "@/db/schema";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { type DiverExportScope, diverOwnRows, readScoped } from "./scoped-read";
import { loadCardExportRows, readPersonalInstrumentHistory } from "./shared-context";
import { readTipRows } from "./tables";

function readTripsById(tx: AppTransaction, shopId: string, ids: string[]) {
  return tx
    .select({
      id: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
    })
    .from(includingDeleted(tripsWithDeleted))
    .where(and(inArray(tripsWithDeleted.id, ids), eq(tripsWithDeleted.shopId, shopId)));
}

/** The spine every via-booking table below joins against. */
function diverBookings(tx: AppTransaction, shopId: string, personId: string) {
  return tx
    .select(getTableColumns(bookings))
    .from(bookings)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .where(and(eq(bookings.shopId, shopId), diverOwnRows(bookings.personId, personId)))
    .orderBy(
      asc(bookings.createdAt),
      asc(tripsWithDeleted.startsAt),
      asc(tripsWithDeleted.title),
      asc(bookings.id),
    );
}

type DiverBookingRows = Awaited<ReturnType<typeof diverBookings>>;

/** The departures the diver holds or waits for a seat on, by title and time. */
async function readDiverDepartures(
  tx: AppTransaction,
  scope: DiverExportScope,
  bookingRows: DiverBookingRows,
) {
  const { shopId } = scope;
  const tripIds = [...new Set(bookingRows.map((row) => row.tripId))];
  const tripRows = tripIds.length
    ? await tx
        .select()
        .from(includingDeleted(tripsWithDeleted))
        .where(and(inArray(tripsWithDeleted.id, tripIds), eq(tripsWithDeleted.shopId, shopId)))
    : [];
  const tripTitle = new Map(tripRows.map((row) => [row.id, row.title]));
  const tripStartsAt = new Map(tripRows.map((row) => [row.id, row.startsAt]));

  const interestRows = await readScoped(tx, "interests", scope);
  // A wait-list row names a departure the diver holds no seat on, so its title
  // and time are read here: the lookup above covers only the diver's bookings.
  const interestTripIds = [
    ...new Set(
      interestRows.flatMap((row) => (row.tripId && !tripTitle.has(row.tripId) ? [row.tripId] : [])),
    ),
  ];
  if (interestTripIds.length > 0) {
    const interestTrips = await readTripsById(tx, shopId, interestTripIds);
    for (const row of interestTrips) {
      tripTitle.set(row.id, row.title);
      tripStartsAt.set(row.id, row.startsAt);
    }
  }
  return {
    interestRows,
    tripTitle,
    tripStartsAt,
  };
}

/** Who the diver's rows may name: staff, and whoever planned their training. */
async function readActorNames(tx: AppTransaction, shopId: string, bookingRows: DiverBookingRows) {
  // Names for staff actors only, past staff included (layer-2 dock review S1); never another diver's row.
  // An actor column pointing at another diver resolves to no name.
  const staffRows = await tx
    .selectDistinct({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .leftJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .leftJoin(userAccounts, eq(userAccounts.personId, peopleWithRemoved.id))
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        or(inArray(personRoles.role, [...STAFF_ROLES]), isNotNull(userAccounts.id)),
      ),
    );
  const personName = new Map(staffRows.map((row) => [row.id, row.fullName]));
  // Plan attribution may name only current staff, never another diver even if
  // a malformed historical reference points at one.
  const planPersonIds = [
    ...new Set(
      bookingRows
        .flatMap((row) => [row.trainingPlanInstructorPersonId, row.trainingPlanByPersonId])
        .filter((id): id is string => id !== null),
    ),
  ];
  const planStaff = planPersonIds.length
    ? await tx
        .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
        .from(includingRemoved(peopleWithRemoved))
        .leftJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
        .leftJoin(userAccounts, eq(userAccounts.personId, peopleWithRemoved.id))
        .where(
          and(
            eq(peopleWithRemoved.shopId, shopId),
            inArray(peopleWithRemoved.id, planPersonIds),
            or(
              inArray(personRoles.role, ["owner", "manager", "instructor"]),
              isNotNull(userAccounts.id),
            ),
          ),
        )
    : [];
  const trainingPlanStaffName = new Map(planStaff.map((row) => [row.id, row.fullName]));
  return {
    personName,
    trainingPlanStaffName,
  };
}

/** The diver's own seat or a team they crewed. Ordered by departure, not members' names, which would leak
 * the other members (H-20260916-tiebreaker-user-visible-list). */
function readDiverBuddyRows(tx: AppTransaction, scope: DiverExportScope) {
  const { shopId, personId, bookingIds } = scope;
  return tx
    .select(getTableColumns(buddyTeamMembers))
    .from(buddyTeamMembers)
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, buddyTeamMembers.tripId))
    .where(
      and(
        eq(buddyTeamMembers.shopId, shopId),
        or(
          bookingIds.length ? inArray(buddyTeamMembers.bookingId, bookingIds) : undefined,
          diverOwnRows(buddyTeamMembers.crewPersonId, personId),
        ),
      ),
    )
    .orderBy(
      asc(buddyTeamMembers.createdAt),
      asc(tripsWithDeleted.startsAt),
      asc(tripsWithDeleted.title),
      asc(buddyTeamMembers.pairId),
      asc(buddyTeamMembers.id),
    );
}

/** What the diver was billed, paid, and holds in packages. */
async function readDiverOrderRows(tx: AppTransaction, scope: DiverExportScope) {
  const { shopId } = scope;
  // A booking's payment state is its newest entry. The entries
  // come oldest first, so the map keeps the last one per booking.
  const paymentEventRows = await readScoped(tx, "bookingPaymentEvents", scope);
  const paymentByBooking = new Map(paymentEventRows.map((row) => [row.bookingId, row]));
  const checkoutBookingRows = await readScoped(tx, "checkoutBookingsOfEitherPurpose", scope);
  const orderRows = await readScoped(tx, "orders", scope);
  const orderIds = orderRows.map((row) => row.id);
  const orderLineRows = orderIds.length
    ? await tx
        .select()
        .from(orderLineItems)
        .where(and(eq(orderLineItems.shopId, shopId), inArray(orderLineItems.orderId, orderIds)))
        .orderBy(asc(orderLineItems.orderId), asc(orderLineItems.createdAt), asc(orderLineItems.id))
    : [];

  const tipRows = await readTipRows(tx, scope);
  const entitlementRows = await readScoped(tx, "divePackageEntitlements", scope);
  const packageIds = [...new Set(entitlementRows.map((row) => row.packageId))];
  const packageRows = packageIds.length
    ? await tx
        .select()
        .from(divePackages)
        .where(and(inArray(divePackages.id, packageIds), eq(divePackages.shopId, shopId)))
    : [];
  const packageName = new Map(packageRows.map((row) => [row.id, row.name]));
  const importedPaymentHistoryRows = await readScoped(tx, "importedPaymentHistory", scope);
  return {
    paymentEventRows,
    paymentByBooking,
    checkoutBookingRows,
    orderRows,
    orderLineRows,
    tipRows,
    entitlementRows,
    packageName,
    importedPaymentHistoryRows,
  };
}

/** The diver's photos, reviews with their moderation, and private feedback. */
async function readDiverAfterwardRows(tx: AppTransaction, scope: DiverExportScope) {
  const { shopId, personId } = scope;
  const recapPhotoRows = await readScoped(tx, "recapPhotos", scope);

  const reviewRows = await tx
    .select()
    .from(tripReviews)
    .where(and(eq(tripReviews.shopId, shopId), diverOwnRows(tripReviews.personId, personId)))
    .orderBy(asc(tripReviews.createdAt), asc(tripReviews.id));
  const reviewIds = reviewRows.map((row) => row.id);
  // The diver's private word about their day, taken back ones included.
  const recapPulseRows = await tx
    .select()
    .from(recapPulses)
    .where(and(eq(recapPulses.shopId, shopId), diverOwnRows(recapPulses.personId, personId)))
    .orderBy(asc(recapPulses.createdAt), asc(recapPulses.id));
  const reviewModerationRows = reviewIds.length
    ? await tx
        .select()
        .from(reviewModerationEvents)
        .where(
          and(
            eq(reviewModerationEvents.shopId, shopId),
            inArray(reviewModerationEvents.reviewId, reviewIds),
          ),
        )
        .orderBy(asc(reviewModerationEvents.occurredAt), asc(reviewModerationEvents.id))
    : [];
  return {
    recapPhotoRows,
    reviewRows,
    recapPulseRows,
    reviewModerationRows,
  };
}

/** The diver's fit, the pieces they borrowed, and their own gear on the bench. */
async function readDiverGearRows(tx: AppTransaction, scope: DiverExportScope) {
  const { shopId, personId, bookingIds } = scope;
  const rentalFitRows = await readScoped(tx, "rentalFitProfiles", scope);
  const gearReservationRows = await tx
    .select()
    .from(gearReservations)
    .where(
      and(
        eq(gearReservations.shopId, shopId),
        or(
          bookingIds.length ? inArray(gearReservations.bookingId, bookingIds) : undefined,
          diverOwnRows(gearReservations.personId, personId),
        ),
      ),
    )
    .orderBy(
      asc(gearReservations.reservedFrom),
      asc(gearReservations.createdAt),
      asc(gearReservations.id),
    );
  const gearItemIds = [...new Set(gearReservationRows.map((row) => row.gearItemId))];
  const gearItemRows = gearItemIds.length
    ? await tx
        .select()
        .from(gearItems)
        .where(and(inArray(gearItems.id, gearItemIds), eq(gearItems.shopId, shopId)))
    : [];
  const gearItemLabel = new Map(gearItemRows.map((row) => [row.id, row.label]));

  // The diver's own gear on file and the service tickets about it, with each
  // ticket's pieces and lines (ADR 20261008-gear-work-orders).
  const customerGearItemRows = await readScoped(tx, "customerGearItems", scope);

  const workOrderRows = await readScoped(tx, "workOrders", scope);

  const diverWorkOrderIds = workOrderRows.map((row) => row.id);
  const workOrderLineRows = diverWorkOrderIds.length
    ? await tx
        .select()
        .from(workOrderLines)
        .where(
          and(
            inArray(workOrderLines.workOrderId, diverWorkOrderIds),
            eq(workOrderLines.shopId, shopId),
          ),
        )
        .orderBy(asc(workOrderLines.createdAt), asc(workOrderLines.id))
    : [];
  const workOrderCareRows = diverWorkOrderIds.length
    ? await tx
        .select()
        .from(workOrderCare)
        .where(
          and(
            inArray(workOrderCare.workOrderId, diverWorkOrderIds),
            eq(workOrderCare.shopId, shopId),
          ),
        )
        .orderBy(asc(workOrderCare.createdAt), asc(workOrderCare.id))
    : [];
  return {
    rentalFitRows,
    gearReservationRows,
    gearItemLabel,
    customerGearItemRows,
    workOrderRows,
    workOrderLineRows,
    workOrderCareRows,
  };
}

/** The diver's own roles at the shop, in one cell. */
async function diverRolesText(tx: AppTransaction, scope: DiverExportScope): Promise<string> {
  const { shopId, personId } = scope;
  const roleRows = await tx
    .select({ role: personRoles.role })
    .from(personRoles)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, personRoles.personId))
    .where(and(eq(peopleWithRemoved.shopId, shopId), diverOwnRows(personRoles.personId, personId)))
    .orderBy(asc(personRoles.role));
  return roleRows.map((row) => row.role).join("; ");
}

async function inquiryCourseTitles(
  tx: AppTransaction,
  shopId: string,
  interestRows: readonly { courseId: string | null }[],
): Promise<Map<string, string>> {
  const inquiryCourseIds = [
    ...new Set(interestRows.flatMap((row) => (row.courseId ? [row.courseId] : []))),
  ];
  const inquiryCourseRows = inquiryCourseIds.length
    ? await tx
        .select()
        .from(courses)
        .where(and(inArray(courses.id, inquiryCourseIds), eq(courses.shopId, shopId)))
    : [];
  return new Map(inquiryCourseRows.map((row) => [row.id, row.title]));
}

/** The per-diver twin of {@link loadShopExportContext}, scoped to shop and person; null when not this shop's. */
export async function loadDiverExportContext(tx: AppTransaction, shopId: string, personId: string) {
  const [person] = await tx
    .select()
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, shopId)))
    .limit(1);
  if (!person) return null;
  const [shop] = await tx.select().from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!shop) return null;

  const bookingRows = await diverBookings(tx, shopId, personId);
  const bookingIds = bookingRows.map((row) => row.id);
  // Every plain read below is this diver's: by their person id, or by these
  // bookings (`readScoped`).
  const scope: DiverExportScope = { kind: "diver", shopId, personId, bookingIds };
  const departures = await readDiverDepartures(tx, scope, bookingRows);
  const names = await readActorNames(tx, shopId, bookingRows);
  names.personName.set(person.id, person.fullName);

  const { cardRows, juniorReviewRows } = await loadCardExportRows(tx, scope);

  const arrivalRows = await readScoped(tx, "bookingArrivalEvents", scope);

  // Scoped by booking, so seats only; the split types them as such.
  const { seats: rollCallRows } = splitRollCallRows(
    await readScoped(tx, "rollCallEventsBothSubjects", scope),
  );
  const buddyPairRows = await readDiverBuddyRows(tx, scope);
  const notificationRows = await readScoped(tx, "notificationDeliveries", scope);

  const money = await readDiverOrderRows(tx, scope);
  const afterwards = await readDiverAfterwardRows(tx, scope);
  const recoveryActivityParticipantRows = await readScoped(
    tx,
    "recoveryActivityParticipants",
    scope,
  );

  // The diver's own staff record, through the registry like every other read.
  const staffCredentialRows = await readScoped(tx, "staffCredentials", scope);
  const rolesText = await diverRolesText(tx, scope);
  const gear = await readDiverGearRows(tx, scope);

  // What this diver sent the shop, what the shop sent back, and anything
  // found aboard with their name on it.
  const inboundMessageRows = await readScoped(tx, "inboundMessages", scope);
  const staffReplyRows = await readScoped(tx, "staffReplies", scope);
  const lostItemRows = await readScoped(tx, "lostItems", scope);

  const waiverRows = await readScoped(tx, "waiverRecords", scope);

  const courseFormRecordRows = await readScoped(tx, "courseFormRecords", scope);
  const courseTitle = await inquiryCourseTitles(tx, shopId, departures.interestRows);

  const photoUrls = [
    ...(person.diverPhotoPath ? [person.diverPhotoPath] : []),
    ...(person.publicStaffProfile?.photoUrls ?? []),
    ...afterwards.recapPhotoRows.map((row) => row.imageUrl),
    // Medical answers ship (H-20261025-per-diver-record-export), so the scanned intake form ships too.
    ...waiverRows.flatMap((row) => [
      ...(row.importSourceDocumentUrl ? [row.importSourceDocumentUrl] : []),
      ...(row.importSourceMedicalDocumentUrl ? [row.importSourceMedicalDocumentUrl] : []),
    ]),
    ...money.importedPaymentHistoryRows.map((row) => row.receiptDocumentUrl),
  ].filter((url): url is string => Boolean(url));

  return {
    person,
    bookingRows,
    ...departures,
    ...names,
    cardRows,
    juniorReviewRows,
    ...money,
    arrivalRows,
    rollCallRows,
    buddyPairRows,
    notificationRows,
    ...afterwards,
    recoveryActivityParticipantRows,
    staffCredentialRows,
    rolesText,
    ...gear,
    inboundMessageRows,
    staffReplyRows,
    lostItemRows,
    ...(await readPersonalInstrumentHistory(tx, scope)),
    waiverRows,
    courseFormRecordRows,
    courseTitle,
    shop,
    photoUrls,
  };
}

export type DiverExportContext = NonNullable<Awaited<ReturnType<typeof loadDiverExportContext>>>;
