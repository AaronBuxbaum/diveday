import type { Metadata } from "next";
import { connection } from "next/server";
import { EntryShell } from "@/components/account/EntryShell";
import { DeadLink } from "@/components/DeadLink";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import {
  ChoiceFieldset,
  ChoicePill,
  controlClass,
  DateField,
  Field,
  FieldGrid,
  FormStatus,
} from "@/components/ui/form";
import { getDb } from "@/db/client";
import { GROUP_RENTABLE_KINDS } from "@/features/groups/diver-status";
import { GROUP_TEXT_MAX } from "@/features/groups/group-forms";
import { readDiverAnswers } from "@/features/groups/group-list";
import { diverTranslator } from "@/i18n/messages";
import {
  DIVER_CERTIFICATION_AGENCY_KEYS,
  DIVER_CERTIFICATION_LEVEL_KEYS,
} from "@/i18n/readiness-labels";
import { requestLocale } from "@/i18n/request";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";
import { CERTIFICATION_AGENCIES } from "@/lib/certifications/certification-options";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";
import { calendarDateInTimezone, formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { GAP_KEYS, GEAR_KEYS } from "../../_group/group-words";
import { saveAnswersAction } from "./actions";

export const metadata: Metadata = {
  title: "Your answers for the boat — DiveDay",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export const instant = true;

const SIZES = ["XS", "S", "M", "L", "XL", "XXL"];

/**
 * **A diver's own answers** (glossary, "Group list"): what the boat asks of
 * everyone it carries, behind the diver's own emailed link. Every answer may
 * stay blank; the leader sees what is still missing, never the answers.
 *
 * The sizes open under "I'm renting some" by CSS alone (`group-has-…`), so the
 * page needs no script of its own.
 */
export default async function AnswersPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  await connection();
  const [{ token }, { saved, error }] = await Promise.all([params, searchParams]);
  const locale = await requestLocale();
  const t = diverTranslator(locale);
  const found = await readDiverAnswers(await getDb(), token);
  if (!found) return <DeadLink t={t} next={t("groupList.deadLinkNext")} />;
  const { list, diver, status, gaps } = found;
  const savedText = saved
    ? status === "ready"
      ? t("groupList.answers.savedReady")
      : t("groupList.answers.savedMissing", {
          items: gaps.map((gap) => t(GAP_KEYS[gap])).join(", "),
        })
    : null;
  const errorText = error
    ? error.startsWith("fullName")
      ? t("groupList.errors.required")
      : t("groupList.answers.lastDiveInvalid")
    : null;
  const gear = diver.rents === null ? "" : diver.rents.length === 0 ? "own" : "rent";
  const thisMonth = calendarDateInTimezone(nowDate(), "UTC").slice(0, 7);
  return (
    <div className="flex flex-1 flex-col">
      <EntryShell
        wordmark
        width="lg"
        eyebrow={t("groupList.answers.eyebrow", { group: list.name })}
        title={t("groupList.answers.title", { name: diver.fullName })}
        description={t("groupList.answers.description", {
          date: formatCalendarDate(list.tripDate, locale),
          place: list.place,
          leader: list.leaderName,
        })}
        footer={<p>{t("groupList.answers.footer", { leader: list.leaderName })}</p>}
      >
        <form action={saveAnswersAction.bind(null, token)} className="flex flex-col gap-7">
          <FormStatus tone="success" occurrenceKey={saved}>
            {savedText}
          </FormStatus>
          <FormStatus occurrenceKey={error}>{errorText}</FormStatus>

          <Field label={t("groupList.answers.fullName")}>
            <input
              name="fullName"
              required
              maxLength={GROUP_TEXT_MAX}
              autoComplete="name"
              defaultValue={diver.fullName}
              className={controlClass}
            />
          </Field>

          <ChoiceFieldset
            legend={t("groupList.answers.cardTitle")}
            bodyClassName="flex flex-col gap-3"
          >
            <FieldGrid columns={2}>
              <Field label={t("groupList.answers.cardAgency")}>
                <select
                  name="cardAgency"
                  defaultValue={diver.cardAgency ?? ""}
                  className={controlClass}
                >
                  <option value="">{t("groupList.answers.choose")}</option>
                  {CERTIFICATION_AGENCIES.map((agency) => (
                    <option key={agency} value={agency}>
                      {t(DIVER_CERTIFICATION_AGENCY_KEYS[agency])}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t("groupList.answers.cardLevel")}>
                <select
                  name="cardLevel"
                  defaultValue={diver.cardLevel ?? ""}
                  className={controlClass}
                >
                  <option value="">{t("groupList.answers.choose")}</option>
                  {CERTIFICATION_LEVELS.map((level) => (
                    <option key={level} value={level}>
                      {t(DIVER_CERTIFICATION_LEVEL_KEYS[level])}
                    </option>
                  ))}
                </select>
              </Field>
            </FieldGrid>
            <Field label={t("groupList.answers.cardNumber")} hint={t("common.optional")}>
              <input
                name="cardNumber"
                maxLength={60}
                autoComplete="off"
                defaultValue={diver.cardNumber ?? ""}
                className={controlClass}
              />
            </Field>
          </ChoiceFieldset>

          <ChoiceFieldset
            legend={t("groupList.answers.nitrox")}
            bodyClassName="grid grid-cols-2 gap-2"
          >
            <ChoicePill
              type="radio"
              name="nitrox"
              value="yes"
              size="md"
              defaultChecked={diver.nitrox === true}
            >
              {t("groupList.answers.nitroxYes")}
            </ChoicePill>
            <ChoicePill
              type="radio"
              name="nitrox"
              value="no"
              size="md"
              defaultChecked={diver.nitrox === false}
            >
              {t("groupList.answers.nitroxNo")}
            </ChoicePill>
          </ChoiceFieldset>

          <Field label={t("groupList.answers.lastDive")} hint={t("groupList.answers.lastDiveHint")}>
            <DateField
              name="lastDiveMonth"
              type="month"
              max={thisMonth}
              defaultValue={diver.lastDiveMonth?.slice(0, 7) ?? ""}
            />
          </Field>

          <div className="group/gear flex flex-col gap-3">
            <ChoiceFieldset
              legend={t("groupList.answers.gearTitle")}
              bodyClassName="grid gap-2 sm:grid-cols-2"
            >
              <ChoicePill
                type="radio"
                name="gear"
                value="own"
                size="md"
                defaultChecked={gear === "own"}
              >
                {t("groupList.answers.gearOwn")}
              </ChoicePill>
              <ChoicePill
                type="radio"
                name="gear"
                value="rent"
                size="md"
                defaultChecked={gear === "rent"}
              >
                {t("groupList.answers.gearRent")}
              </ChoicePill>
            </ChoiceFieldset>
            <div className="hidden flex-col gap-4 group-has-[input[value=rent]:checked]/gear:flex">
              <ChoiceFieldset
                legend={t("groupList.answers.rentsLegend")}
                bodyClassName="grid grid-cols-2 gap-2"
              >
                {GROUP_RENTABLE_KINDS.map((kind) => {
                  const key = GEAR_KEYS[kind];
                  return key ? (
                    <ChoicePill
                      key={kind}
                      type="checkbox"
                      name="rents"
                      value={kind}
                      defaultChecked={diver.rents?.includes(kind) ?? false}
                    >
                      {t(key)}
                    </ChoicePill>
                  ) : null;
                })}
              </ChoiceFieldset>
              <FieldGrid columns={2}>
                <Field label={t("rental.bcdSize")}>
                  <select
                    name="bcdSize"
                    defaultValue={diver.bcdSize ?? ""}
                    className={controlClass}
                  >
                    <option value="">{t("groupList.answers.choose")}</option>
                    {SIZES.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t("rental.wetsuitSize")}>
                  <select
                    name="wetsuitSize"
                    defaultValue={diver.wetsuitSize ?? ""}
                    className={controlClass}
                  >
                    <option value="">{t("groupList.answers.choose")}</option>
                    {SIZES.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={t("rental.bootSize")} hint={t("common.optional")}>
                  <input
                    name="bootSize"
                    maxLength={RENTAL_FIT_TEXT_LIMITS.size}
                    defaultValue={diver.bootSize ?? ""}
                    placeholder={t("rental.finSizePlaceholder")}
                    className={controlClass}
                  />
                </Field>
                <Field label={t("rental.finSize")} hint={t("common.optional")}>
                  <input
                    name="finSize"
                    maxLength={RENTAL_FIT_TEXT_LIMITS.size}
                    defaultValue={diver.finSize ?? ""}
                    placeholder={t("rental.finSizePlaceholder")}
                    className={controlClass}
                  />
                </Field>
              </FieldGrid>
            </div>
          </div>

          <Field label={t("rental.weightSetup")} hint={t("common.optional")}>
            <input
              name="weightPreference"
              maxLength={RENTAL_FIT_TEXT_LIMITS.weightPreference}
              defaultValue={diver.weightPreference ?? ""}
              placeholder={t("rental.weightPlaceholder")}
              className={controlClass}
            />
          </Field>

          <ChoiceFieldset
            legend={t("groupList.answers.emergencyTitle")}
            bodyClassName="flex flex-col gap-3"
          >
            <FieldGrid columns={2}>
              <Field label={t("groupList.answers.emergencyName")} hint={t("common.optional")}>
                <input
                  name="emergencyName"
                  maxLength={GROUP_TEXT_MAX}
                  defaultValue={diver.emergencyName ?? ""}
                  className={controlClass}
                />
              </Field>
              <Field label={t("groupList.answers.emergencyPhone")} hint={t("common.optional")}>
                <input
                  name="emergencyPhone"
                  type="tel"
                  maxLength={40}
                  defaultValue={diver.emergencyPhone ?? ""}
                  className={controlClass}
                />
              </Field>
            </FieldGrid>
          </ChoiceFieldset>

          <SubmitButton
            pendingLabel={t("words.busy.saving")}
            className={buttonClass({ variant: "primary" })}
          >
            {t("groupList.answers.submit")}
          </SubmitButton>
        </form>
      </EntryShell>
    </div>
  );
}
