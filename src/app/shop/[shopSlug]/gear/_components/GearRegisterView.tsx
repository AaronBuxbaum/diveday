import { EmptyState } from "@/components/EmptyState";
import { Pager, staffPagerWords } from "@/components/Pager";
import { FilterChips } from "@/components/ui/FilterChips";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import type { GearItemKind } from "@/lib/gear/gear";
import type { CalendarDate } from "@/lib/time/calendar-date";
import {
  checkOutGearReservationAction,
  releaseGearReservationAction,
  returnGearReservationAction,
} from "../actions";
import { DeletedList } from "./DeletedGearList";
import { GearRegisterLedger, GearServiceDueList } from "./GearRegisterLedger";
import { GearRentalsList } from "./GearRentalsList";
import { GearSearchForm } from "./GearSearchForm";
import {
  type GearRegister,
  type GearRegisterShown,
  gearRegisterChips,
  gearRegisterHref,
} from "./gear-register-nav";

const SHOWN_LABEL_KEYS: Record<GearRegisterShown, StaffMessageKey> = {
  fleet: "gear.fleet.ariaLabel",
  deleted: "gear.deleted.title",
  service: "gear.fleet.serviceDue.title",
  rentals: "gearRentals.title",
};

const RESERVATION_ACTIONS = {
  returnAction: returnGearReservationAction,
  checkOutAction: checkOutGearReservationAction,
  releaseAction: releaseGearReservationAction,
};

type RegisterViewProps = {
  register: GearRegister;
  fleetTotal: number;
  shown: GearRegisterShown;
  kind: GearItemKind | undefined;
  find: string | undefined;
  allHome: boolean;
  celebrate: boolean;
  shopSlug: string;
  t: StaffTranslator;
  locale: string;
  timeZone: string;
  todayLocal: CalendarDate;
};

/** The register's search and chips, over whichever reading they chose. */
export function GearRegisterView(props: RegisterViewProps) {
  const { shown, fleetTotal, kind, find, shopSlug, t } = props;
  const chips = gearRegisterChips(props);
  return (
    <section aria-label={t(SHOWN_LABEL_KEYS[shown])}>
      {fleetTotal > 0 && shown === "fleet" ? (
        <GearSearchForm {...{ t, find, kind }} clearHref={gearRegisterHref(shopSlug, { kind })} />
      ) : null}
      {chips.length > 0 ? (
        <FilterChips label={t("gear.fleet.filterAriaLabel")} chips={chips} />
      ) : null}
      <ShownList {...props} />
    </section>
  );
}

function ShownList({
  register: { groups, deletedPage, serviceDue, rentalsPage },
  shown,
  kind,
  find,
  allHome,
  celebrate,
  todayLocal,
  ...words
}: RegisterViewProps) {
  const { shopSlug, t, locale, timeZone } = words;
  if (shown === "deleted")
    return (
      <>
        <DeletedList rows={deletedPage.rows} {...{ shopSlug, t, locale, timeZone }} />
        <Pager
          page={deletedPage.page}
          pageCount={deletedPage.pageCount}
          href={(page) => gearRegisterHref(shopSlug, { view: "deleted", page })}
          total={t("gear.fleet.pagination.total", { count: deletedPage.total })}
          words={staffPagerWords(t)}
        />
      </>
    );
  if (shown === "rentals" && rentalsPage)
    return (
      <GearRentalsList
        page={rentalsPage}
        {...{ shopSlug, t, locale }}
        pageHref={(page) => gearRegisterHref(shopSlug, { view: "rentals", page })}
      />
    );
  if (shown === "service")
    return (
      <GearServiceDueList
        rows={serviceDue}
        {...{ shopSlug, t, locale, timeZone, todayLocal }}
        {...RESERVATION_ACTIONS}
      />
    );
  if (find && groups.out.length + groups.overdue.length + groups.onWall.total === 0)
    return <EmptyState title={t("gear.fleet.noMatch")} className="mt-6" />;
  return (
    <div className="mt-6">
      <GearRegisterLedger
        {...{ groups, shopSlug, t, locale, timeZone, todayLocal, allHome, celebrate }}
        pageHref={(page) => gearRegisterHref(shopSlug, { kind, find, page })}
        {...RESERVATION_ACTIONS}
      />
    </div>
  );
}
