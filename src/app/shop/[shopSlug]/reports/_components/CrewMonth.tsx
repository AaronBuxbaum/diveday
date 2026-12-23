import { Table, TBody, Td, THead, Th, Tr } from "@/components/ui/table";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { CrewSheetRow } from "@/features/crew-and-boats/crew-sheet";
import type { StaffTranslator } from "@/i18n/staff-messages";

/** **Who worked the month**: counts only, never a rate. The crew sheet CSV prints the same rows. */
export function CrewMonth({ rows, t }: { rows: readonly CrewSheetRow[]; t: StaffTranslator }) {
  if (rows.length === 0) return null;
  const counts = [
    ["departures", t("settings.crewSheet.column.departures")],
    ["days", t("settings.crewSheet.column.days")],
    ["studentsTaught", t("settings.crewSheet.column.taught")],
    ["studentsCertified", t("settings.crewSheet.column.certified")],
  ] as const;
  return (
    <section aria-labelledby="reports-crew-month" className="mt-10">
      <h2 id="reports-crew-month" className={SECTION_TITLE_CLASS}>
        {t("reports.crewMonth.heading")}
      </h2>
      <Table minWidth="36rem" shellClassName="mt-3">
        <THead>
          <Th>{t("settings.crewSheet.column.person")}</Th>
          {counts.map(([key, label]) => (
            <Th key={key} numeric>
              {label}
            </Th>
          ))}
        </THead>
        <TBody>
          {rows.map((row) => (
            <Tr key={row.personId}>
              <Td className="font-medium">{row.personName}</Td>
              {counts.map(([key]) => (
                <Td key={key} numeric>
                  {row[key]}
                </Td>
              ))}
            </Tr>
          ))}
        </TBody>
      </Table>
    </section>
  );
}
