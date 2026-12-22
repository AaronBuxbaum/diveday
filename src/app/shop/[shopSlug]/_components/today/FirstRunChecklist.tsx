import Link from "next/link";
import { Copyable } from "@/components/Copyable";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import { DoorChevron, LedgerGroup, LedgerRow } from "@/components/ui/ledger";
import { SettledCheck } from "@/components/ui/SettledCheck";
import { DIVE_AREAS } from "@/content/dive-areas";
import { DIVE_SITE_TEMPLATES } from "@/content/dive-site-templates";
import type { Shop } from "@/db/schema";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { getMigrationGuide } from "@/lib/public-site/migration-guides";
import { catalogAreasForShop } from "@/lib/shop-setup/curated-defaults";
import { FIRST_RUN_STEP_COUNT } from "@/lib/shop-setup/onboarding";

/**
 * A new, real shop's Today is otherwise an empty work queue. Each completion state comes from a
 * real query, never a dismiss-and-forget flag. **Day zero is a state of the home, never a wizard**
 * (ADR 20260827-first-light, decision 6, in the grammar ADR 20260827-clearwater-surface-language
 * gives every other surface).
 */

/**
 * The fix on the **one** step that cannot be the row itself: Stripe's, whose anchor has to do a
 * full navigation (see its row below). Every other open step ends in nothing at all — the row is
 * the door, and `LedgerRow` draws that chevron itself.
 */
function StepDoorLabel({ label }: { label: string }) {
  return (
    <span className="flex shrink-0 items-center gap-3 text-sm font-medium text-primary">
      {label}
      <DoorChevron ink="current" />
    </span>
  );
}

function ChecklistStep({
  title,
  body,
  done,
  doneLabel,
  doneBadge,
  href,
  actionLabel,
  primary,
}: {
  title: string;
  body: string;
  done: boolean;
  doneLabel: string;
  doneBadge: string;
  href: string;
  actionLabel: string;
  /** This is the one open step carrying the page's primary. */
  primary: boolean;
}) {
  // One object, not two props: `LedgerRow`'s door is a union, so a row can never reach a reader as
  // a link with no accessible name.
  const door = done || primary ? {} : { href, linkLabel: actionLabel };
  return (
    <LedgerRow
      // A settled step says so in words as well as in the mark — `SettledCheck`
      // has no way to be used as a bare tick — and it stands where that step's
      // button used to be, so a finished row offers nothing to press.
      trailing={
        done ? (
          <SettledCheck settled label={doneBadge} />
        ) : primary ? (
          <Link
            href={href}
            data-first-run-primary="true"
            className={buttonClass({ size: "sm", variant: "primary" })}
          >
            {actionLabel}
          </Link>
        ) : // **Nothing: the row is the door**.
        null
      }
      {...door}
    >
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 text-sm text-muted">{done ? doneLabel : body}</p>
      </div>
    </LedgerRow>
  );
}

/** The path of the public schedule's address, for display: `/s/blue-mantis`. */
export function schedulePathOf(url: string): string {
  if (url.startsWith("/")) return url;
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function FirstRunChecklist({
  shopSlug,
  scheduleUrl,
  contactDone,
  profileDone,
  diveSiteCount,
  unitsDone,
  releaseDone,
  emergencyDone,
  tripDone = false,
  privateTrip = null,
  diversDone = false,
  teamDone = false,
  switchingFrom = null,
  stripeDone,
  hideAction,
  shop,
  doneCount,
  t,
}: {
  shopSlug: string;
  scheduleUrl: string;
  contactDone: boolean;
  profileDone: boolean;
  diveSiteCount: number;
  /** The shop has saved its units at least once — see the step below. */
  unitsDone: boolean;
  /** The live release is no longer DiveDay's sample text (`isSampleRelease`). */
  releaseDone: boolean;
  /** The emergency card carries a number to dial (`emergencyCardHasNumbers`). */
  emergencyDone: boolean;
  /** A public departure exists. */
  tripDone?: boolean;
  /** The private departure sign-up made, while nothing is on sale. */
  privateTrip?: { id: string; title: string } | null;
  /** Any diver is on file. */
  diversDone?: boolean;
  /** Anyone besides the owner has been invited. */
  teamDone?: boolean;
  /** The switching guide the set-up request named: the import opens on it. */
  switchingFrom?: string | null;
  stripeDone: boolean;
  /** Hides the group for the whole shop; absent for a reader who may not. */
  hideAction?: () => Promise<void>;
  shop: Shop;
  doneCount: number;
  t: StaffTranslator;
}) {
  const siteDone = diveSiteCount > 0;
  const leaving = switchingFrom ? getMigrationGuide(switchingFrom)?.competitor : null;
  const localAreas = new Set(catalogAreasForShop(shop, DIVE_AREAS).map((area) => area.code));
  const localTemplateCount = DIVE_SITE_TEMPLATES.filter((template) =>
    localAreas.has(template.area),
  ).length;
  // The one primary walks the steps in the order they are listed; Stripe's row
  // is a plain link of its own and never carries it.
  const order = [
    ["contact", contactDone],
    ["profile", profileDone],
    ["units", unitsDone],
    ["site", siteDone],
    ["release", releaseDone],
    ["emergency", emergencyDone],
    ["trip", tripDone],
    ["divers", diversDone],
    ["team", teamDone],
  ] as const;
  const nextStep = order.find(([, done]) => !done)?.[0] ?? null;
  // The departure sign-up made is private until the shop prices it, so the step
  // opens that departure's edit rather than a blank one beside it.
  const tripStep = privateTrip
    ? {
        title: t("shopHome.firstRun.tripPrivateTitle", { title: privateTrip.title }),
        body: t("shopHome.firstRun.tripPrivateBody"),
        href: `${shopPath(shopSlug, "trips", privateTrip.id)}?view=edit`,
        action: t("shopHome.firstRun.tripPrivateAction"),
      }
    : {
        title: t("shopHome.firstRun.tripTitle"),
        body: t("shopHome.firstRun.tripBody"),
        href: `/shop/${shopSlug}/schedule/board?add=1`,
        action: t("shopHome.firstRun.tripAction"),
      };
  const importHref = `${shopPath(shopSlug, "settings", "import")}${
    switchingFrom ? `?from=${encodeURIComponent(switchingFrom)}` : ""
  }`;

  return (
    <LedgerGroup
      as="h2"
      id="first-run-heading"
      label={t("shopHome.firstRun.groupLabel")}
      meta={t("shopHome.firstRun.progress", { done: doneCount, total: FIRST_RUN_STEP_COUNT })}
    >
      <p className="text-sm text-muted">{t("shopHome.firstRun.subtitle")}</p>
      <ol className="mt-3">
        <ChecklistStep
          title={t("shopHome.firstRun.contactTitle")}
          body={t("shopHome.firstRun.contactBody")}
          done={contactDone}
          doneLabel={t("shopHome.firstRun.contactDone")}
          doneBadge={t("shopHome.firstRun.doneBadge")}
          // Straight to the open contact row — the settings hub keeps its forms behind summary
          // rows, and a link that promises a form must land on it open.
          href={`/shop/${shopSlug}/settings#contact`}
          actionLabel={t("shopHome.firstRun.contactAction")}
          primary={nextStep === "contact"}
        />
        <ChecklistStep
          title={t("shopHome.firstRun.profileTitle")}
          body={t("shopHome.firstRun.profileBody")}
          done={profileDone}
          doneLabel={t("shopHome.firstRun.profileDone")}
          doneBadge={t("shopHome.firstRun.doneBadge")}
          href={`/shop/${shopSlug}/settings/profile`}
          actionLabel={t("shopHome.firstRun.profileAction")}
          primary={nextStep === "profile"}
        />
        <ChecklistStep
          title={t("shopHome.firstRun.unitsTitle")}
          body={t("shopHome.firstRun.unitsBody", {
            currency: shop.currency.toUpperCase(),
            depth: t(
              shop.depthUnit === "feet"
                ? "shopHome.firstRun.unitsFeet"
                : "shopHome.firstRun.unitsMeters",
            ),
            temperature: t(
              shop.temperatureUnit === "fahrenheit"
                ? "shopHome.firstRun.unitsFahrenheit"
                : "shopHome.firstRun.unitsCelsius",
            ),
          })}
          done={unitsDone}
          doneLabel={t("shopHome.firstRun.unitsDone")}
          doneBadge={t("shopHome.firstRun.doneBadge")}
          href={`/shop/${shopSlug}/settings#units`}
          actionLabel={t("shopHome.firstRun.unitsAction")}
          primary={nextStep === "units"}
        />
        <ChecklistStep
          title={t("shopHome.firstRun.siteTitle")}
          body={
            localTemplateCount > 0
              ? t("shopHome.firstRun.siteBody", { count: localTemplateCount })
              : t("shopHome.firstRun.siteBodyOwn")
          }
          done={siteDone}
          doneLabel={t("shopHome.firstRun.siteDone", { count: diveSiteCount })}
          doneBadge={t("shopHome.firstRun.doneBadge")}
          // The **library**, not its blank form (slice 10d). A shop with no sites is offered two
          // doors there — write one, or take one of the 34 published Florida templates — and a link
          // that lands straight on an empty form has quietly made that choice for them (ADR
          // 20260827-the-shops-shelves).
          href={`/shop/${shopSlug}/dive-sites`}
          actionLabel={t("shopHome.firstRun.siteAction")}
          primary={nextStep === "site"}
        />
        {/* **The one legal document, read before anyone can sign it.** Sign-up
            publishes DiveDay's sample release as version 1, so the first
            departure saved below lists a trip whose divers sign words nobody at
            the shop has read. Placed before the departure for that reason, and
            done only when the live text is the shop's own (third UX review,
            item 30). The door lands on the editor open (`#release`). */}
        <ChecklistStep
          title={t("shopHome.firstRun.releaseTitle")}
          body={t("shopHome.firstRun.releaseBody")}
          done={releaseDone}
          doneLabel={t("shopHome.firstRun.releaseDone")}
          doneBadge={t("shopHome.firstRun.doneBadge")}
          href={`${shopPath(shopSlug, "settings", "waivers")}#release`}
          actionLabel={t("shopHome.firstRun.releaseAction")}
          primary={nextStep === "release"}
        />
        <ChecklistStep
          title={t("shopHome.firstRun.emergencyTitle")}
          body={t("shopHome.firstRun.emergencyBody")}
          done={emergencyDone}
          doneLabel={t("shopHome.firstRun.emergencyDone")}
          doneBadge={t("shopHome.firstRun.doneBadge")}
          href={shopPath(shopSlug, "settings", "emergency-reference")}
          actionLabel={t("shopHome.firstRun.emergencyAction")}
          primary={nextStep === "emergency"}
        />
        <ChecklistStep
          title={tripStep.title}
          body={tripStep.body}
          done={tripDone}
          doneLabel={t("shopHome.firstRun.tripDone")}
          doneBadge={t("shopHome.firstRun.doneBadge")}
          href={tripStep.href}
          actionLabel={tripStep.action}
          primary={nextStep === "trip"}
        />
        <LedgerRow
          trailing={
            <Copyable
              layout="inline"
              flush
              value={scheduleUrl}
              copyLabel={t("shopHome.firstRun.scheduleCopy")}
              copiedLabel={t("words.did.copied")}
              failedLabel={t("shopHome.firstRun.scheduleCopyFailed")}
            />
          }
        >
          <div className="min-w-0">
            <p className="font-medium">{t("shopHome.firstRun.scheduleTitle")}</p>
            <p className="mt-0.5 text-sm text-muted">{t("shopHome.firstRun.scheduleBody")}</p>
            <a
              href={scheduleUrl}
              target="_blank"
              rel="noreferrer"
              className="-my-3 flex min-h-11 max-w-full items-center pt-1 font-mono text-xs text-muted underline-offset-2 hover:underline"
            >
              <span className="truncate">{schedulePathOf(scheduleUrl)}</span>
            </a>
          </div>
        </LedgerRow>
        <ChecklistStep
          title={t("shopHome.firstRun.diversTitle")}
          body={
            leaving
              ? t("shopHome.firstRun.diversBodyFrom", { system: leaving })
              : t("shopHome.firstRun.diversBody")
          }
          done={diversDone}
          doneLabel={t("shopHome.firstRun.diversDone")}
          doneBadge={t("shopHome.firstRun.doneBadge")}
          href={importHref}
          actionLabel={t("shopHome.firstRun.diversAction")}
          primary={nextStep === "divers"}
        />
        <ChecklistStep
          title={t("shopHome.firstRun.teamTitle")}
          body={t("shopHome.firstRun.teamBody")}
          done={teamDone}
          doneLabel={t("shopHome.firstRun.teamDone")}
          doneBadge={t("shopHome.firstRun.doneBadge")}
          href={shopPath(shopSlug, "settings", "team")}
          actionLabel={t("shopHome.firstRun.teamAction")}
          primary={nextStep === "team"}
        />
        <LedgerRow
          trailing={
            stripeDone ? (
              <SettledCheck settled label={t("shopHome.firstRun.doneBadge")} />
            ) : (
              <a
                href={`/shop/${shopSlug}/settings/connect`}
                className={`${tapTargetLinkClass} hover:underline`}
              >
                <StepDoorLabel label={t("shopHome.firstRun.stripeAction")} />
              </a>
            )
          }
        >
          <div className="min-w-0">
            <p className="font-medium">{t("shopHome.firstRun.stripeTitle")}</p>
            <p className="mt-0.5 text-sm text-muted">
              {stripeDone ? t("shopHome.firstRun.stripeDone") : t("shopHome.firstRun.stripeBody")}
            </p>
          </div>
        </LedgerRow>
      </ol>
      {hideAction ? (
        <form action={hideAction} className="mt-2 flex justify-end">
          <SubmitButton
            pendingLabel={t("shopHome.firstRun.hide")}
            className={buttonClass({ size: "sm", variant: "ghost" })}
          >
            {t("shopHome.firstRun.hide")}
          </SubmitButton>
        </form>
      ) : null}
    </LedgerGroup>
  );
}
