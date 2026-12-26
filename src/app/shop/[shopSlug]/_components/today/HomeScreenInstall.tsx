"use client";

import { useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { sectionCardClass } from "@/components/ui/card";
import { TapButton } from "@/components/ui/TapButton";
import { useHomeScreenInstall } from "@/components/use-home-screen-install";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

/**
 * One quiet card at the foot of Today, after the Logbook's work (ADR 20260907-in-your-hands, slice
 * 19e).
 */
export function HomeScreenInstall() {
  const t = useStaffTranslations();
  const { platform, canPrompt, busy, failed, install, dismiss } = useHomeScreenInstall();
  const [showSteps, setShowSteps] = useState(false);

  async function openPrompt() {
    if (!(await install())) setShowSteps(true);
  }

  if (!platform || (platform === "android-other" && !canPrompt && !busy)) return null;
  const ios = platform.startsWith("ios");
  const steps = ios
    ? ([
        ...(platform === "ios-other" ? (["openSafari"] as const) : []),
        "share",
        "scroll",
        "add",
      ] as const)
    : (["chromeMenu", "chromeAdd"] as const);
  const stepsOpen = !canPrompt && showSteps;
  return (
    <aside
      data-home-screen-install
      aria-label={t("shopHome.install.action")}
      className={sectionCardClass({ className: "mt-10" })}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <p className="min-w-0 flex-1 basis-[24ch] text-base font-medium text-balance">
          {t("shopHome.install.body")}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <TapButton
            disabled={busy}
            aria-expanded={canPrompt ? undefined : stepsOpen}
            className={buttonClass({ variant: "secondary", size: "sm" })}
            onClick={canPrompt || busy ? openPrompt : () => setShowSteps((open) => !open)}
          >
            {t("shopHome.install.action")}
          </TapButton>
          <TapButton
            className={buttonClass({ variant: "ghost", size: "sm", flush: true })}
            onClick={dismiss}
          >
            {t("shopHome.install.dismiss")}
          </TapButton>
        </div>
      </div>
      {failed ? (
        <p role="status" className="mt-3 text-sm text-muted">
          {t("shopHome.install.promptFailed")}
        </p>
      ) : null}
      {stepsOpen ? (
        <div className="mt-4 border-t border-border pt-4">
          <ul
            aria-label={t("shopHome.install.stepsLabel")}
            className="list-disc space-y-2 ps-5 text-sm"
          >
            {steps.map((step) => (
              <li key={step}>
                {step === "share" ? <ShareGlyph /> : null}
                {t(`shopHome.install.${step}`)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </aside>
  );
}

function ShareGlyph() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      className="me-1 inline size-4 align-text-bottom"
    >
      <path d="M8 5l4-4 4 4M12 1v14M5 10H3v12h18V10h-2" />
    </svg>
  );
}
