import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/components/ui/button";
import type { personThread } from "@/db/messages/inbound-messages";
import type { listDiverRecordNotes } from "@/db/platform/internal-notes";
import type { pagedDiverActivity } from "@/db/platform/operations";
import type { personSentMessages } from "@/features/messages/person-sent-messages";
import type { loadDiverGear } from "@/features/people/diver-record";
import type { splitDiverStatus } from "@/features/people/diver-status";
import type { LastKnownDive } from "@/features/people/last-dive";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { DiverNotice } from "@/lib/people/diver-notices";
import { noticeForForm } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { counterRentalFormPath } from "../../../gear/rentals/rental-form";
import { ActivitySection } from "./ActivitySection";
import { CertificationsGroup } from "./CertificationsGroup";
import { ConversationWithAssists } from "./ConversationWithAssists";
import { DiverDetailsGroup } from "./DiverDetailsGroup";
import { DiverFileGroupDisclosure } from "./DiverFileGroupDisclosure";
import { DiverNotesSection } from "./DiverNotesSection";
import { GearAndSizes } from "./GearAndSizes";
import { LastDiveGroup } from "./LastDiveGroup";
import { SentMessagesSection } from "./SentMessagesSection";
import type { DiverProfile, Shop } from "./shared";
import { WaiverGroup } from "./WaiverGroup";
import { WorkOrdersGroup } from "./WorkOrdersGroup";

/**
 * **The diver's file**: every group on the record between the masthead and the story, as one list.
 */
// length-ok: over the limit when the rule was set
export function DiverFile({
  diver,
  shop,
  shopSlug,
  personId,
  locale,
  t,
  now,
  removed,
  edit,
  notice,
  statuses,
  gaps,
  gates,
  gear,
  thread,
  sent,
  notes,
  activityPage,
  lastDive,
  computerDiveCount,
  creditGroup,
}: {
  diver: DiverProfile;
  shop: Shop;
  shopSlug: string;
  personId: string;
  locale: string;
  t: StaffTranslator;
  now: Date;
  removed: boolean;
  edit: string | undefined;
  /** The page's `?notice=`, resolved once; each group takes its own. */
  notice: DiverNotice | undefined;
  /** The three notices the page already split out for its own reasons. */
  statuses: { cards?: DiverNotice; details?: DiverNotice; notes?: DiverNotice };
  gaps: ReturnType<typeof splitDiverStatus>;
  gates: { canOpenClearance: boolean; canOverrideFit: boolean };
  gear: Awaited<ReturnType<typeof loadDiverGear>>;
  thread: Awaited<ReturnType<typeof personThread>>;
  sent: Awaited<ReturnType<typeof personSentMessages>>;
  notes: Awaited<ReturnType<typeof listDiverRecordNotes>>;
  activityPage: Awaited<ReturnType<typeof pagedDiverActivity>>;
  lastDive: LastKnownDive;
  computerDiveCount: number;
  creditGroup: ReactNode;
}) {
  return (
    <div>
      <WaiverGroup
        diver={diver}
        shopSlug={shopSlug}
        personId={personId}
        locale={locale}
        t={t}
        timezone={shop.timezone}
        canOpenClearance={gates.canOpenClearance}
        status={noticeForForm(notice, "waiver")}
        gap={gaps.file.waiver}
      />
      <CertificationsGroup
        diver={diver}
        shop={shop}
        shopSlug={shopSlug}
        personId={personId}
        locale={locale}
        t={t}
        status={statuses.cards}
        gap={gaps.file.certification}
        canAssist={gear.canAssist}
      />
      <LastDiveGroup
        diver={diver}
        known={lastDive}
        personId={personId}
        today={calendarDateInTimezone(now, shop.timezone)}
        timezoneDay={(date) => calendarDateInTimezone(date, shop.timezone)}
        locale={locale}
        t={t}
        removed={removed}
        status={noticeForForm(notice, "last-dive")}
      />
      <DiverDetailsGroup
        diver={diver}
        personId={personId}
        t={t}
        locale={locale}
        timezone={shop.timezone}
        country={shop.addressCountry}
        status={statuses.details}
        gap={gaps.file.contact}
        // \`edit=1\` is only ever set by the roster's "Add a diver" form, which lands here with a
        // name and little else. \`FlashParams\` strips it from the URL straight away, so a reload
        // or a shared link is the ordinary collapsed page.
        open={edit === "1" || statuses.details?.tone === "danger"}
      />
      <ConversationWithAssists
        entries={thread}
        diverName={diver.person.fullName}
        personId={personId}
        locale={locale}
        timezone={shop.timezone}
        now={now}
        // `removed` alone, never `removed || anonymizedAt`: the CHECK
        // `people_anonymized_stays_removed` makes an anonymized person removed
        // by construction, so the second term could never add a case.
        removed={removed}
        t={t}
        status={noticeForForm(notice, "reply")}
      />
      <SentMessagesSection messages={sent} locale={locale} timezone={shop.timezone} t={t} />
      <GearAndSizes
        diver={diver}
        shopSlug={shopSlug}
        personId={personId}
        rentalItems={shop.rentalItems}
        counterRentals={gear.counterRentals}
        rentGearHref={gear.hasFleet ? counterRentalFormPath(shopSlug, { personId }) : undefined}
        canOverride={gates.canOverrideFit}
        locale={locale}
        t={t}
        status={noticeForForm(notice, "fit")}
        canAssist={gear.canAssist}
      />
      {creditGroup}
      <WorkOrdersGroup
        shopSlug={shop.slug}
        timezone={shop.timezone}
        personId={personId}
        gear={gear}
        locale={locale}
        t={t}
        status={noticeForForm(notice, "work-orders")}
      />
      {!removed && shop.computerDivesEnabled ? (
        <DiverFileGroupDisclosure
          id="computer-dives"
          label={t("computerDives.title")}
          summary={
            computerDiveCount > 0
              ? t("divers.file.computerDiveCount", { count: computerDiveCount })
              : t("divers.file.noneOnFile")
          }
        >
          <Link
            href={`/shop/${shopSlug}/divers/${personId}/computer-dives`}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("computerDives.title")}
          </Link>
        </DiverFileGroupDisclosure>
      ) : null}
      <DiverNotesSection
        notes={notes}
        shopSlug={shopSlug}
        personId={personId}
        locale={locale}
        timezone={shop.timezone}
        t={t}
        status={statuses.notes}
      />
      <ActivitySection
        page={activityPage}
        shopSlug={shopSlug}
        personId={personId}
        locale={locale}
        timezone={shop.timezone}
        t={t}
      />
    </div>
  );
}
