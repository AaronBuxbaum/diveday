import Link from "next/link";
import { notFound } from "next/navigation";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { FlashParams } from "@/components/FlashParams";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { getGearItemDetail } from "@/db/gear/gear";
import { gearItemKindLabel, gearServiceStateText } from "@/i18n/gear-labels";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { gearServiceState } from "@/lib/gear/gear";
import { STAFF_DESTINATION_LABEL_KEYS } from "@/lib/platform/staff-destinations";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone, formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { GearItemNotes, NoteDoor } from "./_components/GearItemNotes";
import { aboardText, gearUnitHull } from "./_components/KindFacts";
import { ServiceCard } from "./_components/ServiceCard";
import { ServiceLogDoor } from "./_components/ServiceLogDoor";
import { OpenReservations, RentalRecord } from "./_components/UnitReservations";
import { DeleteUnitFoot } from "./_components/UnitStatus";
import { UnitSummary } from "./_components/UnitSummary";
import { DETAILS_REFUSALS, NOTICES, SERVICE_NOTICES } from "./_components/unit-notices";

const PULL_WORDS = [
  "gear.unit.status.pull",
  "gear.unit.status.pullNote",
  "gear.unit.status.pullNotePlaceholder",
  "gear.unit.status.pulling",
  "gear.form.optionalHint",
  "words.dismiss.neverMind",
] as const;

export async function GearUnitPageBody({
  surface: { db, shop },
  params: { shopSlug, id },
  searchParams: { notice, edit },
}: StaffPageBodyProps<{ shopSlug: string; id: string }, { notice?: string; edit?: string }>) {
  const seenAt = nowDate();
  const detail = await getGearItemDetail(db, shop.id, id);
  if (!detail) notFound();
  const hull = await gearUnitHull(db, shop, detail.item);

  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const todayLocal = calendarDateInTimezone(seenAt, shop.timezone);
  const { item, clocks, history, reservations, priorAssignments } = detail;
  // A dated condition note carries no clock and isn't service work — it reads
  // in its own Notes section below, never twice.
  const serviceHistory = history.filter((event) => event.kind !== "note");
  const notes = history.filter((event) => event.kind === "note");
  const state = gearServiceState(clocks, todayLocal);
  const banner = noticeFromParam(notice, NOTICES);
  /**
   * A deleted unit keeps this record — the service history is the reason the row survives the
   * delete, and it reads here without restoring the unit onto the live register.
   */
  const deletedAt = item.deletedAt;
  const openReservations = deletedAt
    ? []
    : reservations.filter((reservation) => !reservation.returnedAt);
  // On a deleted unit the rental record is the whole list: nothing here is actionable, and a "where
  // is it" panel would be answering about a unit the shop has taken off the wall.
  const settled = deletedAt ? reservations : reservations.filter((r) => r.returnedAt);

  /**
   * A refused delete is about the unit's reservations, so it is worded from them rather than from
   * the redirect: the same rule that keeps the holder's name out of the query string keeps the
   * sentence true to what the page is showing.
   */
  const holding =
    notice === "unit-held"
      ? (openReservations.find(
          (reservation) =>
            reservation.checkedOutAt !== null || reservation.reservedUntil >= todayLocal,
        ) ?? null)
      : null;
  const held = holding
    ? {
        name: holding.personName,
        until: formatCalendarDate(holding.reservedUntil, locale),
      }
    : null;

  // Safety kit names its hull ("the AED on Mantis I"): part of what it *is*.
  const identity = [gearItemKindLabel(t, item.kind), aboardText(hull, t)]
    .filter(Boolean)
    .join(" · ");
  const unitPath = `/shop/${shopSlug}/gear/${item.id}`;
  // "Edit details" is the header's door; the form opens in the summary panel,
  // server-rendered, and a refused save comes back to it standing.
  const editing = !deletedAt && (edit === "details" || DETAILS_REFUSALS.has(notice ?? ""));
  const hasService = clocks.length > 0 || serviceHistory.length > 0;
  const hasRentals = settled.length > 0 || priorAssignments.length > 0;
  /** No service, no notes, not deleted: the note door rides the empty line. */
  const notesOnLine = !hasService && !deletedAt && notes.length === 0;

  return (
    <StaffPage width="reading">
      <FlashParams params={["notice"]} />
      <div>
        <UnitHeader
          item={item}
          identity={identity}
          state={state}
          editing={editing}
          unitPath={unitPath}
          locale={locale}
          t={t}
        />
      </div>

      {banner && !held ? (
        <StaffNoticeBanner tone={banner.tone}>{t(banner.key)}</StaffNoticeBanner>
      ) : null}

      <div className="mt-8 space-y-10">
        {deletedAt ? null : openReservations.length === 0 ? (
          <p className="text-sm text-muted">{t("gear.unit.where.inShop")}</p>
        ) : (
          <OpenReservations
            gearItemId={item.id}
            reservations={openReservations}
            todayLocal={todayLocal}
            locale={locale}
            t={t}
          />
        )}

        <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={PULL_WORDS}>
          <UnitSummary
            detail={detail}
            seenAt={seenAt}
            hull={hull}
            editing={editing}
            unitPath={unitPath}
            t={t}
            locale={locale}
            zone={shop.timezone}
          />
        </StaffIntlProvider>

        {hasService ? (
          <ServiceCard
            item={item}
            clocks={clocks}
            history={serviceHistory}
            t={t}
            locale={locale}
            todayLocal={todayLocal}
            readOnly={deletedAt !== null}
            formOpen={SERVICE_NOTICES.has(notice ?? "")}
          />
        ) : deletedAt ? null : (
          <NoServiceYet
            item={item}
            hasRentals={hasRentals}
            notesOnLine={notesOnLine}
            todayLocal={todayLocal}
            notice={notice}
            t={t}
          />
        )}

        {hasRentals ? (
          <RentalRecord
            settled={settled}
            priorAssignments={priorAssignments}
            locale={locale}
            t={t}
          />
        ) : null}

        {(deletedAt && notes.length === 0) || notesOnLine ? null : (
          <GearItemNotes
            gearItemId={item.id}
            notes={notes}
            todayLocal={todayLocal}
            locale={locale}
            t={t}
            readOnly={deletedAt !== null}
            formOpen={notice === "service-logged"}
          />
        )}

        {deletedAt ? null : <DeleteUnitFoot item={item} held={held} t={t} />}
      </div>
    </StaffPage>
  );
}

function NoServiceYet({
  item,
  hasRentals,
  notesOnLine,
  todayLocal,
  notice,
  t,
}: {
  item: UnitDetail["item"];
  hasRentals: boolean;
  notesOnLine: boolean;
  todayLocal: string;
  notice: string | undefined;
  t: StaffTranslator;
}) {
  return (
    <section
      aria-label={t("gear.unit.service.title")}
      className="flex flex-wrap items-baseline gap-x-3 gap-y-2 sm:gap-x-4"
    >
      {hasRentals ? null : (
        <p className="text-sm text-muted">{t("gear.unit.noServiceOrHistory")}</p>
      )}
      <ServiceLogDoor
        item={item}
        t={t}
        todayLocal={todayLocal}
        formOpen={SERVICE_NOTICES.has(notice ?? "")}
      />
      {notesOnLine ? (
        <NoteDoor
          gearItemId={item.id}
          todayLocal={todayLocal}
          t={t}
          formOpen={notice === "service-logged"}
          className="open:basis-full"
        />
      ) : null}
    </section>
  );
}

function UnitHeader({
  item,
  identity,
  state,
  editing,
  unitPath,
  locale,
  t,
}: {
  item: UnitDetail["item"];
  identity: string;
  state: ReturnType<typeof gearServiceState>;
  editing: boolean;
  unitPath: string;
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <ShopPageHeader
      eyebrow={t(STAFF_DESTINATION_LABEL_KEYS.gear)}
      title={item.label}
      description={identity}
      meta={
        item.deletedAt ? (
          // The one fact that explains the whole page: no forms, and a Restore where the Delete
          // was.
          <Badge tone="warning">{t("gear.unit.deleted.badge")}</Badge>
        ) : state.state === "due_soon" || state.state === "overdue" ? (
          <span
            className={`text-sm font-medium ${state.state === "overdue" ? "text-warning-strong" : "text-muted"}`}
          >
            {gearServiceStateText(t, state, formatCalendarDate(state.nextDueOn, locale))}
          </span>
        ) : undefined
      }
      actions={
        item.deletedAt || editing ? undefined : (
          <Link
            href={`${unitPath}?edit=details#unit-details`}
            className={buttonClass({ variant: "secondary" })}
          >
            {t("gear.unit.details.edit")}
          </Link>
        )
      }
    />
  );
}

type UnitDetail = NonNullable<Awaited<ReturnType<typeof getGearItemDetail>>>;
