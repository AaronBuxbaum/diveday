import Link from "next/link";
import type { ReactNode } from "react";
import { StaffListPagination } from "@/app/shop/[shopSlug]/_components/StaffListPagination";
import { EmptyState } from "@/components/EmptyState";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import type { ShopSurface } from "@/features/accounts/session";
import {
  type getOrdersIndex,
  ORDER_DEFAULT_RANGE_DAYS,
  ORDER_STATUSES,
} from "@/features/money/orders-index";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { ORDER_STATUS_TABLE } from "@/lib/money/order-status";
import { orderLedgerDays } from "../_lib/order-ledger-days";
import type { OrdersSearch } from "../_lib/orders-search";
import { type orderIndexFilter, ordersHrefFor } from "../order-index-filter";
import { OrdersLedger } from "./OrdersLedger";
import { OrdersSeatLines } from "./OrdersSeatLines";
import { OrdersToolbar } from "./OrdersToolbar";

const TOOLBAR_WORDS = ["orders.index.filters", "orders.index.pagination.total"] as const;

export function OrdersLedgerSection({
  db,
  shop,
  search,
  reading,
  index,
  hasFilters,
  showToolbar,
  newOrderDoor,
  locale,
  t,
}: {
  db: ShopSurface["db"];
  shop: ShopSurface["shop"];
  search: Partial<OrdersSearch>;
  reading: ReturnType<typeof orderIndexFilter>;
  index: OrdersIndex;
  hasFilters: boolean;
  showToolbar: boolean;
  newOrderDoor: ReactNode;
  locale: string;
  t: StaffTranslator;
}) {
  const shopSlug = shop.slug;
  const { tripId: tripFilter, personId: personFilter } = reading;
  const { paymentsConnected, can, importedHistoryPage, filteredPersonName, filteredTripTitle } =
    index;
  const orderPage = index.ledger.page;
  const hasImportedHistory = Boolean(importedHistoryPage && importedHistoryPage.total > 0);
  const clearHref = `/shop/${shopSlug}/orders`;
  const days = orderLedgerDays(index.ledger.groups, {
    timezone: shop.timezone,
    locale,
    t,
    shopSlug,
  });
  const hrefWith = ordersHrefFor(shopSlug, search, reading);

  return (
    <>
      {showToolbar ? (
        <LedgerToolbar
          search={search}
          reading={reading}
          clearHref={hasFilters ? clearHref : undefined}
          total={orderPage.total}
          timezone={shop.timezone}
          locale={locale}
          t={t}
        />
      ) : null}

      <NarrowedTo
        person={personFilter ? filteredPersonName : null}
        trip={tripFilter && filteredTripTitle ? { id: tripFilter, title: filteredTripTitle } : null}
        {...{ shopSlug, t }}
      />

      <OrdersSeatLines
        db={db}
        shopId={shop.id}
        filter={reading.filter}
        seats={reading.seats}
        hrefFor={(seatFilter) => hrefWith({ seats: seatFilter })}
        t={t}
      />

      {days.length === 0 && (hasFilters || !hasImportedHistory) ? (
        // Offer setup or a first order when truly empty; filtered results get a clear action.
        <NoOrders
          clearHref={hasFilters ? clearHref : null}
          door={paymentsConnected ? newOrderDoor : null}
          t={t}
        />
      ) : days.length > 0 ? (
        <OrdersLedger days={days} className="mt-8" />
      ) : null}

      <StaffListPagination
        t={t}
        pagination={orderPage}
        href={(target) => hrefWith({ page: target })}
      />

      {/* Export every matching page as a browser download. */}
      {can.exportOrders && days.length > 0 ? (
        <p className="mt-2 text-end text-sm">
          <a
            href={hrefWith({}, "orders/download")}
            className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
          >
            {t("orders.index.downloadCsv")}
          </a>
        </p>
      ) : null}
    </>
  );
}

function NoOrders({
  clearHref,
  door,
  t,
}: {
  clearHref: string | null;
  door: ReactNode;
  t: StaffTranslator;
}) {
  return (
    <EmptyState
      title={clearHref ? t("orders.index.emptyFiltered") : t("orders.index.emptyAll")}
      action={
        clearHref ? (
          <Link
            href={clearHref}
            scroll={false}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("orders.index.filters.clear")}
          </Link>
        ) : (
          door
        )
      }
      className="mt-8"
    />
  );
}

/** Whose orders, or which trip's, the ledger is down to. */
function NarrowedTo({
  person,
  trip,
  shopSlug,
  t,
}: {
  person: string | null | undefined;
  trip: { id: string; title: string } | null;
  shopSlug: string;
  t: StaffTranslator;
}) {
  return (
    <>
      {person ? (
        <p className="mt-4 text-sm text-muted">
          {t("orders.index.filteredByDiver", { name: person })}
        </p>
      ) : null}

      {trip ? (
        <p className="mt-4 flex flex-wrap items-baseline gap-x-2 text-sm text-muted">
          <span>{t("orders.index.filteredByTrip", { title: trip.title })}</span>
          <Link
            href={`/shop/${shopSlug}/trips/${trip.id}`}
            className="font-medium text-primary hover:underline"
          >
            {t("orders.index.openFilteredTrip")}
          </Link>
        </p>
      ) : null}
    </>
  );
}

function LedgerToolbar({
  search,
  reading,
  clearHref,
  total,
  timezone,
  locale,
  t,
}: {
  search: Pick<OrdersSearch, "from" | "to">;
  reading: ReturnType<typeof orderIndexFilter>;
  clearHref: string | undefined;
  total: number;
  timezone: string;
  locale: string;
  t: StaffTranslator;
}) {
  const { range, status, query, tripId, personId } = reading;
  const { from, to } = search;
  return (
    <StaffIntlProvider locale={locale} timeZone={timezone} namespaces={TOOLBAR_WORDS}>
      <OrdersToolbar
        q={query ?? ""}
        status={status ?? ""}
        range={range}
        from={from ?? ""}
        to={to ?? ""}
        personId={personId}
        tripId={tripId}
        clearHref={clearHref}
        statuses={ORDER_STATUSES.map((value) => ({
          value,
          label: ORDER_STATUS_TABLE[value]?.labelKey
            ? t(ORDER_STATUS_TABLE[value].labelKey)
            : value,
        }))}
        recentDays={ORDER_DEFAULT_RANGE_DAYS}
        total={total}
      />
    </StaffIntlProvider>
  );
}

export type OrdersIndex = Awaited<ReturnType<typeof getOrdersIndex>>;
