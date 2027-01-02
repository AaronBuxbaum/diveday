"use client";

import { useTranslations } from "next-intl";
import type { ShareSheet } from "@/components/browser-support";
import { copyToClipboard } from "@/components/Copyable";
import { TapButton } from "@/components/ui/TapButton";
import { useDismissAfter } from "@/components/use-dismiss-after";

const QUIET_LINK_CLASS =
  "inline-flex min-h-11 items-center font-medium text-primary hover:underline";

export function TripActions({
  calendarUrl,
  shareUrl,
  wallet,
}: {
  calendarUrl: string;
  wallet?: { href: string; label: string };
  /** What "share with a buddy" actually hands over. */
  shareUrl?: string;
}) {
  const t = useTranslations("trip");
  const [status, , flash] = useDismissAfter<"idle" | "copied" | "failed">("idle", 4000);

  async function shareTrip() {
    const url = shareUrl ?? window.location.href;
    const data = {
      title: document.title,
      text: t("shareText"),
      url,
    };
    const browser: ShareSheet = navigator;
    if (browser.share) {
      await browser.share(data).catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
      });
      return;
    }
    // Reuses Copyable's own clipboard write (src/components/Copyable.tsx) —
    // this button isn't Copyable-shaped (it shares a `buttonClass` row with
    // "Add to calendar" and only falls back to a copy when the Web Share API
    // is unavailable), but the write itself is never hand-rolled here.
    const ok = await copyToClipboard(url);
    flash(ok ? "copied" : "failed");
  }

  const label =
    status === "copied"
      ? t("linkCopied")
      : status === "failed"
        ? t("linkCopyFailed")
        : t("shareWithBuddy");
  const announcement =
    status === "copied"
      ? t("linkCopiedAnnouncement")
      : status === "failed"
        ? t("linkCopyFailed")
        : "";

  return (
    // Two quiet text links inside the hero, not a row of buttons under it (ADR
    // 20260827-the-divers-thread, decision 2): a button-shaped thing sitting between the price and
    // the one primary action competes with it however light its fill is.
    <fieldset className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
      <legend className="sr-only">{t("planAndShare")}</legend>
      <a href={calendarUrl} className={QUIET_LINK_CLASS}>
        {t("addToCalendar")}
      </a>
      {wallet ? (
        <>
          <span aria-hidden="true" className="text-muted">
            ·
          </span>
          <a href={wallet.href} className={QUIET_LINK_CLASS}>
            {wallet.label}
          </a>
        </>
      ) : null}
      <span aria-hidden="true" className="text-muted">
        ·
      </span>
      <TapButton onClick={shareTrip} className={QUIET_LINK_CLASS}>
        {label}
      </TapButton>
      <span className="sr-only" aria-live="polite">
        {announcement}
      </span>
    </fieldset>
  );
}
