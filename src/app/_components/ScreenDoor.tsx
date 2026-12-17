import { enterDemoAction } from "@/app/actions/demo";
import { FunnelTag } from "@/components/FunnelTag";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import type { DemoRoleId } from "@/lib/demo/demo-roles";
import type { FunnelSource } from "@/lib/reports/funnel";

/** A screen's one door into the demo, as the role that screen belongs to. */
export function ScreenDoor({
  locale,
  demoRole,
  source,
  label,
}: {
  locale: DiverLocale;
  demoRole: DemoRoleId;
  source: FunnelSource;
  label: string;
}) {
  const t = diverTranslator(locale);
  return (
    <form action={enterDemoAction} className="contents">
      <FunnelTag source={source} />
      <input type="hidden" name="role" value={demoRole} />
      <SubmitButton
        pendingLabel={t("marketing.common.gettingReady")}
        className={buttonClass({
          variant: "link",
          arrow: true,
          flush: true,
          className: "mt-2 self-start",
        })}
      >
        {label}
      </SubmitButton>
    </form>
  );
}
