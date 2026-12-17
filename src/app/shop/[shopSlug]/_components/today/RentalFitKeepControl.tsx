import { keepRentalFitAction } from "@/app/shop/[shopSlug]/actions";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";

/**
 * **"Keep it"** — the evening's one tap on a size the day already proved (ADR
 * 20260904-reef-all-the-way-down, slice 16h).
 */
export function RentalFitKeepControl({
  reservationId,
  label,
  pendingLabel,
}: {
  reservationId: string;
  label: string;
  pendingLabel: string;
}) {
  return (
    <form action={keepRentalFitAction.bind(null, reservationId)}>
      <SubmitButton
        pendingLabel={pendingLabel}
        className={buttonClass({ variant: "secondary", size: "sm" })}
        observabilityAction="rental-fit-keep"
      >
        {label}
      </SubmitButton>
    </form>
  );
}
