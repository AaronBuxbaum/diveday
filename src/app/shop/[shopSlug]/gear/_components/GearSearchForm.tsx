import Link from "next/link";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { buttonClass } from "@/components/ui/button";
import { QueryForm } from "@/components/ui/QueryForm";
import { SearchField } from "@/components/ui/search-field";
import type { StaffTranslator } from "@/i18n/staff-messages";

/** The register's search box: a unit by its tag, serial or brand, keeping the kind chip. */
export function GearSearchForm({
  t,
  find,
  kind,
  clearHref,
}: {
  t: StaffTranslator;
  find: string | undefined;
  kind: string | undefined;
  clearHref: string;
}) {
  return (
    <QueryForm
      aria-label={t("gear.fleet.searchLabel")}
      keep={{ kind }}
      className="mb-3 flex items-center gap-2"
    >
      <SearchField
        id="gear-search"
        name="find"
        label={t("gear.fleet.searchLabel")}
        defaultValue={find ?? ""}
        placeholder={t("gear.fleet.searchPlaceholder")}
        className="w-full min-w-0 sm:w-80"
      />
      {find ? (
        <Link
          href={clearHref}
          scroll={false}
          aria-label={t("gear.fleet.searchClear")}
          title={t("gear.fleet.searchClear")}
          className={buttonClass({ variant: "ghost", size: "icon" })}
        >
          <DiveDayIcon name="close" className="size-4" />
        </Link>
      ) : null}
    </QueryForm>
  );
}
