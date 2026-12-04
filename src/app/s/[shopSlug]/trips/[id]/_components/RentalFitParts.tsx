"use client";

import { useLocale, useTranslations } from "next-intl";
import { includedGearList, includesScubaUnitOnly } from "@/i18n/packing-labels";
import type { RentableItemKind } from "@/lib/gear/rentals";
import type { CoursePersonalGear } from "@/lib/training/course-personal-gear";

/**
 * A course whose fee includes gear asks its sizes with no price (fifth-loop
 * ideas item 16, issue #2796). The scuba unit alone keeps the yes/no's own
 * sentence; any other set is named.
 */
export function CourseGearLine({
  included,
  personal,
}: {
  included: readonly RentableItemKind[];
  personal: readonly CoursePersonalGear[];
}) {
  const t = useTranslations();
  const locale = useLocale();
  return (
    <p className="mt-4 text-base text-foreground">
      {includesScubaUnitOnly(included, personal)
        ? t("rental.courseGearIncluded")
        : t("rental.courseGearIncludedKinds", {
            items: includedGearList(included, (key) => t(key), locale, personal),
          })}
    </p>
  );
}

/**
 * The gear status. Lit once the sizes are in; until then it is the live region alone, read to a
 * screen reader and drawn as nothing (visual review 2026-10-24, B25): the gray banner with two
 * gray icons stood over the form saying what the form itself asks.
 */
export function GearStatus({ rented, confirmed }: { rented: number; confirmed: boolean }) {
  const t = useTranslations();
  return (
    <div
      data-testid="gear-status-indicator"
      role="status"
      aria-live="polite"
      className={
        confirmed
          ? "flex items-center gap-4 rounded-inset border border-success/30 bg-success/5 p-4 transition-all"
          : "sr-only"
      }
    >
      {confirmed ? (
        <div className="flex gap-2">
          <BcdIcon active label={t("rental.bcdIconLabel")} />
          <FinIcon active label={t("rental.finIconLabel")} />
        </div>
      ) : null}
      <div>
        <p
          className={`text-sm font-semibold transition-colors ${
            confirmed ? "text-success" : "text-muted"
          }`}
        >
          {rented === 0
            ? t("rental.ownGear")
            : confirmed
              ? t("rental.matched")
              : t("rental.selectSizes")}
        </p>
        <p className="text-xs text-muted mt-0.5">
          {rented === 0
            ? t("rental.noCharge")
            : confirmed
              ? t("rental.sizesLocked")
              : t("rental.addSizes")}
        </p>
      </div>
    </div>
  );
}

function BcdIcon({ active, label }: { active: boolean; label: string }) {
  return (
    <svg
      aria-hidden="true"
      className={`w-9 h-9 transition-all ${active ? "text-success" : "text-muted opacity-30"}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <title>{label}</title>
      <path d="M5 3h4l1 6-1 5H5V3z" />
      <path d="M19 3h-4l-1 6 1 5h4V3z" />
      <path d="M9 5h6" />
      <path d="M9 11h6" />
      <rect x="11" y="4" width="2" height="15" rx="1" />
      <path d="M7 3v3c0 .5-.5 1-1.5 1H5" />
    </svg>
  );
}

function FinIcon({ active, label }: { active: boolean; label: string }) {
  return (
    <svg
      aria-hidden="true"
      className={`w-9 h-9 transition-all ${active ? "text-success" : "text-muted opacity-30"}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <title>{label}</title>
      <path d="M5 4s1 4 0 9L3 20h4l1-7c-1-5 1-9 1-9H5z" />
      <path d="M15 4s1 4 0 9l-2 7h4l1-7c-1-5 1-9 1-9h-3z" />
    </svg>
  );
}
