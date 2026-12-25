import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { StaffTranslator } from "@/i18n/staff-messages";

/**
 * **Move a crew member to another boat that day**: one form, one write (`moveTripCrewAction`), so
 * they are never on neither boat or on both.
 */
export function CrewMoveForm({
  tripId,
  crew,
  targets,
  action,
  t,
}: {
  tripId: string;
  crew: readonly { id: string; fullName: string }[];
  /** Already worded: the boat's time in the shop's zone, then its title. */
  targets: readonly { id: string; label: string }[];
  action: (formData: FormData) => Promise<void>;
  t: StaffTranslator;
}) {
  if (crew.length === 0 || targets.length === 0) return null;
  return (
    <details className="group/crew-move">
      <summary
        className={buttonClass({
          variant: "link",
          size: "sm",
          flush: true,
          className: "list-none [&::-webkit-details-marker]:hidden",
        })}
      >
        {t("trips.crew.move.trigger")}
      </summary>
      <form action={action} className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
        <Field label={t("trips.crew.move.who")} htmlFor={`crew-move-who-${tripId}`}>
          <Select
            id={`crew-move-who-${tripId}`}
            name="personId"
            required
            defaultValue=""
            className={controlClass}
          >
            <option value="">{t("trips.crew.move.choose")}</option>
            {crew.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.fullName}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("trips.crew.move.to")} htmlFor={`crew-move-to-${tripId}`}>
          <Select
            id={`crew-move-to-${tripId}`}
            name="toTripId"
            required
            defaultValue=""
            className={controlClass}
          >
            <option value="">{t("trips.crew.move.choose")}</option>
            {targets.map((target) => (
              <option key={target.id} value={target.id}>
                {target.label}
              </option>
            ))}
          </Select>
        </Field>
        <SubmitButton
          pendingLabel={t("trips.crew.move.pending")}
          className={buttonClass({
            variant: "secondary",
            size: "sm",
            className: "self-start sm:self-end",
          })}
        >
          {t("trips.crew.move.submit")}
        </SubmitButton>
      </form>
    </details>
  );
}
