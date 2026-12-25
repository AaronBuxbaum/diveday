import type { ComponentProps } from "react";
import type { ExecutedDive } from "@/db/schema";
import type { listTripDives } from "@/db/trips/trips";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { type DepthUnit, depthInUnit } from "@/lib/sites/depth-units";
import { formatTime, formatTimeRange } from "@/lib/time/format";
import type { ExecutedDiveLog } from "./ExecutedDiveLog";

type ExecutedDiveLogProps = ComponentProps<typeof ExecutedDiveLog>;

/**
 * The one line a collapsed dive shows: "Dive 1 — not recorded yet", or
 * "Dive 1 — Molasses Reef, 18 m, 8:05 – 8:47".
 *
 * Composed here rather than in the component for the reason `diveLabel` is: it
 * needs the translator, the shop's depth unit and the shop's zone, and
 * `ExecutedDiveLog` is a Client Component with none of them.
 *
 * Every part is optional except the site, which always resolves — a saved row
 * with no actual site means staff recorded it as unknown, and that is itself
 * the answer. A part nobody entered is simply absent; the line never invents a
 * dash or a zero to stand in for it.
 */
export function executedDiveSummary({
  diveLabel,
  row,
  locale,
  timeZone,
  depthUnit,
  t,
}: {
  diveLabel: string;
  row?: { executed: ExecutedDive; actualSite: { id: string; name: string } | null };
  locale: string;
  timeZone: string;
  depthUnit: DepthUnit;
  t: StaffTranslator;
}): string {
  if (!row) return t("manifest.executedDive.summaryNotRecorded", { dive: diveLabel });
  const parts: string[] = [row.actualSite?.name ?? t("manifest.executedDive.siteUnknown")];
  const depth = row.executed.maxDepthMeters;
  if (depth != null && !row.executed.notRecorded.includes("depth")) {
    parts.push(
      t("manifest.executedDive.summaryDepth", {
        depth: depthInUnit(depth, depthUnit),
        unit: depthUnit === "feet" ? "ft" : "m",
      }),
    );
  }
  const { enteredAt, exitedAt } = row.executed;
  if (enteredAt && exitedAt) {
    parts.push(formatTimeRange(enteredAt, exitedAt, locale, timeZone));
  } else if (enteredAt) {
    parts.push(formatTime(enteredAt, locale, timeZone));
  }
  return t("manifest.executedDive.summaryRecorded", {
    dive: diveLabel,
    detail: parts.join(", "),
  });
}

/**
 * The plan as the dive log opens it: each planned dive with its site, its
 * label, and the one line it shows collapsed — "not recorded yet", or what the
 * crew recorded against it.
 */
function executedDivePlanned({
  plannedDives,
  diveCount,
  executedDives,
  locale,
  timeZone,
  depthUnit,
  t,
}: {
  plannedDives: Awaited<ReturnType<typeof listTripDives>>;
  /** The trip's planned dive count, when some dives may have no plan row. */
  diveCount?: number;
  executedDives: ReadonlyArray<{
    executed: ExecutedDive;
    actualSite: { id: string; name: string } | null;
  }>;
  locale: string;
  timeZone: string;
  depthUnit: DepthUnit;
  t: StaffTranslator;
}) {
  // A dive the trip counts but has no plan row for (no site chosen) is still
  // a dive the crew can log.
  const planned: { diveNumber: number; diveSite: { id: string; name: string } | null }[] =
    plannedDives.map(({ dive, diveSite }) => ({
      diveNumber: dive.diveNumber,
      diveSite: diveSite ? { id: diveSite.id, name: diveSite.name } : null,
    }));
  for (let diveNumber = 1; diveNumber <= (diveCount ?? 0); diveNumber += 1) {
    if (!planned.some((entry) => entry.diveNumber === diveNumber)) {
      planned.push({ diveNumber, diveSite: null });
    }
  }
  planned.sort((a, b) => a.diveNumber - b.diveNumber);
  return planned.map(({ diveNumber, diveSite }) => ({
    diveNumber,
    diveSite,
    diveLabel: t("manifest.executedDive.dive", { number: diveNumber }),
    plannedSiteLabel: t("manifest.executedDive.plannedSite", {
      site: diveSite?.name ?? t("manifest.executedDive.unknown"),
    }),
    summaryLine: executedDiveSummary({
      diveLabel: t("manifest.executedDive.dive", { number: diveNumber }),
      row: executedDives.find((entry) => entry.executed.diveNumber === diveNumber),
      locale,
      timeZone,
      depthUnit,
      t,
    }),
  }));
}

/**
 * The dive log's inputs that come from the reads rather than the request: the plan with its
 * collapsed lines, what was recorded, the sites a crew may name, and the species pickers.
 */
export function executedDiveLogView({
  plannedDives,
  diveCount,
  executedDives,
  liveDiveSites,
  catalogSpecies,
  speciesBySite,
  locale,
  timeZone,
  depthUnit,
  t,
}: Parameters<typeof executedDivePlanned>[0] & {
  executedDives: Parameters<typeof executedDivePlanned>[0]["executedDives"] &
    ExecutedDiveLogProps["executed"];
  liveDiveSites: ReadonlyArray<{ id: string; name: string }>;
  catalogSpecies: ExecutedDiveLogProps["catalogSpecies"];
  speciesBySite: ExecutedDiveLogProps["speciesBySite"];
}) {
  return {
    planned: executedDivePlanned({
      plannedDives,
      diveCount,
      executedDives,
      locale,
      timeZone,
      depthUnit,
      t,
    }),
    executed: executedDives,
    liveDiveSites: liveDiveSites.map((site) => ({ id: site.id, name: site.name })),
    catalogSpecies,
    speciesBySite,
    timeZone,
    depthUnit,
  };
}
