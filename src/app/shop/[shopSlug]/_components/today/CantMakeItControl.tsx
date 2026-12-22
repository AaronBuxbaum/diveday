import { askForCoverAction } from "@/app/shop/[shopSlug]/actions";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import type { StaffTranslator } from "@/i18n/staff-messages";

export function CantMakeItControl({
  tripId,
  title,
  asked,
  t,
}: {
  tripId: string;
  title: string;
  asked: boolean;
  t: StaffTranslator;
}) {
  return (
    <form action={askForCoverAction.bind(null, { tripId, asked: !asked })}>
      <SubmitButton
        pendingLabel={t("words.busy.saving")}
        ariaLabel={t(asked ? "today.yourWeek.canMakeItAria" : "today.yourWeek.cantMakeItAria", {
          trip: title,
        })}
        className={buttonClass({ variant: "secondary", size: "sm" })}
        observabilityAction="crew-cover"
      >
        {t(asked ? "today.yourWeek.canMakeIt" : "today.yourWeek.cantMakeIt")}
      </SubmitButton>
    </form>
  );
}

export function CoverAskedLine({ t }: { t: StaffTranslator }) {
  return (
    <p className="mt-1 text-sm font-medium text-warning-strong">{t("today.yourWeek.coverAsked")}</p>
  );
}
