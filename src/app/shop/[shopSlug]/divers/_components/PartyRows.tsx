"use client";

import { useRef, useState } from "react";
import { readKeptTyped } from "@/components/KeepTypedOnRefusal";
import { buttonClass } from "@/components/ui/button";
import { controlClass, legendClass } from "@/components/ui/form";
import { useFillForm } from "@/components/use-fill-form";
import { useHydrated } from "@/components/use-hydrated";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { PARTY_FORM, PARTY_MAX, partyMemberField } from "@/lib/bookings/seat-party-form";
import { PersonExtras } from "./PersonExtras";

function keptParty(scope: string) {
  const fields = readKeptTyped(PARTY_FORM, scope);
  const numbers = Object.keys(fields ?? {})
    .map((name) => /^member-(\d+)-name$/.exec(name)?.[1])
    .filter((value): value is string => value !== undefined)
    .map(Number)
    .sort((a, b) => a - b)
    .slice(0, PARTY_MAX - 1);
  return fields && numbers.length > 0 ? { fields, numbers } : null;
}

/**
 * **The rest of a walk-in family, on the same form**. The form's own fields are the first person;
 * each "Add another person" row is one more, with their own optional email and phone (so their
 * ready link reaches them, not only the first person), what they are coming as and the party form's
 * "Under 18" tick (`PersonExtras`), and the whole party is seated together in one transaction
 * (`seatParty`).
 */
export function PartyRows({
  restore,
  keptScope,
  dobMax,
}: {
  /** The latest plausible date of birth, for each row's date field. */
  dobMax: string;
  /** `keptTypedScope`: this shop and this staffer. */
  keptScope: string;
  /** The page came back with this form's refusal: rebuild the rows that were sent. */
  restore: boolean;
}) {
  const t = useStaffTranslations();
  const hydrated = useHydrated();
  const anchor = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<number[]>([]);
  const [next, setNext] = useState(1);
  const [fill, setFill] = useState<Record<string, string> | null>(null);

  // Rebuild the rows a refused submit carried, and fill them once they exist.
  const refused = hydrated && restore ? keptScope : null;
  const [restored, setRestored] = useState<string | null>(null);
  if (refused !== restored) {
    setRestored(refused);
    const kept = refused === null ? null : keptParty(refused);
    if (kept) {
      setRows(kept.numbers);
      setNext(Math.max(...kept.numbers) + 1);
      setFill(kept.fields);
    }
  }
  useFillForm(anchor, fill);

  const add = () => {
    setNext(next + 1);
    setRows([...rows, next]);
  };

  return (
    <div ref={anchor} className="col-span-full grid gap-4" data-testid="seat-party">
      {rows.map((number, index) => (
        <fieldset key={number} className="grid gap-3 rounded-lg border border-border p-4">
          <legend className={`${legendClass} text-sm font-medium`}>
            {t("divers.page.party.person", { n: String(index + 2) })}
          </legend>
          <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <label className="grid gap-1 text-sm">
              <span className="font-medium">{t("divers.page.fullNameLabel")}</span>
              <input
                name={partyMemberField(number, "name")}
                required
                maxLength={120}
                autoComplete="off"
                className={controlClass}
              />
            </label>
            <button
              type="button"
              onClick={() => setRows((current) => current.filter((row) => row !== number))}
              aria-label={t("divers.page.party.removeFor", { n: String(index + 2) })}
              className={buttonClass({ variant: "ghost" })}
            >
              {t("divers.page.party.remove")}
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">
              <span className="font-medium">{t("divers.page.emailLabel")}</span>
              <input
                name={partyMemberField(number, "email")}
                type="email"
                maxLength={320}
                autoComplete="off"
                className={controlClass}
              />
            </label>
            <label className="grid gap-1 text-sm">
              <span className="font-medium">{t("divers.page.phoneLabel")}</span>
              <input
                name={partyMemberField(number, "phone")}
                type="tel"
                maxLength={40}
                autoComplete="off"
                className={controlClass}
              />
            </label>
          </div>
          <PersonExtras row={number} typeField={partyMemberField(number, "type")} dobMax={dobMax} />
        </fieldset>
      ))}
      {rows.length < PARTY_MAX - 1 ? (
        <div>
          <button
            type="button"
            onClick={add}
            disabled={!hydrated}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("divers.page.party.add")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
