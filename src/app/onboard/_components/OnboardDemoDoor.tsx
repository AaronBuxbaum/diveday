import { enterDemoAction } from "@/app/actions/demo";
import { FunnelTag } from "@/components/FunnelTag";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import type { DiverTranslator } from "@/i18n/messages";

/**
 * `/onboard`'s footer line offering the demo, on both faces of the page (the closed door and the
 * keyed form).
 */
export function OnboardDemoDoor({ t }: { t: DiverTranslator }) {
  return (
    <div>
      {t("account.onboard.demoNote")}{" "}
      <form action={enterDemoAction} className="contents">
        <FunnelTag source="onboard-demo" />
        <SubmitButton
          pendingLabel={t("marketing.common.gettingReady")}
          className={buttonClass({ variant: "link", size: "sm", flush: true, className: "-my-3" })}
        >
          {t("account.onboard.tryLiveDemo")}
        </SubmitButton>
      </form>
    </div>
  );
}
