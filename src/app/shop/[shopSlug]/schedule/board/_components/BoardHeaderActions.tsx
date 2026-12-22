import Link from "next/link";
import { MoreMenu } from "@/components/MoreMenu";
import { buttonClass } from "@/components/ui/button";
import { menuRowClass } from "@/components/ui/menu";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { callPanelHref } from "@/lib/messages/took-a-call";
import { publicSchedulePath } from "@/lib/public-site/public-routes";

/**
 * **One primary, the board's own act; its peers at one weight**: "Add a departure" leads for a role
 * that can make one; a role that cannot sees "Add a booking" lead instead.
 */
export function BoardHeaderActions({
  st,
  shopSlug,
  canConfigure,
  week,
}: {
  st: StaffTranslator;
  shopSlug: string;
  canConfigure: boolean;
  week: string | undefined;
}) {
  return (
    <>
      {canConfigure ? (
        <Link
          href={`/shop/${shopSlug}/schedule/board?add=1${week ? `&week=${encodeURIComponent(week)}` : ""}`}
          data-board-add
          scroll={false}
          className={buttonClass()}
        >
          {st("schedule.builder.addDeparture")}
        </Link>
      ) : (
        <Link href={callPanelHref(shopSlug)} className={buttonClass()}>
          {st("schedule.addBooking")}
        </Link>
      )}
      <div className="hidden md:contents">
        {canConfigure ? (
          <Link href={callPanelHref(shopSlug)} className={buttonClass({ variant: "secondary" })}>
            {st("schedule.addBooking")}
          </Link>
        ) : null}
        <Link href={publicSchedulePath(shopSlug)} className={buttonClass({ variant: "secondary" })}>
          {st("schedule.viewPublicPage")}
        </Link>
      </div>
      <MoreMenu label={st("schedule.more")} className="md:hidden">
        {canConfigure ? (
          <Link href={callPanelHref(shopSlug)} className={menuRowClass("quiet", { gutter: false })}>
            {st("schedule.addBooking")}
          </Link>
        ) : null}
        <Link
          href={publicSchedulePath(shopSlug)}
          className={menuRowClass("quiet", { gutter: false })}
        >
          {st("schedule.viewPublicPage")}
        </Link>
      </MoreMenu>
    </>
  );
}
