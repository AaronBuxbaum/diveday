"use client";

import { type ReactNode, useState } from "react";
import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FormStatus } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { SeatMove } from "./roster-model";

/** Presentation only: a deliberate destination; the action still checks eligibility and capacity. */
export function MoveSeatControl({
  bookingId,
  targets,
  action,
  carriedChartersNote,
  partyNote,
  partySeats = 1,
  refusal,
  sheet = false,
  dismiss,
}: {
  bookingId: string;
  targets: readonly (SeatMove["targets"][number] & { availability: string })[];
  action: SeatMove["action"];
  carriedChartersNote?: string;
  /** Said on a party lead's form, which moves the whole party and posts `party=1`. */
  partyNote?: string;
  /** The seats that move together; a departure with fewer left cannot be chosen. */
  partySeats?: number;
  refusal?: string;
  /** The form alone, with no door of its own: the opened guest's More menu opens it as a sheet. */
  sheet?: boolean;
  /** The sheet's own "Never mind", in place of the one that closes this disclosure. */
  dismiss?: ReactNode;
}) {
  const [selected, setSelected] = useState("");
  const t = useStaffTranslations();
  type Target = (typeof targets)[number];
  const groups = new Map<string, [Target, ...Target[]]>();
  for (const target of targets) {
    const day = groups.get(target.localDay);
    if (day) day.push(target);
    else groups.set(target.localDay, [target]);
  }
  const usableChoice = targets.some(
    (target) => target.id === selected && target.seatsLeft >= partySeats,
  );
  const form = (
    <form action={action} className={sheet ? "flex flex-col gap-3" : "mt-2 flex flex-col gap-3"}>
      <input type="hidden" name="bookingId" value={bookingId} />
      {partyNote ? <input type="hidden" name="party" value="1" /> : null}
      <FormStatus className="text-base">{refusal}</FormStatus>
      <Field
        label={t("trips.roster.moveSeatTo")}
        description={t("trips.roster.moveSeatNote")}
        htmlFor={`move-seat-${bookingId}`}
      >
        <Select
          id={`move-seat-${bookingId}`}
          name="toTripId"
          required
          value={selected}
          onChange={(event) => setSelected(event.currentTarget.value)}
          className={controlClass}
        >
          <option value="">{t("trips.roster.moveSeatChoose")}</option>
          {[...groups].map(([day, entries]) => (
            <optgroup key={day} label={entries[0].dayLabel}>
              {entries.map((target) => (
                <option key={target.id} value={target.id} disabled={target.seatsLeft < partySeats}>
                  {target.dayLabel} · {target.timeLabel} · {target.label} · {target.availability}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </Field>
      {partyNote ? <p className="text-base">{partyNote}</p> : null}
      {carriedChartersNote ? (
        <p className="text-base text-warning-strong">{carriedChartersNote}</p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <SubmitButton
          pendingLabel={t("trips.roster.moveSeatPending")}
          disabled={!usableChoice}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("trips.roster.moveSeatSubmit")}
        </SubmitButton>
        {dismiss ?? (
          <TapButton
            className={buttonClass({ variant: "ghost", size: "sm" })}
            onClick={(event) => {
              setSelected("");
              const disclosure = event.currentTarget.closest("details");
              if (disclosure) {
                disclosure.open = false;
                disclosure.querySelector("summary")?.focus();
              }
            }}
          >
            {t("words.dismiss.neverMind")}
          </TapButton>
        )}
      </div>
    </form>
  );
  if (sheet) return form;
  return (
    <AutoOpenDetails
      id={`move-booking-${bookingId}`}
      openOnHash={`move-booking-${bookingId}`}
      open={Boolean(refusal)}
      className="group/move-seat basis-full scroll-mt-24"
    >
      <summary
        className={buttonClass({
          variant: "link",
          size: "sm",
          flush: true,
          className: "list-none [&::-webkit-details-marker]:hidden",
        })}
      >
        {t("trips.roster.moveSeat")}
      </summary>
      {form}
    </AutoOpenDetails>
  );
}
