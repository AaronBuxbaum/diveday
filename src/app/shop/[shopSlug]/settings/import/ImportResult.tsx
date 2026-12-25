"use client";

import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { ShopNotice } from "@/components/ui/outcome";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { cachedListFormat } from "@/lib/time/intl-cache";
import type { ImportActionState } from "./actions";

/** What an import did, in the staffer's words, once the action has answered. */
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
  const { summary } = state;
  return (
    <div className="mt-6">
      <ShopNotice tone={(summary.identityConflicts ?? 0) > 0 ? "warning" : "success"} persistent>
        <p className="font-medium">
          {t("settings.import.wizard.result.summary", {
            addedPart: t("settings.import.wizard.result.summaryAdded", {
              added: summary.peopleCreated,
            }),
            updatedPart: t("settings.import.wizard.result.summaryUpdated", {
              updated: summary.peopleUpdated,
            }),
          })}
        </p>
        {(summary.identityConflicts ?? 0) > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.identityConflicts", {
              count: summary.identityConflicts ?? 0,
            })}
          </p>
        ) : null}
        <CardsLine summary={summary} locale={locale} />
        {summary.cardsHeldByAnotherDiver > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.cardsHeldByAnother", {
              count: summary.cardsHeldByAnotherDiver,
            })}
          </p>
        ) : null}
        {summary.specialtyAdded > 0 ? (
          <p className="mt-1 text-sm">{t("settings.import.wizard.result.specialtyGateNote")}</p>
        ) : null}
        {summary.waiversAdded +
          summary.waiversSkippedExisting +
          summary.waiversSkippedMedicalHold +
          summary.waiversSkippedNoTemplate >
        0 ? (
          <WaiversLine summary={summary} />
        ) : null}
        {summary.visitsAdded + summary.visitsSkippedExisting > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.visitsLine", { count: summary.visitsAdded })}
            {summary.visitsSkippedExisting > 0
              ? t("settings.import.wizard.result.visitsSkippedNote", {
                  count: summary.visitsSkippedExisting,
                })
              : ""}
          </p>
        ) : null}
        {summary.paymentHistoryAdded + summary.paymentHistorySkippedExisting > 0 ? (
          <PaymentHistoryLine summary={summary} />
        ) : null}
        {summary.notesAdded > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.notesLine", { count: summary.notesAdded })}
          </p>
        ) : null}
        {summary.sizesDeclined > 0 ? (
          <p className="mt-1 text-sm">
            {t("settings.import.wizard.result.sizesDeclinedLine", {
              count: summary.sizesDeclined,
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

function CardsLine({ summary, locale }: { summary: ImportSummary; locale: string }) {
  const t = useStaffTranslations();
  return (
    <p className="mt-1 text-sm">
      {t("settings.import.wizard.result.cardsLine", {
        count: summary.cardsAdded + summary.specialtyAdded + summary.nitroxAdded,
        cards: cachedListFormat(locale, { style: "long", type: "conjunction" }).format([
          t("settings.import.wizard.result.cardsCertifications", {
            count: summary.cardsAdded,
          }),
          t("settings.import.wizard.result.cardsSpecialty", {
            count: summary.specialtyAdded,
          }),
          t("settings.import.wizard.result.cardsNitrox", { count: summary.nitroxAdded }),
        ]),
      })}
      {summary.rowsMerged > 0
        ? t("settings.import.wizard.result.rowsMergedNote", { count: summary.rowsMerged })
        : ""}
      {summary.cardsSkippedExisting +
        summary.specialtySkippedExisting +
        summary.nitroxSkippedExisting >
      0
        ? t("settings.import.wizard.result.cardsSkippedNote", {
            count:
              summary.cardsSkippedExisting +
              summary.specialtySkippedExisting +
              summary.nitroxSkippedExisting,
          })
        : ""}
      {summary.rowsSkipped > 0
        ? t("settings.import.wizard.result.rowsSkippedNote", {
            count: summary.rowsSkipped,
          })
        : ""}
    </p>
  );
}

function WaiversLine({ summary }: { summary: ImportSummary }) {
  const t = useStaffTranslations();
  return (
    <p className="mt-1 text-sm">
      {t("settings.import.wizard.result.waiversLine", { count: summary.waiversAdded })}
      {summary.waiversSkippedExisting > 0
        ? t("settings.import.wizard.result.waiversSkippedExistingNote", {
            count: summary.waiversSkippedExisting,
          })
        : ""}
      {summary.waiversSkippedMedicalHold > 0
        ? t("settings.import.wizard.result.waiversSkippedMedicalHoldNote", {
            count: summary.waiversSkippedMedicalHold,
          })
        : ""}
      {summary.waiversSkippedNoTemplate > 0
        ? t("settings.import.wizard.result.waiversSkippedNoTemplateNote", {
            count: summary.waiversSkippedNoTemplate,
          })
        : ""}
      {summary.waiverDocumentsFailed > 0
        ? t("settings.import.wizard.result.waiverDocumentsFailedNote", {
            count: summary.waiverDocumentsFailed,
          })
        : ""}
    </p>
  );
}

function PaymentHistoryLine({ summary }: { summary: ImportSummary }) {
  const t = useStaffTranslations();
  return (
    <p className="mt-1 text-sm">
      {t("settings.import.wizard.result.paymentHistoryLine", {
        count: summary.paymentHistoryAdded,
      })}
      {summary.paymentHistorySkippedExisting > 0
        ? t("settings.import.wizard.result.paymentHistorySkippedNote", {
            count: summary.paymentHistorySkippedExisting,
          })
        : ""}
      {summary.receiptDocumentsFailed > 0
        ? t("settings.import.wizard.result.receiptDocumentsFailedNote", {
            count: summary.receiptDocumentsFailed,
          })
        : ""}
    </p>
  );
}

type ImportSummary = Extract<ImportActionState, { status: "done" }>["summary"];
