import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { nameOf, type ShopRow, sharedFile } from "./shared-files";

export const RENTAL_FIT_CSV = sharedFile<ShopRow<"rentalFitRows">>({
  file: "rental_fit.csv",
  columns: [
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "rents_bcd", in: "both", value: (row) => row.rentsBcd },
    { header: "rents_regulator", in: "both", value: (row) => row.rentsRegulator },
    { header: "rents_wetsuit", in: "both", value: (row) => row.rentsWetsuit },
    { header: "rents_mask", in: "both", value: (row) => row.rentsMask },
    { header: "rents_fins", in: "both", value: (row) => row.rentsFins },
    { header: "rents_weights", in: "both", value: (row) => row.rentsWeights },
    { header: "rents_dive_computer", in: "both", value: (row) => row.rentsDiveComputer },
    { header: "rents_gopro", in: "both", value: (row) => row.rentsGopro },
    { header: "rents_drysuit", in: "both", value: (row) => row.rentsDrysuit },
    { header: "rents_hood", in: "both", value: (row) => row.rentsHood },
    { header: "rents_gloves", in: "both", value: (row) => row.rentsGloves },
    { header: "rents_torch", in: "both", value: (row) => row.rentsTorch },
    { header: "rents_smb", in: "both", value: (row) => row.rentsSmb },
    { header: "bcd_size", in: "both", value: (row) => row.bcdSize },
    { header: "wetsuit_size", in: "both", value: (row) => row.wetsuitSize },
    { header: "drysuit_size", in: "both", value: (row) => row.drysuitSize },
    { header: "hood_size", in: "both", value: (row) => row.hoodSize },
    { header: "glove_size", in: "both", value: (row) => row.gloveSize },
    { header: "boot_size", in: "both", value: (row) => row.bootSize },
    { header: "fin_size", in: "both", value: (row) => row.finSize },
    { header: "weight_preference", in: "both", value: (row) => row.weightPreference },
    { header: "dives_dry", in: "both", value: (row) => row.divesDry },
    { header: "note", in: "shop", value: (row) => row.note },
    { header: "needs_staff_fit_at", in: "shop", value: (row) => row.needsStaffFitAt },
    { header: "needs_staff_fit_note", in: "shop", value: (row) => row.needsStaffFitNote },
    // Who raised the flag, by the same id + name pair every other
    // person reference in the bundle uses. A safety flag without its
    // attribution is a rumour.
    { header: "needs_staff_fit_by", in: "shop", value: (row) => row.needsStaffFitBy },
    {
      header: "needs_staff_fit_by_name",
      in: "shop",
      value: (row, { personName }) =>
        row.needsStaffFitBy ? personName.get(row.needsStaffFitBy) : null,
    },
    // A staffer keeping the size a unit actually came back in. Carried for
    // the same reason the flag above it is, and
    // with the same id + name pair: the diver's own thread reads this
    // back as "Keiko kept your BCD at M", so a bundle without the
    // attribution would restore a sentence with nobody in it. The
    // item says which piece, which is what stops the sentence naming
    // the wrong one.
    { header: "fit_confirmed_at", in: "shop", value: (row) => row.fitConfirmedAt },
    { header: "fit_confirmed_by", in: "shop", value: (row) => row.fitConfirmedBy },
    {
      header: "fit_confirmed_by_name",
      in: "shop",
      value: (row, { personName }) =>
        row.fitConfirmedBy ? personName.get(row.fitConfirmedBy) : null,
    },
    { header: "fit_confirmed_item", in: "shop", value: (row) => row.fitConfirmedItem },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
    { header: "updated_at", in: "both", value: (row) => row.updatedAt },
  ],
  shop: { rows: ({ rentalFitRows }) => rentalFitRows, note: EXPORT_FILE_NOTES["rental_fit.csv"] },
  diver: {
    rows: ({ rentalFitRows }) => rentalFitRows,
    note: "This diver's rental kit and sizes on file.",
  },
});

export const GEAR_RESERVATIONS_CSV = sharedFile<ShopRow<"gearReservationRows">>({
  file: "gear_reservations.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "gear_item_id", in: "shop", value: (row) => row.gearItemId },
    {
      header: "gear_item_label",
      in: "both",
      value: (row, { gearItemLabel }) => gearItemLabel.get(row.gearItemId),
    },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    { header: "order_id", in: "both", value: (row) => row.orderId },
    { header: "person_id", in: "both", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { bookingPerson, personName }) =>
        nameOf(
          personName,
          row.personId ?? (row.bookingId ? bookingPerson.get(row.bookingId) : null),
        ),
    },
    { header: "reserved_from", in: "both", value: (row) => row.reservedFrom },
    { header: "reserved_until", in: "both", value: (row) => row.reservedUntil },
    { header: "checked_out_at", in: "both", value: (row) => row.checkedOutAt },
    { header: "returned_at", in: "both", value: (row) => row.returnedAt },
    { header: "return_outcome", in: "shop", value: (row) => row.returnOutcome },
    { header: "return_note", in: "shop", value: (row) => row.returnNote },
    { header: "dives_logged", in: "shop", value: (row) => row.divesLogged },
    { header: "fill_o2_percent", in: "both", value: (row) => row.fillO2Percent },
    { header: "fill_o2_clean_gap", in: "shop", value: (row) => row.fillO2CleanGap },
    { header: "fill_recorded_at", in: "both", value: (row) => row.fillRecordedAt },
    {
      header: "fill_recorded_by_person_id",
      in: "shop",
      value: (row) => row.fillRecordedByPersonId,
    },
    { header: "released_at", in: "both", value: (row) => row.releasedAt },
    { header: "released_by_person_id", in: "shop", value: (row) => row.releasedByPersonId },
    {
      header: "released_by_person_name",
      in: "shop",
      value: (row, { personName }) =>
        row.releasedByPersonId ? personName.get(row.releasedByPersonId) : null,
    },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ gearReservationRows }) => gearReservationRows,
    note: EXPORT_FILE_NOTES["gear_reservations.csv"],
  },
  diver: {
    rows: ({ gearReservationRows }) => gearReservationRows,
    note: "Rental gear reserved for this diver's own seats.",
  },
});

export const PRIOR_GEAR_ASSIGNMENTS_CSV = sharedFile<ShopRow<"priorGearAssignmentRows">>({
  file: "prior_gear_assignments.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "gear_item_id", in: "shop", value: (row) => row.gearItemId },
    {
      header: "gear_item_label",
      in: "both",
      value: (row, { gearItemLabel }) => gearItemLabel.get(row.gearItemId),
    },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "assigned_from", in: "both", value: (row) => row.assignedFrom },
    { header: "assigned_until", in: "both", value: (row) => row.assignedUntil },
    { header: "status_label", in: "both", value: (row) => row.statusLabel },
    { header: "source_reference", in: "shop", value: (row) => row.sourceReference },
    { header: "note", in: "shop", value: (row) => row.note },
    { header: "imported_at", in: "both", value: (row) => row.importedAt },
  ],
  shop: {
    rows: ({ priorGearAssignmentRows }) => priorGearAssignmentRows,
    note: EXPORT_FILE_NOTES["prior_gear_assignments.csv"],
  },
  diver: {
    rows: ({ priorGearAssignmentRows }) => priorGearAssignmentRows,
    note: "Past gear rentals the shop imported from its previous system for this diver.",
  },
});

export const CUSTOMER_GEAR_ITEMS_CSV = sharedFile<ShopRow<"customerGearItemRows">>({
  file: "customer_gear_items.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => personName.get(row.personId),
    },
    { header: "kind", in: "both", value: (row) => row.kind },
    { header: "brand_model", in: "both", value: (row) => row.brandModel },
    { header: "serial_number", in: "both", value: (row) => row.serialNumber },
    // Staff-typed free text that can name another diver: the shop's file only.
    { header: "note", in: "shop", value: (row) => row.note },
    { header: "service_due_on", in: "both", value: (row) => row.serviceDueOn },
    { header: "inspection_due_on", in: "both", value: (row) => row.inspectionDueOn },
    { header: "hydro_due_on", in: "both", value: (row) => row.hydroDueOn },
    { header: "deleted_at", in: "both", value: (row) => row.deletedAt },
    { header: "deleted_by_person_id", in: "shop", value: (row) => row.deletedByPersonId },
    {
      header: "deleted_by_name",
      in: "shop",
      value: (row, { personName }) =>
        row.deletedByPersonId ? personName.get(row.deletedByPersonId) : null,
    },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
    { header: "updated_at", in: "shop", value: (row) => row.updatedAt },
  ],
  shop: {
    rows: ({ customerGearItemRows }) => customerGearItemRows,
    note: EXPORT_FILE_NOTES["customer_gear_items.csv"],
  },
  diver: {
    rows: ({ customerGearItemRows }) => customerGearItemRows,
    note: "This diver's own gear the shop has on file, and when each piece is next due: a service date, or a cylinder's visual inspection and hydro test dates.",
  },
});

// Diver: The bench notes and the outcome note are deliberately absent: they are
// Diver: the shop's internal talk about a repair, written for a technician and
// Diver: never shown to a customer, and a diver's own bundle is what the shop
// Diver: hands *them*. The outcome itself — done, declined, unserviceable,
// Diver: condemned — is theirs to know.
export const WORK_ORDERS_CSV = sharedFile<ShopRow<"workOrderRows">>({
  file: "work_orders.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "number", in: "both", value: (row) => row.number },
    { header: "person_id", in: "shop", value: (row) => row.personId },
    {
      header: "person_name",
      in: "shop",
      value: (row, { personName }) => (row.personId ? personName.get(row.personId) : null),
    },
    { header: "gear_item_id", in: "shop", value: (row) => row.gearItemId },
    {
      header: "gear_item_label",
      in: "shop",
      value: (row, { gearItemLabel }) =>
        row.gearItemId ? gearItemLabel.get(row.gearItemId) : null,
    },
    { header: "status", in: "both", value: (row) => row.status },
    { header: "reported_problem", in: "both", value: (row) => row.reportedProblem },
    { header: "promised_on", in: "both", value: (row) => row.promisedOn },
    { header: "technician_person_id", in: "shop", value: (row) => row.technicianPersonId },
    {
      header: "technician_name",
      in: "shop",
      value: (row, { personName }) =>
        row.technicianPersonId ? personName.get(row.technicianPersonId) : null,
    },
    { header: "technician_notes", in: "shop", value: (row) => row.technicianNotes },
    { header: "work_performed", in: "both", value: (row) => row.workPerformed },
    { header: "received_at", in: "both", value: (row) => row.receivedAt },
    { header: "ready_at", in: "both", value: (row) => row.readyAt },
    { header: "picked_up_at", in: "both", value: (row) => row.pickedUpAt },
    { header: "outcome", in: "both", value: (row) => row.outcome },
    { header: "outcome_note", in: "shop", value: (row) => row.outcomeNote },
    { header: "outcome_recorded_at", in: "shop", value: (row) => row.outcomeRecordedAt },
    {
      header: "outcome_recorded_by_person_id",
      in: "shop",
      value: (row) => row.outcomeRecordedByPersonId,
    },
    {
      header: "outcome_recorded_by_name",
      in: "shop",
      value: (row, { personName }) =>
        row.outcomeRecordedByPersonId ? personName.get(row.outcomeRecordedByPersonId) : null,
    },
    { header: "unit_prior_status", in: "shop", value: (row) => row.unitPriorStatus },
    { header: "unit_prior_service_note", in: "shop", value: (row) => row.unitPriorServiceNote },
    { header: "deleted_at", in: "both", value: (row) => row.deletedAt },
    { header: "deleted_by_person_id", in: "shop", value: (row) => row.deletedByPersonId },
    { header: "created_at", in: "shop", value: (row) => row.createdAt },
    { header: "updated_at", in: "shop", value: (row) => row.updatedAt },
  ],
  shop: { rows: ({ workOrderRows }) => workOrderRows, note: EXPORT_FILE_NOTES["work_orders.csv"] },
  diver: {
    rows: ({ workOrderRows }) => workOrderRows,
    note: "Service tickets for this diver's own gear, with what was reported and what was done.",
  },
});

export const WORK_ORDER_LINES_CSV = sharedFile<ShopRow<"workOrderLineRows">>({
  file: "work_order_lines.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "work_order_id", in: "both", value: (row) => row.workOrderId },
    { header: "kind", in: "both", value: (row) => row.kind },
    // Staff-typed free text that can name another diver: the shop's file only.
    { header: "description", in: "shop", value: (row) => row.description },
    { header: "quantity_hundredths", in: "both", value: (row) => row.quantityHundredths },
    { header: "unit_amount_cents", in: "both", value: (row) => row.unitAmountCents },
    { header: "deleted_at", in: "both", value: (row) => row.deletedAt },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
    { header: "updated_at", in: "shop", value: (row) => row.updatedAt },
  ],
  shop: {
    rows: ({ workOrderLineRows }) => workOrderLineRows,
    note: EXPORT_FILE_NOTES["work_order_lines.csv"],
  },
  diver: {
    rows: ({ workOrderLineRows }) => workOrderLineRows,
    note: "The parts and labor on this diver's own service tickets, in the shop's currency's minor unit.",
  },
});

export const WORK_ORDER_CARE_CSV = sharedFile<ShopRow<"workOrderCareRows">>({
  file: "work_order_care.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "work_order_id", in: "both", value: (row) => row.workOrderId },
    { header: "customer_gear_item_id", in: "both", value: (row) => row.customerGearItemId },
    { header: "kind", in: "both", value: (row) => row.kind },
    { header: "passed", in: "both", value: (row) => row.passed },
    { header: "performed_on", in: "both", value: (row) => row.performedOn },
    { header: "next_due_on", in: "both", value: (row) => row.nextDueOn },
    { header: "next_due_dives", in: "shop", value: (row) => row.nextDueDives },
    { header: "created_at", in: "shop", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ workOrderCareRows }) => workOrderCareRows,
    note: EXPORT_FILE_NOTES["work_order_care.csv"],
  },
  diver: {
    rows: ({ workOrderCareRows }) => workOrderCareRows,
    note: "The checks recorded on this diver's own gear: which care, whether it passed, the day it was done and the next due date the technician confirmed.",
  },
});
