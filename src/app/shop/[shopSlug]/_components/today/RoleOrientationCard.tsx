import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { TONE_PANEL_LG_CLASS } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { orientationTourText } from "@/i18n/orientation-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";

type OrientationTour = ReturnType<typeof orientationTourText>;

/**
 * A day-one hire's first-visit orientation on Today, for the seasonal hire
 * handed a login and never told where anything lives.
 * Reuses the demo role tour's shape (title/desc/"Try:" prompt, `DemoBanner`)
 * but with real-shop content pointed at the role's actual daily surface —
 * the manifest for a captain, check-in for crew. Dismissal is a plain form
 * submit (no client JS needed) so it works even on a spotty dock connection,
 * and persists per account (`user_accounts.orientation_dismissed_at`) rather
 * than per browser, so it stays dismissed across the shop's shared devices.
 *
 * The full card renders only when Today has no work to show. On a working day
 * the page's one idea is the queue, and a tinted orientation box above it
 * pushed the work below the fold on a phone — so a busy Today gets
 * `RoleOrientationLine` instead: the same pointer and the same dismissal in
 * one quiet line the reader can take or leave without scrolling past a card.
 *
 * **Neither form renders while the shop's first-bookable card is up.** Two
 * onboarding moments on one screen is neither of them being the moment; the
 * page decides that (`src/app/shop/[shopSlug]/page.tsx`), and the bookable
 * card — which happens once per shop, ever — wins.
 *
 * **No emoji.** The 💡 that led both forms is a glyph the Clearwater ADRs
 * refuse on a staff surface; the words carry it (ADR
 * 20260827-clearwater-surface-language).
 */
export function RoleOrientationCard({
  tourHref,
  dismissAction,
  tour,
  t,
}: {
  tourHref: string;
  dismissAction: () => Promise<void>;
  tour: OrientationTour;
  t: StaffTranslator;
}) {
  return (
    <section
      aria-labelledby="role-orientation-heading"
      // The stations' `lg` inset, on the bed they sit on.
      className={`mb-10 ${TONE_PANEL_LG_CLASS} border-primary/25 bg-primary/5`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 id="role-orientation-heading" className={SECTION_TITLE_CLASS}>
            {t("shopHome.orientation.heading")}
          </h2>
          <p className="mt-4 font-medium">{tour.title}</p>
          <p className="mt-1 text-sm text-muted">{tour.desc}</p>
          <p className="mt-3 text-sm">
            <span className="font-semibold text-foreground">
              {t("shopHome.orientation.tryLabel")}
            </span>{" "}
            <Link href={tourHref} className="font-medium text-primary hover:underline">
              {tour.tryThis}
            </Link>
          </p>
        </div>
        <form action={dismissAction} className="shrink-0" data-scroll-reset="true">
          <SubmitButton
            pendingLabel={t("shopHome.orientation.dismiss")}
            className={buttonClass({
              variant: "secondary",
              size: "sm",
            })}
          >
            {t("shopHome.orientation.dismiss")}
          </SubmitButton>
        </form>
      </div>
    </section>
  );
}

/**
 * The busy-day form of the orientation: one muted line — the pointer as a link, the same
 * per-account dismissal — so a new hire still finds their bearings without the queue losing its
 * place at the top of the page.
 */
export function RoleOrientationLine({
  tourHref,
  dismissAction,
  tour,
  t,
}: {
  tourHref: string;
  dismissAction: () => Promise<void>;
  tour: OrientationTour;
  t: StaffTranslator;
}) {
  return (
    // "Got it" is flush: on a phone it wraps to a line of its own and its word lands on the
    // sentence's column, not 12px inside it.
    <div className="mb-6 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted">
      <p className="min-w-0">
        {t("shopHome.orientation.lineHeading")}{" "}
        <Link href={tourHref} className="font-medium text-primary hover:underline">
          {tour.tryThis}
        </Link>
      </p>
      <form action={dismissAction} className="shrink-0" data-scroll-reset="true">
        <SubmitButton
          pendingLabel={t("shopHome.orientation.dismiss")}
          className={buttonClass({ variant: "ghost", size: "sm", flush: true })}
        >
          {t("shopHome.orientation.dismiss")}
        </SubmitButton>
      </form>
    </div>
  );
}
