"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import { Copyable } from "@/components/Copyable";
import { buttonClass } from "@/components/ui/button";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { ShopNotice } from "@/components/ui/outcome";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { calendarFeedAction } from "./actions";
import { type FeedIssueState, type FeedScopeView, IDLE_FEED_ISSUE_STATE } from "./feed-panel-types";

function ActionButton({
  label,
  pendingLabel,
  variant,
}: {
  label: string;
  pendingLabel: string;
  variant: "primary" | "secondary" | "link" | "ghost";
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending}
      className={buttonClass(
        variant === "link" ? { variant, flush: true } : { variant, size: "sm" },
      )}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

/**
 * One subscribable scope: its current state, the buttons that change it, and — only in the response
 * that minted it — the link itself.
 */
export function CalendarFeedPanel({
  view,
  subscribed,
  createVariant,
}: {
  view: FeedScopeView;
  subscribed: boolean;
  /** Two panels share this screen, so the create button's weight is the caller's. */
  createVariant: "primary" | "secondary" | "link";
}) {
  const t = useStaffTranslations();
  // One state for both buttons.
  const [state, formAction] = useActionState<FeedIssueState, FormData>(
    calendarFeedAction,
    IDLE_FEED_ISSUE_STATE,
  );

  const mine = state.status === "issued" || state.status === "revoked";
  const scoped = mine && state.scope === view.scope;
  const issued = scoped && state.status === "issued" ? state : null;
  const denied = state.status === "denied";
  // The latest action for *this* scope wins over the server-rendered status,
  // which was computed before it ran.
  const live = scoped ? state.status === "issued" : subscribed;

  return (
    <section className="border-b border-border py-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">{view.name}</h2>
          <p className="mt-1 text-sm text-muted">{view.detail}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form action={formAction}>
            <input type="hidden" name="intent" value="issue" />
            <input type="hidden" name="scope" value={view.scope} />
            <input type="hidden" name="rotating" value={live ? "true" : "false"} />
            {live ? (
              <InlineConfirm
                triggerLabel={t("calendar.actions.rotate")}
                triggerClassName={buttonClass({ variant: "secondary", size: "sm" })}
                message={t("calendar.actions.confirmRotate")}
                confirmLabel={t("calendar.actions.confirmRotateButton")}
                cancelLabel={t("words.dismiss.neverMind")}
                pendingLabel={t("calendar.actions.rotating")}
              />
            ) : (
              <ActionButton
                label={t("calendar.actions.create")}
                pendingLabel={t("calendar.actions.creating")}
                variant={createVariant}
              />
            )}
          </form>
          {live ? (
            <form action={formAction}>
              <input type="hidden" name="intent" value="revoke" />
              <input type="hidden" name="scope" value={view.scope} />
              <InlineConfirm
                triggerLabel={t("calendar.actions.turnOff")}
                triggerClassName={buttonClass({ variant: "ghost", size: "sm" })}
                message={t("calendar.actions.confirmTurnOff")}
                confirmLabel={t("calendar.actions.confirmTurnOffButton")}
                cancelLabel={t("words.dismiss.neverMind")}
                pendingLabel={t("calendar.actions.turningOff")}
              />
            </form>
          ) : null}
        </div>
      </div>
      {live && !issued ? (
        <div className="mt-3 text-sm text-muted">
          <p>{view.subscribedLabel}</p>
          <p className="mt-1">{view.lastReadLabel ?? t("calendar.status.neverRead")}</p>
        </div>
      ) : null}

      {denied ? (
        <ShopNotice tone="danger" className="mt-4">
          {t("calendar.notice.denied")}
        </ShopNotice>
      ) : null}

      {issued ? (
        <div className="mt-4 rounded-inset border border-primary/25 bg-primary/5 p-4">
          <h3 className="text-sm font-semibold text-foreground">{t("calendar.newLink.heading")}</h3>
          <p className="mt-1 text-sm text-foreground">{t("calendar.newLink.shownOnce")}</p>
          <div className="mt-3 grid gap-2">
            <Copyable
              label={t("calendar.newLink.webcalLabel")}
              hint={t("calendar.newLink.webcalHint")}
              value={issued.webcalUrl}
              copyLabel={t("calendar.actions.copy")}
              copiedLabel={t("words.did.copied")}
              failedLabel={t("calendar.actions.copyFailed")}
            />
            <Copyable
              label={t("calendar.newLink.httpsLabel")}
              hint={t("calendar.newLink.httpsHint")}
              value={issued.httpsUrl}
              copyLabel={t("calendar.actions.copy")}
              copiedLabel={t("words.did.copied")}
              failedLabel={t("calendar.actions.copyFailed")}
            />
          </div>
          <p className="mt-3 text-xs text-muted">{t("calendar.warning.shared")}</p>
          {issued.rotated ? (
            <p className="mt-1 text-xs text-muted">{t("calendar.warning.rotate")}</p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
