import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { EmptyState } from "@/components/EmptyState";
import { FlashParams } from "@/components/FlashParams";
import { keptTypedScope } from "@/components/kept-typed-scope";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import type { NoticeTone } from "@/components/ui/tone";
import { getGearRegisterPage } from "@/features/gear/gear-register-page";
import { requestLocale } from "@/i18n/request";
import { type StaffMessageKey, staffTranslator } from "@/i18n/staff-messages";
import { GEAR_KIND_ORDER, type GearItemKind } from "@/lib/gear/gear";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import type { StaffPageBodyProps } from "../_components/declare-staff-page";
import { StaffSectionTabs } from "../_components/StaffSectionTabs";
import { AddUnitControl } from "./_components/AddUnitControl";
import { AddUnitForm } from "./_components/AddUnitForm";
import { GearRegisterView } from "./_components/GearRegisterView";
import type { GearRegisterShown } from "./_components/gear-register-nav";
import { RegisterHeaderActions } from "./_components/RegisterHeaderActions";
import { restoreGearItemAction } from "./actions";
import * as rentOut from "./rentals/_components/RentOutPanel";

/** `?notice=` codes this page redirects back to itself with. Read through
 * `noticeFromParam`, never a bare `NOTICES[notice]` — the param is
 * attacker-supplied (src/lib/platform/staff-notices.ts). */
const NOTICES: Record<string, { tone: NoticeTone; key: StaffMessageKey }> = {
  added: { tone: "success", key: "gear.notice.added" },
  restored: { tone: "success", key: "gear.notice.restored" },
  returned: { tone: "success", key: "gear.notice.returned" },
  "checked-out": { tone: "success", key: "gear.notice.checkedOut" },
  released: { tone: "success", key: "gear.notice.released" },
  "already-returned": { tone: "warning", key: "gear.notice.alreadyReturned" },
  "already-checked-out": { tone: "warning", key: "gear.notice.alreadyCheckedOut" },
  "not-found": { tone: "danger", key: "gear.notice.notFound" },
  invalid: { tone: "danger", key: "gear.notice.invalid" },
  "empty-label": { tone: "danger", key: "gear.notice.emptyLabel" },
  "duplicate-label": { tone: "danger", key: "gear.notice.duplicateLabel" },
  "restore-duplicate-label": { tone: "danger", key: "gear.notice.restoreDuplicateLabel" },
  "invalid-date": { tone: "danger", key: "gear.notice.invalidDate" },
  deleted: { tone: "success", key: "gear.notice.deleted" },
  updated: { tone: "success", key: "gear.notice.updated" },
  "service-logged": { tone: "success", key: "gear.notice.serviceLogged" },
};

/** Refusals born in the add form render beside it, not in the page banner. */
const NOTICE_FIELD: Record<string, "label" | "purchasedOn"> = {
  "empty-label": "label",
  "duplicate-label": "label",
  "invalid-date": "purchasedOn",
};

const ADD_FORM_NOTICES = new Set(["empty-label", "duplicate-label", "invalid-date"]);

function parseKind(value: string | undefined): GearItemKind | undefined {
  return GEAR_KIND_ORDER.find((kind) => kind === value);
}

/**
 * **The gear register, as one story** — ADR 20260827-the-shops-shelves, the instrument pattern. The
 * register stays opt-in by presence (ADR 20260815-minimal-gear-register): a shop with zero units
 * gets the empty state and its one door — no groups, no kind chips, no earned line, and no header
 * action.
 */
export async function GearRegisterPageBody({
  surface,
  params: { shopSlug },
  searchParams: search,
}: StaffPageBodyProps<{ shopSlug: string }, rentOut.RegisterSearch>) {
  const { db, shop, session } = surface;
  const rentingOut = rentOut.rentOutOpen(search); // its notices are said beside its steps
  const { page, kind: kindParam } = search;
  const notice = rentingOut ? undefined : search.notice;
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);

  const todayLocal = calendarDateInTimezone(nowDate(), shop.timezone);
  const kind = parseKind(kindParam);
  // `find`, not `q`: the rent-out panel's person search owns `q` on this URL.
  const find = search.find?.trim() || undefined;
  const requestedPage = Number.parseInt(page ?? "", 10);
  const wantedPage = Number.isFinite(requestedPage) ? requestedPage : 1;
  // The one view that leaves the live fleet behind.
  const deletedView = search.view === "deleted";
  // The register's other view that leaves the groups behind: what the bench owes, fleet-wide and
  // unpaged.
  const serviceView = search.view === "service";
  // Every open rental by who holds it, trip and counter alike.
  const rentalsView = search.view === "rentals";
  const register = await getGearRegisterPage(db, shop.id, {
    todayLocal,
    kind,
    query: find,
    view: deletedView ? "deleted" : serviceView ? "service" : rentalsView ? "rentals" : "groups",
    page: wantedPage,
    timezone: shop.timezone,
  });
  const { groups, deletedPage, countsByKind, serviceDue, rentalsPage } = register;
  const fleetTotal = [...countsByKind.values()].reduce((sum, value) => sum + value, 0);
  // A view with nothing in it is not a view: an empty Deleted list falls back to the fleet rather
  // than rendering a heading over nothing.
  const showDeleted = deletedPage.total > 0 && (deletedView || fleetTotal === 0);
  // Same rule for the others: a view with nothing in it is not a view, and no chip reaches it.
  const shown: GearRegisterShown = showDeleted
    ? "deleted"
    : serviceView && serviceDue.length > 0
      ? "service"
      : rentalsPage !== null && rentalsPage.total > 0
        ? "rentals"
        : "fleet";
  // The register's one coral moment (ADR 20260827-clearwater-surface-language, decision 11): units
  // on the register, nothing out, nothing overdue.
  const allHome =
    shown === "fleet" &&
    kind === undefined &&
    find === undefined &&
    fleetTotal > 0 &&
    groups.out.length === 0 &&
    groups.overdue.length === 0;

  const banner = noticeFromParam(notice, NOTICES);
  const noticeField = noticeFromParam(notice, NOTICE_FIELD);
  const addStatus = notice && ADD_FORM_NOTICES.has(notice) ? banner : undefined;
  // "Marked returned — the unit is home." and the earned line say the same
  // thing; when the register has earned the line, the line is the better half.
  const pageBanner =
    noticeField || addStatus || (allHome && notice === "returned") ? undefined : banner;
  const fieldError = (field: "label" | "purchasedOn") =>
    noticeField === field && banner ? t(banner.key) : undefined;

  const addUnitControl = (
    <AddUnitControl
      className={buttonClass({
        variant: fleetTotal === 0 && showDeleted ? "secondary" : "primary",
      })}
      initialOpen={Boolean(addStatus)}
      title={t("gear.addUnit.title")}
    >
      <AddUnitForm
        t={t}
        keptScope={keptTypedScope(shopSlug, session.user.personId)}
        refused={Boolean(addStatus)}
        labelError={fieldError("label")}
        purchasedOnError={fieldError("purchasedOn")}
        status={addStatus && { tone: addStatus.tone, text: noticeField ? null : t(addStatus.key) }}
        focusKey={notice}
      />
    </AddUnitControl>
  );
  return (
    <StaffPage width="full">
      <FlashParams params={["notice", "undoId", "unit"]} />
      <ShopPageHeader
        title={t("gear.title")}
        // Rent out, then the page's primary "Add a unit"; the empty register
        // keeps its one door in the card below.
        actions={
          fleetTotal > 0 ? (
            <RegisterHeaderActions {...{ shopSlug, t, addUnitControl, rentingOut }} />
          ) : undefined
        }
      />
      {/* The register is the Gear section's first tab; the bench is the second
          (ADR 20261008-gear-work-orders). */}
      <StaffSectionTabs
        section="gear"
        current="gear"
        roles={session.user.roles}
        shop={shop}
        t={t}
      />

      <rentOut.RegisterRentOutPanel {...{ surface, shopSlug, search, t, locale }} />

      {notice === "deleted" && search.undoId ? (
        <UndoToast
          message={t("gear.notice.deleted")}
          action={restoreGearItemAction}
          fields={{ gearItemId: search.undoId }}
          pendingLabel={t("words.busy.undoing")}
          undoLabel={t("shared.undoToast.undo")}
          dismissLabel={t("shared.undoToast.dismiss")}
        />
      ) : pageBanner ? (
        <StaffNoticeBanner tone={pageBanner.tone}>{t(pageBanner.key)}</StaffNoticeBanner>
      ) : null}

      <div className="space-y-10">
        {fleetTotal === 0 && !showDeleted ? (
          <EmptyState title={t("gear.empty.heading")} action={addUnitControl} className="mt-4" />
        ) : (
          <GearRegisterView
            {...{
              register,
              fleetTotal,
              shown,
              kind,
              find,
              allHome,
              shopSlug,
              t,
              locale,
              todayLocal,
            }}
            celebrate={notice === "returned"}
            timeZone={shop.timezone}
          />
        )}

        {fleetTotal === 0 && showDeleted ? addUnitControl : null}
      </div>
    </StaffPage>
  );
}
