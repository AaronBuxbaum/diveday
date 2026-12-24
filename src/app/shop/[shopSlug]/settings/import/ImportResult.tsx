"use client";

import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { ShopNotice } from "@/components/ui/outcome";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { cachedListFormat } from "@/lib/time/intl-cache";
import type { ImportActionState } from "./actions";

/** What an import did, in the staffer's words, once the action has answered. */
// length-ok: over the limit when the rule was set
export function ImportResult({
  state,
  locale,
  diversHref,
}: {
  state: Extract<ImportActionState, { status: "done" }>;
  locale: string;
  diversHref: string;
}) {
  const t = useStaffTranslations();
  return (
    <div className="mt-6">
      <ShopNotice
        tone={(state.summary.identityConflicts ?? 0) > 0 ? "warning" : "success"}
        persistent
      >
        <p className="font-medium">
          {t("settings.import.wizard.result.summary", {
            addedPart: t("settings.import.wizard.result.summaryAdded", {
              added: state.summary.peopleCreated,
            }),
            updatedPart: t("settings.import.wizard.result.summaryUpdated", {
              updated: state.summary.peopleUpdated,
            }),
          })}
        </p>
        {(state.summary.identityConflicts ?? 0) > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.identityConflicts", {
              count: state.summary.identityConflicts ?? 0,
            })}
          </p>
        ) : null}
        <p className="mt-1 text-sm">
          {t("settings.import.wizard.result.cardsLine", {
            count:
              state.summary.cardsAdded + state.summary.specialtyAdded + state.summary.nitroxAdded,
            cards: cachedListFormat(locale, { style: "long", type: "conjunction" }).format([
              t("settings.import.wizard.result.cardsCertifications", {
                count: state.summary.cardsAdded,
              }),
              t("settings.import.wizard.result.cardsSpecialty", {
                count: state.summary.specialtyAdded,
              }),
              t("settings.import.wizard.result.cardsNitrox", { count: state.summary.nitroxAdded }),
            ]),
          })}
          {state.summary.rowsMerged > 0
            ? t("settings.import.wizard.result.rowsMergedNote", { count: state.summary.rowsMerged })
            : ""}
          {state.summary.cardsSkippedExisting +
            state.summary.specialtySkippedExisting +
            state.summary.nitroxSkippedExisting >
          0
            ? t("settings.import.wizard.result.cardsSkippedNote", {
                count:
                  state.summary.cardsSkippedExisting +
                  state.summary.specialtySkippedExisting +
                  state.summary.nitroxSkippedExisting,
              })
            : ""}
          {state.summary.rowsSkipped > 0
            ? t("settings.import.wizard.result.rowsSkippedNote", {
                count: state.summary.rowsSkipped,
              })
            : ""}
        </p>
        {state.summary.cardsHeldByAnotherDiver > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.cardsHeldByAnother", {
              count: state.summary.cardsHeldByAnotherDiver,
            })}
          </p>
        ) : null}
        {state.summary.specialtyAdded > 0 ? (
          <p className="mt-1 text-sm">{t("settings.import.wizard.result.specialtyGateNote")}</p>
        ) : null}
        {state.summary.waiversAdded +
          state.summary.waiversSkippedExisting +
          state.summary.waiversSkippedMedicalHold +
          state.summary.waiversSkippedNoTemplate >
        0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.waiversLine", { count: state.summary.waiversAdded })}
            {state.summary.waiversSkippedExisting > 0
              ? t("settings.import.wizard.result.waiversSkippedExistingNote", {
                  count: state.summary.waiversSkippedExisting,
                })
              : ""}
            {state.summary.waiversSkippedMedicalHold > 0
              ? t("settings.import.wizard.result.waiversSkippedMedicalHoldNote", {
                  count: state.summary.waiversSkippedMedicalHold,
                })
              : ""}
            {state.summary.waiversSkippedNoTemplate > 0
              ? t("settings.import.wizard.result.waiversSkippedNoTemplateNote", {
                  count: state.summary.waiversSkippedNoTemplate,
                })
              : ""}
            {state.summary.waiverDocumentsFailed > 0
              ? t("settings.import.wizard.result.waiverDocumentsFailedNote", {
                  count: state.summary.waiverDocumentsFailed,
                })
              : ""}
          </p>
        ) : null}
        {state.summary.visitsAdded + state.summary.visitsSkippedExisting > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.visitsLine", { count: state.summary.visitsAdded })}
            {state.summary.visitsSkippedExisting > 0
              ? t("settings.import.wizard.result.visitsSkippedNote", {
                  count: state.summary.visitsSkippedExisting,
                })
              : ""}
          </p>
        ) : null}
        {state.summary.paymentHistoryAdded + state.summary.paymentHistorySkippedExisting > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.paymentHistoryLine", {
              count: state.summary.paymentHistoryAdded,
            })}
            {state.summary.paymentHistorySkippedExisting > 0
              ? t("settings.import.wizard.result.paymentHistorySkippedNote", {
                  count: state.summary.paymentHistorySkippedExisting,
                })
              : ""}
            {state.summary.receiptDocumentsFailed > 0
              ? t("settings.import.wizard.result.receiptDocumentsFailedNote", {
                  count: state.summary.receiptDocumentsFailed,
                })
              : ""}
          </p>
        ) : null}
        {state.summary.notesAdded > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.notesLine", { count: state.summary.notesAdded })}
          </p>
        ) : null}
        {state.summary.sizesDeclined > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.sizesDeclinedLine", {
              count: state.summary.sizesDeclined,
            })}
          </p>
        ) : null}
        <Link
          href={diversHref}
          className={buttonClass({ variant: "secondary", size: "sm", className: "mt-3" })}
        >
          {t("settings.import.wizard.result.seeRoster")}
        </Link>
      </ShopNotice>
    </div>
  );
}
