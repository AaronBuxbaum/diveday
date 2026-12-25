import { StaffListPagination } from "@/app/shop/[shopSlug]/_components/StaffListPagination";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { FlashParams } from "@/components/FlashParams";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { Badge } from "@/components/ui/badge";
import { LedgerGroup } from "@/components/ui/ledger";
import { getOrdersIndex } from "@/features/money/orders-index";
import { requestLocale } from "@/i18n/request";
import { type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import type { StaffPageBodyProps } from "../_components/declare-staff-page";
import { StaffSectionTabs } from "../_components/StaffSectionTabs";
import { ImportedHistoryTable } from "./_components/ImportedHistoryTable";
import { newOrderDoorFor } from "./_components/NewOrderPanel";
import { OrdersAddPanel } from "./_components/OrdersAddPanel";
import { InvoiceDoor, OrdersHeader } from "./_components/OrdersHeader";
import { type OrdersIndex, OrdersLedgerSection } from "./_components/OrdersLedgerSection";
import { OwedLine } from "./_components/OwedLine";
import { MoneyOwedQueues } from "./_components/OwedMoneyQueues";
import { PaymentsSetupCard } from "./_components/PaymentsSetupCard";
import { PayoutLines } from "./_components/PayoutLines";
import { PurchasePanel } from "./_components/PurchasePanel";
import { RecordedPurchaseDaySummary } from "./_components/RecordedPurchaseDaySummary";
import { stuckPaymentOperationsPanel } from "./_components/stuck-payment-operations";
import { ORDERS_INDEX_NOTICES as NOTICES } from "./_lib/orders-index-notices";
import type { OrdersSearch } from "./_lib/orders-search";
import { orderIndexFilter, ordersHrefFor } from "./order-index-filter";

/** The day ledger groups orders with the date, count and currency-specific
 * subtotal in each header; imported history remains a separate disclosure. */
export async function OrdersIndexPageBody({
  surface: { session, db, shop },
  params: { shopSlug },
  searchParams: search,
}: StaffPageBodyProps<{ shopSlug: string }, OrdersSearch>) {
  const { status, personId, q, tripId, seats, from, to, range, page, importedPage, notice } =
    search;
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  // Page and CSV use the same URL filter so they describe the same orders.
  const reading = orderIndexFilter(
    { status, personId, q, tripId, seats, from, to, range },
    shop.timezone,
    nowDate(),
  );
  const {
    filter: orderFilter,
    range: selectedRange,
    status: statusFilter,
    query: trimmedQuery,
    tripId: tripFilter,
    personId: personFilter,
  } = reading;
  const showAll = selectedRange === "all";
  const customRange = selectedRange === "custom";

  // DB-backed permissions gate each reconciliation, creation and export read.
  const index = await getOrdersIndex(db, shop, session.user.personId, {
    filter: orderFilter,
    receiptDay: search.receiptDay,
    page: Number.parseInt(page ?? "", 10),
    // Imported history has no local trip or order status: honor diver and explicit
    // date filters, omit the live-order default window, and hide it for trip views.
    imported: tripFilter
      ? null
      : {
          filter: {
            personId: personFilter,
            // The one search box reaches the diver's name here too.
            personQuery: personFilter ? undefined : trimmedQuery,
            from: customRange && from && isValidCalendarDate(from) ? from : undefined,
            to: customRange && to && isValidCalendarDate(to) ? to : undefined,
          },
          page: Number.parseInt(importedPage ?? "", 10),
        },
    personFilter,
    tripFilter,
  });
  const { paymentsConnected, can, ledger, importedHistoryPage, purchaseDay } = index;
  const { stuckPaymentOperations, payouts, ...queues } = index.backOffice;
  const canReconcilePayments = can.reconcilePayments;
  const canExportOrders = can.exportOrders;
  const door = newOrderDoorFor(shopSlug, search.add, can.manageOrders, paymentsConnected);
  const banner = door.adding ? null : noticeFromParam(door.refusal ?? notice, NOTICES);
  // Reuse one permission-gated door in both the header and empty state.
  const newOrderDoor = door.href && <InvoiceDoor href={door.href} t={t} />;
  const hasImportedHistory = Boolean(importedHistoryPage && importedHistoryPage.total > 0);

  const hasFilters = [
    statusFilter,
    personFilter,
    trimmedQuery,
    tripFilter,
    from,
    to,
    showAll,
    customRange,
    range === "recent",
  ].some(Boolean);
  // Avoid an empty toolbar until there are orders, history, or active filters.
  const showToolbar = hasFilters || ledger.page.total > 0 || hasImportedHistory;

  return (
    <StaffPage width="full">
      <FlashParams params={["notice"]} />
      <OrdersHeader
        {...{ shopSlug, t, search }}
        showInvoice={paymentsConnected && !!door.href && showToolbar}
        invoiceDoor={newOrderDoor}
      />
      <StaffSectionTabs
        section="money"
        current="orders"
        roles={session.user.roles}
        shop={shop}
        t={t}
      />

      {banner ? <StaffNoticeBanner tone={banner.tone}>{t(banner.key)}</StaffNoticeBanner> : null}
      <RecordedPurchaseDaySummary
        data={purchaseDay}
        search={search}
        shopSlug={shopSlug}
        locale={locale}
        t={t}
      />
      <PurchasePanel
        open={search.purchase === "1"}
        surface={{ db, shop, session }}
        search={search}
        {...{ t, locale }}
        personId={personFilter}
      />
      <OrdersAddPanel
        open={door.adding && search.purchase !== "1"}
        {...{ surface: { db, shop, session }, shopSlug, search, t, locale }}
      />

      {!paymentsConnected && canReconcilePayments && !shop.isDemo ? (
        <PaymentsSetupCard
          shopSlug={shopSlug}
          title={t("orders.index.setupCard.title")}
          body={t("orders.index.setupCard.body")}
          connectLabel={t("shared.payments.connect")}
        />
      ) : null}

      {stuckPaymentOperationsPanel({
        operations: stuckPaymentOperations,
        shopSlug,
        locale,
        timeZone: shop.timezone,
        t,
      })}

      <MoneyOwedQueues
        queues={queues}
        shopSlug={shopSlug}
        timeZone={shop.timezone}
        locale={locale}
        t={t}
      />

      <PayoutLines payouts={payouts} locale={locale} timeZone={shop.timezone} t={t} />
      {canExportOrders ? <OwedLine db={db} shop={shop} locale={locale} t={t} /> : null}

      <OrdersLedgerSection
        {...{ db, shop, search, reading, index, hasFilters, showToolbar, newOrderDoor, locale, t }}
      />
      {importedHistoryPage && importedHistoryPage.total > 0 ? (
        <ImportedHistory
          page={importedHistoryPage}
          open={Boolean(importedPage)}
          hrefFor={(target) => ordersHrefFor(shopSlug, search, reading)({ importedPage: target })}
          {...{ shopSlug, locale, t }}
        />
      ) : null}
    </StaffPage>
  );
}

function ImportedHistory({
  page,
  open,
  hrefFor,
  shopSlug,
  locale,
  t,
}: {
  page: NonNullable<OrdersIndex["importedHistoryPage"]>;
  open: boolean;
  hrefFor: (page: number) => string;
  shopSlug: string;
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <section aria-label={t("orders.index.importedHistory.sectionLabel")} className="mt-10">
      <LedgerGroup
        as="h2"
        label={t("orders.index.importedHistory.heading")}
        folded={!open}
        meta={
          <span className="inline-flex items-center gap-2">
            {t("orders.index.importedHistory.pagination.total", {
              count: page.total,
            })}
            <Badge tone="neutral" size="sm">
              {t("orders.index.importedHistory.unverified")}
            </Badge>
          </span>
        }
      >
        <p className="mt-2 max-w-3xl text-sm text-muted">
          {t("orders.index.importedHistory.detail")}
        </p>
        <ImportedHistoryTable rows={page.rows} shopSlug={shopSlug} locale={locale} t={t} />
        <StaffListPagination t={t} pagination={page} href={hrefFor} />
      </LedgerGroup>
    </section>
  );
}
