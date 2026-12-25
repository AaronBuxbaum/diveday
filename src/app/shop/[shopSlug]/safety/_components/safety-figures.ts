import type { getSafetyPage, SafetyMonth } from "@/features/safety/safety-report";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { MonthFigure } from "../../reports/_components/MonthFigures";
import { crewSafetyValue } from "./crew-safety-value";

/** How the year's months add up, or null for one month. */
type SafetyYearMonths = Awaited<ReturnType<typeof getSafetyPage>>["yearMonths"];

/** The record's six figures, worded for a month or for a year. */
export function safetyFigures({
  t,
  safety,
  yearMonths,
  isYear,
  filed,
  drafts,
  activityHref,
}: {
  t: StaffTranslator;
  safety: SafetyMonth;
  yearMonths: SafetyYearMonths;
  isYear: boolean;
  filed: number;
  drafts: number;
  activityHref: string;
}): MonthFigure[] {
  const crew = crewSafetyValue(safety, t);
  return [
    {
      key: "rollCalls",
      label: t("incidents.safety.rollCalls"),
      value: t("incidents.safety.rollCallsValue", {
        closed: safety.rollCallsClosed,
        back: safety.departuresBack,
      }),
      detail: isYear
        ? safety.openRollCalls.length > 0
          ? t("incidents.safety.year.rollCallsOpen", {
              open: safety.openRollCalls.filter((row) => row.closure === "open").length,
              none: safety.openRollCalls.filter((row) => row.closure === "none").length,
            })
          : undefined
        : t("incidents.safety.rollCallsDetail", { back: safety.departuresBack }),
      detailTone: safety.openRollCalls.length > 0 ? "attention" : "quiet",
    },
    {
      key: "boarded",
      label: t("incidents.safety.boarded"),
      value: String(safety.boardedAtDock),
      detail:
        !isYear || safety.unmarkedAtDock > 0
          ? t("incidents.safety.boardedDetail", {
              count: safety.unmarkedAtDock,
            })
          : undefined,
      detailTone: safety.unmarkedAtDock > 0 ? "attention" : "quiet",
    },
    {
      key: "certOverrides",
      label: t("incidents.safety.certOverrides"),
      value: String(safety.certOverrides),
      link: isYear
        ? undefined
        : {
            href: activityHref,
            label: t("incidents.safety.certOverridesLink"),
          },
    },
    {
      key: "crew",
      label: t("incidents.safety.crew"),
      value: crew.value,
      detail: crew.detail,
      detailTone: crew.attention ? "attention" : "quiet",
    },
    // **A boat nobody is recorded driving is a figure, not a silence**: such a departure never
    // reaches the crew check, so the tile beside it read "0 of 0" for the emptiest record.
    safety.noCrewOnRecord
      ? {
          key: "noCrew",
          label: t("incidents.safety.noCrew"),
          value: "—",
          detail: t(isYear ? "incidents.safety.year.noCrewNone" : "incidents.safety.noCrewNone"),
          detailTone: "quiet",
        }
      : {
          key: "noCrew",
          label: t("incidents.safety.noCrew"),
          value: String(safety.noCrewDepartures.length),
          ...noCrewDetail({ safety, yearMonths, isYear, t }),
        },
    {
      key: "incidents",
      label: t("incidents.safety.incidents"),
      value: t("incidents.safety.incidentsValue", {
        filed,
        drafts,
      }),
    },
  ];
}

/** The departures with no crew on record, and in a year the months that had none at all. */
function noCrewDetail({
  safety,
  yearMonths,
  isYear,
  t,
}: {
  safety: SafetyMonth;
  yearMonths: SafetyYearMonths;
  isYear: boolean;
  t: StaffTranslator;
}): Pick<MonthFigure, "detail" | "detailTone"> {
  const parts = [
    safety.noCrewDepartures.length > 0
      ? t(isYear ? "incidents.safety.year.noCrewDetail" : "incidents.safety.noCrewDetail", {
          back: safety.boatsBack,
        })
      : null,
    yearMonths && yearMonths.monthsWithoutCrew > 0
      ? t("incidents.safety.year.noCrewMonths", {
          none: yearMonths.monthsWithoutCrew,
          months: yearMonths.monthsBack,
        })
      : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return {};
  return {
    detail: parts.join(" · "),
    detailTone: safety.noCrewDepartures.length > 0 ? "attention" : "quiet",
  };
}
