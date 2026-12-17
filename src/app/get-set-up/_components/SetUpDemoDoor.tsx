import { enterDemoAction } from "@/app/actions/demo";
import { FunnelTag } from "@/components/FunnelTag";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import type { DiverTranslator } from "@/i18n/messages";
import type { FunnelSource } from "@/lib/reports/funnel";

/** The demo, offered on the thank-you page to a reader waiting on a reply. */
export function SetUpDemoDoor({ t, source }: { t: DiverTranslator; source: FunnelSource }) {
  return (
    <form action={enterDemoAction} className="flex w-full flex-col items-stretch gap-3 text-start">
      <FunnelTag source={source} />
      <SubmitButton
        pendingLabel={t("marketing.common.gettingReady")}
        className={buttonClass({ variant: "secondary" })}
      >
        {t("marketing.common.tryDemo")}
      </SubmitButton>
    </form>
  );
}
