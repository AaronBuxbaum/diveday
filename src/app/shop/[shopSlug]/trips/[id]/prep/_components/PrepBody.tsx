import type { ReactNode } from "react";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { buttonClass } from "@/components/ui/button";
import type { NoticeTone } from "@/components/ui/tone";
import type { TripUnitToCheckIn } from "@/db/gear/gear";
import type { TripPrep } from "@/features/trips/trip-prep";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { shopOffersNitrox } from "@/lib/gear/rentals";
import { noticeCountParam, noticeFromParam } from "@/lib/platform/staff-notices";
import type { PrepGrouping } from "@/lib/trips/dive-prep";
import { scopedId } from "@/lib/trips/element-id";
import { assignmentCounts } from "./assignment-counts";
import { PrepAssignedPaper, PrepAssignments } from "./PrepAssignments";
import { PrepBackFromBoat } from "./PrepBackFromBoat";
import { PrepFitGaps } from "./PrepFitGaps";
import { PrepKitList } from "./PrepKitList";
import { PrepLunch } from "./PrepLunch";
import { PrepPickups } from "./PrepPickups";
import { PrepTanks } from "./PrepTanks";
import type { PrepView } from "./prep-view";

/** `?notice=` codes the Gear tab's forms redirect back with. Read through
 * `noticeFromParam`, never a bare index — the param is attacker-supplied.
 * `counted`: the sentence names `?count=`, and without a readable one says
 * nothing. */
const GEAR_NOTICES: Record<string, { tone: NoticeTone; key: StaffMessageKey; counted?: true }> = {
  "gear-released": { tone: "success", key: "gear.prep.notice.released" },
  "gear-already-checked-out": { tone: "warning", key: "gear.prep.notice.alreadyCheckedOut" },
  "gear-not-found": { tone: "danger", key: "gear.notice.notFound" },
  "gear-already-returned": { tone: "warning", key: "gear.notice.alreadyReturned" },
  "gear-returned-set": { tone: "success", key: "gear.notice.returnedSet" },
  "gear-returned-flagged": { tone: "success", key: "gear.notice.returnedFlagged" },
  "gear-returned-set-pulled": {
    tone: "success",
    key: "gear.notice.returnedSetPulled",
    counted: true,
  },
  "gear-handed-over": { tone: "success", key: "gear.prep.notice.handedOver" },
  "gear-nothing-to-hand-over": { tone: "warning", key: "gear.notice.nothingToHandOver" },
  "gear-concern-needs-words": { tone: "warning", key: "gear.notice.concernNeedsWords" },
  "gear-nothing-out": { tone: "warning", key: "gear.notice.nothingOut" },
  // Every Gear-tab action's refused parse (`prep/actions.ts`): never a silent tap.
  invalid: { tone: "danger", key: "gear.notice.invalid" },
};

/**
 * **The morning packing list, without a page around it.** The header, the notice flash and the
 * reads stay with each caller, because a printed sheet and a screen want different ones.
 */
export function PrepBody({
  prep,
  t,
  locale,
  timeZone,
  shopSlug,
  tripId,
  rentalItems,
  notice,
  noticeCount,
  grouping,
  groupPath,
  cancelled,
  sailed = false,
  home = false,
  backFromBoat = [],
  emptyState = null,
  idPrefix,
  paper = false,
  className,
}: {
  prep: TripPrep;
  t: StaffTranslator;
  locale: string;
  timeZone: string;
  shopSlug: string;
  tripId: string;
  /**
   * `shops.rental_items` — what this shop offers at all, which is one of the
   * three things that decide whether the nitrox split renders.
   */
  rentalItems: string[];
  /** The raw `?notice=`, read through `noticeFromParam` and never indexed. */
  notice: string | undefined;
  /** The raw `?count=` a counted notice names, read through `noticeCountParam`. */
  noticeCount?: string;
  grouping: PrepGrouping;
  /** What the two groupings link to — this list's own page, at a different `?group=`. */
  groupPath: string;
  /**
   * A cancelled trip leaves bookings active, but derived pack/pick instructions no longer apply.
   * Centralize this rule so screen and paper agree; printed sheets cannot be corrected later.
   */
  cancelled: boolean;
  /**
   * **A boat at sea packs nothing more**. Once it has left the dock (`departureSailed`), "6 people
   * missing rental sizes", "12 pieces still to pick" and "Assign all" are instructions for a
   * morning that is over.
   */
  sailed?: boolean;
  /**
   * **The boat is home**: the list leads with `backFromBoat`, every unit still out, one answer per
   * unit, and the per-diver hand-over and set return below give way to it, so a unit has one way
   * home.
   */
  home?: boolean;
  /** Units out on this departure (`listTripUnitsToCheckIn`); read only once home. */
  backFromBoat?: readonly TripUnitToCheckIn[];
  /** What stands here when there is nobody to pack for. */
  emptyState?: ReactNode;
  /** See `src/lib/trips/element-id.ts`: set on the paper day, absent on a route. */
  idPrefix?: string;
  /** The trip packet's paper (`TripPacket`, B03): no notice, no controls. */
  paper?: boolean;
  /**
   * **The gap between the list's sections, which is the page's to set** — `space-y-10` from both
   * callers.
   */
  className: string;
}) {
  const { checklist, gearFleetTotal, assignmentRows } = prep;
  const view: PrepView = {
    prep,
    t,
    locale,
    timeZone,
    shopSlug,
    tripId,
    idPrefix,
    cancelled,
    sailed,
    home,
    paper,
  };
  // A shop that has never offered nitrox can never have live nitrox data here (setBookingNitrox
  // fails closed), so this is purely cosmetic for that common case — but a shop that *disabled*
  // nitrox after a diver requested it (with or without a verified card) must not have this trip's
  // already-real tank split or blocker silently disappear out from under the crew.
  const Assignments = paper ? PrepAssignedPaper : PrepAssignments;
  const showNitrox =
    shopOffersNitrox(rentalItems) ||
    checklist.tanks.nitrox > 0 ||
    checklist.nitroxBlockers.length > 0;

  const counts = assignmentCounts(assignmentRows, []);
  const offersTasks =
    !paper && !cancelled && !sailed && !home && gearFleetTotal > 0 && assignmentRows.length > 0;

  const gearCount = noticeCountParam(noticeCount);
  const gearNotice = noticeFromParam(notice, GEAR_NOTICES);
  const gearBanner =
    gearNotice && (!gearNotice.counted || gearCount !== null) ? gearNotice : undefined;
  const banner =
    gearBanner && !paper ? (
      <StaffNoticeBanner tone={gearBanner.tone}>
        {t(gearBanner.key, { count: gearCount ?? 0 })}
      </StaffNoticeBanner>
    ) : null;

  return (
    <>
      {checklist.diverCount === 0 && checklist.crewCount === 0 && checklist.snorkelVests === 0 ? (
        emptyState
      ) : (
        <div className={className}>
          {offersTasks ? (
            <nav aria-label={t("tripPrep.tasksLabel")} className="flex flex-wrap gap-x-5 gap-y-1">
              <a
                href={`#${scopedId(idPrefix, "kit-heading")}`}
                className={buttonClass({ variant: "link", flush: true })}
              >
                {t("tripPrep.pullList")}
              </a>
              {counts.missing > 0 ? (
                <a
                  href={`#${scopedId(idPrefix, "assignments-heading")}`}
                  className={buttonClass({ variant: "link", flush: true })}
                >
                  {t("tripPrep.piecesToAssign", { count: counts.missing })}
                </a>
              ) : null}
            </nav>
          ) : null}
          {home ? banner : null}
          {home && !paper ? (
            <PrepBackFromBoat
              units={backFromBoat}
              tripId={tripId}
              t={t}
              locale={locale}
              timeZone={timeZone}
              idPrefix={idPrefix}
            />
          ) : null}
          {cancelled ? (
            // Said, not merely absent: a staffer who knows the list lives here must not read the
            // gap as a bug, and an empty packing list that says nothing reads as "nothing to pull",
            // which is the one thing it must never say by accident.
            <p className="text-muted">{t("tripPrep.cancelledNothingToPack")}</p>
          ) : (
            <>
              <PrepTanks view={view} showNitrox={showNitrox} />
              {sailed ? null : <PrepFitGaps view={view} />}
            </>
          )}

          <PrepPickups view={view} />

          {cancelled ? null : <PrepLunch view={view} />}

          {cancelled ? null : <PrepKitList view={view} grouping={grouping} groupPath={groupPath} />}

          {/* Which tagged unit each renting diver takes — the one part of this
              page that reserves anything, present only for a shop that keeps
              its fleet on the register. The assigned lines print with the
              packing list; the controls do not. The notice banner sits above
              the section's own gate: a refusal like gear-not-found is exactly
              the case where the row (or the whole fleet) can be gone, and the
              staffer still gets told what happened. */}
          {home ? null : banner}
          {gearFleetTotal > 0 && assignmentRows.length > 0 ? <Assignments view={view} /> : null}
        </div>
      )}
    </>
  );
}
