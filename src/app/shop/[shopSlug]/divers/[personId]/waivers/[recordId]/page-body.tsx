import Link from "next/link";
import { notFound } from "next/navigation";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { getSignedWaiverPage } from "@/features/waivers/signed-waiver-page";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import type { StaffPageBodyProps } from "../../../../_components/declare-staff-page";
import { MedicalAlertCard } from "./_components/MedicalAlertCard";
import { MedicalAnswers } from "./_components/MedicalAnswers";
import { MedicalStanding } from "./_components/MedicalStanding";
import { ShopAnswersCard } from "./_components/ShopAnswersCard";
import { signedWaiverView } from "./_components/signed-waiver-view";
import { showMedicalAlertOnRecordAction, showMedicalAnswersAction } from "./actions";

const ANSWER_WORDS = [
  "waiversStaff.record.answerYes",
  "waiversStaff.record.answerNo",
  "waiversStaff.record.showAnswers",
  "waiversStaff.record.showingAnswers",
  "waiversStaff.record.showAnswersHint",
  "waiversStaff.record.showAnswersFailed",
] as const;

/**
 * **The signed release itself**, what "View signed record" opens: the one place a staffer
 * reads what the diver actually signed and answered.
 *
 * A child of the diver's record, because a release is a fact about the
 * person. The release, its signature and its seal are open to every staff
 * member who reads that record. The questionnaire is not: an owner or
 * manager reads the physician's name and, by tapping "Show answers", every
 * answer (`can(…, "readMedicalAnswers")`, the same wall as the bulk export). The
 * tap's action puts who read them on the diver's trail, never
 * the render, which a prefetch or a reload would log for nobody. Everyone
 * else, and a manager before the tap, sees what the trip roster already
 * shows them, the prompts that flagged, which is what whoever records a
 * clearance needs to read. The physician's evaluation itself stays behind
 * its own door (`can(…, "readMedicalClearanceDocument")`), which this page only links
 * to. A seat still held over who is in it (H-20260724-one-person-per-email) shows no answers at all.
 */
export async function SignedWaiverPageBody({
  surface: { session, db, shop },
  params: { shopSlug, personId, recordId },
}: StaffPageBodyProps<{ shopSlug: string; personId: string; recordId: string }>) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  // What this reader may read comes from live roles; never the full
  // questionnaire on render — an owner or manager reads it by tapping "Show
  // answers", whose action records the read. The medical alert
  // is owner and manager only here: this page has no departure whose crew the
  // reader could be on.
  const record = await getSignedWaiverPage(db, {
    shopId: shop.id,
    personId,
    recordId,
    readerPersonId: session.user.personId,
  });
  if (!record) notFound();
  const {
    waiver,
    // The answers to the shop's own questions: every staff role reads them, as
    // they read the release (glossary *Shop question*).
    shopAnswers,
    can: {
      readMedicalAnswers: readsMedicalAnswers,
      openEvaluation: canOpenEvaluation,
      readMedicalAlert: readsMedicalAlert,
    },
  } = record;

  const { when, facts, flagged, noAnswersText, medicalLine } = signedWaiverView({
    waiver,
    readsMedicalAnswers,
    locale,
    timezone: shop.timezone,
    departure: (tripId, text) => (
      <Link href={shopPath(shopSlug, "trips", tripId)} className="text-primary hover:underline">
        {text}
      </Link>
    ),
    t,
  });
  const showsAnswers = readsMedicalAnswers && waiver.medicalAnswersOnFile;
  // A refusal retired off its seat (`retireMedicalRefusal`) is not replaced by anything yet: it
  // still blocks the diver, and saying "replaced" would read as void.
  const retiredRefusal =
    waiver.supersededAt && waiver.medicalClearanceDeclinedAt && !waiver.medicalClearedAt;
  return (
    <StaffPage width="reading">
      <ShopPageHeader
        eyebrow={waiver.personName}
        title={t("waiversStaff.record.title")}
        actions={
          // The release prints as its own sheet; this screen does not.
          <Link
            href={shopPath(shopSlug, "divers", waiver.personId, "waivers", waiver.id, "print")}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("waiversStaff.record.print")}
          </Link>
        }
      />
      {waiver.supersededAt ? (
        <p className="mt-4 text-sm text-muted">
          {retiredRefusal
            ? t("waiversStaff.record.newWaiverSent", { date: when(waiver.supersededAt) })
            : t("waiversStaff.record.replaced", { date: when(waiver.supersededAt) })}
        </p>
      ) : null}
      <div className="mt-8 space-y-10">
        <SectionCard>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_1fr]">
            {facts.map((fact) => (
              <div key={fact.label} className="contents">
                <dt className="text-muted">{fact.label}</dt>
                <dd className="-mt-2 font-medium [overflow-wrap:anywhere] sm:mt-0">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </SectionCard>

        <SectionCard title={t("waiversStaff.record.medicalHeading")}>
          <MedicalStanding
            line={medicalLine}
            waiver={waiver}
            canOpenEvaluation={canOpenEvaluation}
            t={t}
          />
          <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={ANSWER_WORDS}>
            <MedicalAnswers
              flagged={flagged}
              show={
                showsAnswers
                  ? showMedicalAnswersAction.bind(null, {
                      personId: waiver.personId,
                      recordId: waiver.id,
                    })
                  : undefined
              }
              emptyText={noAnswersText}
            />
          </StaffIntlProvider>
        </SectionCard>

        {shopAnswers ? (
          <ShopAnswersCard
            shopAnswers={shopAnswers.shopAnswers}
            versionAsked={shopAnswers.versionAsked}
            notOnThisRelease={shopAnswers.notOnThisRelease}
            erasedAt={shopAnswers.erasedAt}
            signatureMethod={waiver.signatureMethod}
            templateVersion={waiver.templateVersion}
            signedAt={waiver.signedAt}
            identityHeld={shopAnswers.identityHeld}
            locale={locale}
            timezone={shop.timezone}
            t={t}
          />
        ) : null}

        <MedicalAlertCard
          onFile={waiver.medicalAlertOnFile}
          show={
            readsMedicalAlert && waiver.medicalAlertOnFile
              ? showMedicalAlertOnRecordAction.bind(null, {
                  personId: waiver.personId,
                  recordId: waiver.id,
                })
              : undefined
          }
          identityHeld={waiver.identityHeld}
          erasedAt={waiver.erasedAt}
          signatureMethod={waiver.signatureMethod}
          locale={locale}
          timezone={shop.timezone}
          t={t}
        />

        <SectionCard title={t("waiversStaff.record.releaseHeading")}>
          <p className="text-sm whitespace-pre-wrap text-muted">{waiver.templateBody}</p>
        </SectionCard>
      </div>
    </StaffPage>
  );
}
