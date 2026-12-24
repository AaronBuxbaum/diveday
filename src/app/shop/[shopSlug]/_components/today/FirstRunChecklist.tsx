import Link from "next/link";
import { Copyable } from "@/components/Copyable";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import { DoorChevron, LedgerGroup, LedgerRow } from "@/components/ui/ledger";
import { SettledCheck } from "@/components/ui/SettledCheck";
import type { Shop } from "@/db/schema";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { FIRST_RUN_STEP_COUNT } from "@/lib/shop-setup/onboarding";
import { type FirstRunProgress, type FirstRunStep, firstRunSteps } from "./first-run-steps";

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
  step,
  doneBadge,
  primary,
}: {
  step: FirstRunStep;
  doneBadge: string;
  /** This is the one open step carrying the page's primary. */
  primary: boolean;
}) {
  const { title, body, done, href, action } = step;
  // One object, not two props: `LedgerRow`'s door is a union, so a row can never reach a reader as
  // a link with no accessible name.
  const door = done || primary ? {} : { href, linkLabel: action };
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
            {action}
          </Link>
        ) : // **Nothing: the row is the door**.
        null
      }
      {...door}
    >
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 text-sm text-muted">{body}</p>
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
  shop,
  shopSlug,
  scheduleUrl,
  doneCount,
  stripeDone,
  hideAction,
  t,
  ...progress
}: FirstRunProgress & {
  shop: Shop;
  shopSlug: string;
  scheduleUrl: string;
  doneCount: number;
  stripeDone: boolean;
  /** Hides the group for the whole shop; absent for a reader who may not. */
  hideAction?: () => Promise<void>;
  t: StaffTranslator;
}) {
  const { beforeSchedule, afterSchedule } = firstRunSteps(t, shop, shopSlug, progress);
  // The one primary walks the steps in the order they are listed; Stripe's row
  // is a plain link of its own and never carries it.
  const nextStep = [...beforeSchedule, ...afterSchedule].find((step) => !step.done);
  const doneBadge = t("shopHome.firstRun.doneBadge");
  const stepRow = (step: FirstRunStep) => (
    <ChecklistStep key={step.id} step={step} doneBadge={doneBadge} primary={step === nextStep} />
  );

  return (
    <LedgerGroup
      as="h2"
      id="first-run-heading"
      label={t("shopHome.firstRun.groupLabel")}
      meta={t("shopHome.firstRun.progress", { done: doneCount, total: FIRST_RUN_STEP_COUNT })}
    >
      <p className="text-sm text-muted">{t("shopHome.firstRun.subtitle")}</p>
      <ol className="mt-3">
        {beforeSchedule.map(stepRow)}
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
        {afterSchedule.map(stepRow)}
        <LedgerRow
          trailing={
            stripeDone ? (
              <SettledCheck settled label={doneBadge} />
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
