import type { Course } from "@/db/schema";
import type { DiverLocale } from "@/i18n/settings";
import { type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { toShopCurrency } from "@/lib/money/money";
import { formatMoneyCents } from "@/lib/time/format";
import { type CoursePricing, perDiverBookingPriceCents } from "@/lib/training/courses";
import type { BuilderCourseOption, BuilderInitialCourse } from "./builder-types";

export function builderCourseOptions(
  rows: (Pick<Course, "id" | "agency"> & CoursePricing)[],
  shop: { currency: string | null } | null,
  locale: DiverLocale,
): BuilderCourseOption[] {
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    agency: row.agency,
    priceLabel: builderCoursePriceLabel(row, shop, locale),
  }));
}

export function builderCoursePriceLabel(
  course: CoursePricing,
  shop: { currency: string | null } | null,
  locale: DiverLocale,
): string | null {
  // The trip input remains the fallback for a course without an instruction price.
  if (course.priceCents === null) return null;
  const totalCents = perDiverBookingPriceCents({ priceCents: null }, course);
  if (totalCents === null) return null;
  return staffTranslator(locale)("trips.details.coursePrice", {
    amount: formatMoneyCents(totalCents, toShopCurrency(shop?.currency), locale),
  });
}

export function builderInitialCourse(
  course: Pick<Course, "id" | "minimumCertificationLevel"> & CoursePricing,
  shop: { currency: string | null },
  locale: DiverLocale,
  st: StaffTranslator,
): BuilderInitialCourse {
  return {
    id: course.id,
    title: course.title,
    requirement: course.minimumCertificationLevel
      ? st("schedule.builder.courseCertRequired", {
          level: st(`shared.readiness.certificationLevels.${course.minimumCertificationLevel}`),
        })
      : st("schedule.builder.courseNoCardRequired"),
    priceLabel: builderCoursePriceLabel(course, shop, locale),
  };
}
