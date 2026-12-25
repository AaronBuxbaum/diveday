import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { shopFile } from "./shared-files";
import { COURSE_FORM_RECORDS_CSV, WAIVER_RECORDS_CSV } from "./shared-form-files";
import type { ShopExportContext } from "./shop-context";
import type { ExportFileSpec } from "./tables";

export const SIGNED_FORM_FILES: ExportFileSpec<ShopExportContext>[] = [
  {
    file: "waiver_templates.csv",
    header: [
      "id",
      "title",
      "version",
      "material_generation",
      "deleted_at",
      "created_at",
      "body",
      "questions",
    ],
    rows: ({ templateRows }) =>
      templateRows.map((row) => [
        row.id,
        row.title,
        row.version,
        row.materialGeneration,
        row.deletedAt,
        row.createdAt,
        row.body,
        // The shop's own questions on this version, as JSON: part of the
        // version, so a restore that lost them would pin every record to a
        // version that asked nothing (glossary *Shop question*).
        JSON.stringify(row.questions),
      ]),
    note: EXPORT_FILE_NOTES["waiver_templates.csv"],
  },
  {
    file: "waiver_materiality_decisions.csv",
    header: [
      "id",
      "template_id",
      "template_title",
      "material",
      "actor_person_id",
      "actor_name",
      "decided_at",
    ],
    rows: ({ personName, templateRows, waiverMaterialityRows }) =>
      waiverMaterialityRows.map((row) => [
        row.id,
        row.templateId,
        templateRows.find((template) => template.id === row.templateId)?.title,
        row.material,
        row.actorPersonId,
        row.actorPersonId ? personName.get(row.actorPersonId) : null,
        row.decidedAt,
      ]),
    note: EXPORT_FILE_NOTES["waiver_materiality_decisions.csv"],
  },
  shopFile(WAIVER_RECORDS_CSV),
  {
    // The shop's own record of who looked into a broken seal. The state
    // digest is keyed with this installation's seal key
    // and means nothing elsewhere, so it stays behind.
    file: "waiver_seal_acknowledgements.csv",
    header: [
      "id",
      "waiver_record_id",
      "note",
      "acknowledged_by_person_id",
      "acknowledged_by_name",
      "acknowledged_at",
    ],
    rows: ({ personName, waiverSealAcknowledgementRows }) =>
      waiverSealAcknowledgementRows.map((row) => [
        row.id,
        row.waiverRecordId,
        row.note,
        row.acknowledgedByPersonId,
        personName.get(row.acknowledgedByPersonId),
        row.acknowledgedAt,
      ]),
    note: EXPORT_FILE_NOTES["waiver_seal_acknowledgements.csv"],
  },
  {
    file: "course_forms.csv",
    header: ["id", "title", "current_version", "medical_screening", "deleted_at", "created_at"],
    rows: ({ courseFormRows, courseFormVersionRows }) =>
      courseFormRows.map((row) => {
        const latest = courseFormVersionRows
          .filter((version) => version.formId === row.id)
          .reduce<(typeof courseFormVersionRows)[number] | undefined>(
            (newest, version) => (!newest || version.version > newest.version ? version : newest),
            undefined,
          );
        return [
          row.id,
          latest?.title,
          latest?.version,
          row.medicalScreening,
          row.deletedAt,
          row.createdAt,
        ];
      }),
    note: EXPORT_FILE_NOTES["course_forms.csv"],
  },
  {
    file: "course_form_versions.csv",
    header: [
      "id",
      "form_id",
      "version",
      "title",
      "created_by_person_id",
      "created_by_name",
      "created_at",
      "body",
    ],
    rows: ({ personName, courseFormVersionRows }) =>
      courseFormVersionRows.map((row) => [
        row.id,
        row.formId,
        row.version,
        row.title,
        row.createdByPersonId,
        row.createdByPersonId ? personName.get(row.createdByPersonId) : null,
        row.createdAt,
        row.body,
      ]),
    note: EXPORT_FILE_NOTES["course_form_versions.csv"],
  },
  {
    file: "course_form_requirements.csv",
    header: ["id", "course_id", "form_id", "position", "max_age_years", "deleted_at", "created_at"],
    rows: ({ courseFormRequirementRows }) =>
      courseFormRequirementRows.map((row) => [
        row.id,
        row.courseId,
        row.formId,
        row.position,
        row.maxAgeYears,
        row.deletedAt,
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["course_form_requirements.csv"],
  },
  shopFile(COURSE_FORM_RECORDS_CSV),
];
