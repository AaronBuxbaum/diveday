import Link from "next/link";
import { ShopNotice } from "@/components/ui/outcome";
import type { StudentBelowLevel } from "@/features/training/courses";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatShortDate } from "@/lib/time/format";

export function StudentsBelowLevel({
  students,
  shopSlug,
  locale,
  timeZone,
  t,
}: {
  students: readonly StudentBelowLevel[];
  shopSlug: string;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  if (students.length === 0) return null;
  return (
    <ShopNotice tone="warning" persistent>
      <p>{t("courses.edit.templateUpdates.belowLevel", { count: students.length })}</p>
      <ul className="mt-1 text-sm">
        {students.map((student) => (
          <li key={student.bookingId}>
            <Link
              href={shopPath(shopSlug, "trips", student.tripId)}
              className="font-medium underline"
            >
              {t("courses.edit.templateUpdates.belowLevelSeat", {
                name: student.fullName,
                date: formatShortDate(student.startsAt, locale, timeZone),
              })}
            </Link>
          </li>
        ))}
      </ul>
    </ShopNotice>
  );
}
