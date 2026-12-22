import { GroupLabel } from "@/components/ui/group-label";
import { LedgerRow } from "@/components/ui/ledger";
import type { StaffWeek } from "@/features/crew-and-boats/staffing-week";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { ShiftRemoveMenu } from "./ShiftRemoveMenu";
import { ShiftFace } from "./staffing-shift-face";

type Person = StaffWeek["people"][number];

/** The day's shifts and away facts follow its departure crews as their own group. */
export function StaffingPersonalRows({
  rows,
  day,
  t,
  canManage,
  locale,
  timeZone,
  deleteShiftAction,
}: {
  rows: readonly { person: Person; cell: Person["days"][number] }[];
  day: { label: string; isPast: boolean };
  t: StaffTranslator;
  canManage: boolean;
  locale: string;
  timeZone: string;
  deleteShiftAction: (formData: FormData) => void;
}) {
  const personal = rows.filter(({ cell }) => cell.shifts.length > 0 || cell.away.length > 0);
  return (
    <>
      {personal.length > 0 ? (
        <li className="pt-5 pb-1">
          <GroupLabel as="h4">{t("staffing.week.shiftsAndAway")}</GroupLabel>
        </li>
      ) : null}
      {personal.map(({ person, cell }) => (
        <LedgerRow key={person.personId} stacked>
          <p className="text-base font-semibold">{person.name}</p>
          <div className="mt-1 flex flex-col">
            {cell?.shifts.map((shift) => (
              <div
                key={shift.id}
                className="flex min-h-11 items-center justify-between gap-2 text-base"
              >
                <ShiftFace shift={shift} locale={locale} timeZone={timeZone} isPast={day.isPast} />
                {canManage ? (
                  <ShiftRemoveMenu
                    label={t("staffing.week.shiftAria", {
                      person: person.name,
                      day: day.label,
                    })}
                    shiftId={shift.id}
                    t={t}
                    action={deleteShiftAction}
                  />
                ) : null}
              </div>
            ))}
            {cell?.away.map((block) => (
              <p key={block.id} className="flex min-h-11 items-center text-base text-muted">
                {t("staffing.week.away")}
                {block.note ? ` · ${block.note}` : ""}
              </p>
            ))}
          </div>
        </LedgerRow>
      ))}
    </>
  );
}
