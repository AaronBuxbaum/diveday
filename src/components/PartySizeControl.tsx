"use client";

import { useTranslations } from "next-intl";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { heldChoice } from "@/components/ui/held-choice";
import { Select } from "@/components/ui/Select";
import { segmentClass, segmentedTrackClass } from "@/components/ui/segmented";
import { TapButton } from "@/components/ui/TapButton";
import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";

/**
 * The largest party that still reads as a row of choices rather than a list.
 * Above it the control falls back to the `<Select>` — see the comment at the
 * branch below (ADR 20260827-the-divers-thread, decision 2).
 */
const SEGMENTED_PARTY_LIMIT = 6;

function PartySizeStepper({
  size,
  limit,
  hydrated,
  onChange,
}: {
  size: number;
  limit: number;
  hydrated: boolean;
  onChange: (size: number) => void;
}) {
  const t = useTranslations();
  return (
    <div>
      <p id="party-size-label" className="text-sm font-semibold">
        {t("party.numberOfDivers")}
      </p>
      <fieldset
        aria-labelledby="party-size-label"
        className="mt-2 flex w-fit items-center gap-3"
        data-hydrated={hydrated ? "true" : "false"}
      >
        <TapButton
          aria-label={t("party.fewerPeople")}
          disabled={size <= 1}
          onClick={() => onChange(Math.max(1, size - 1))}
          className={buttonClass({ variant: "secondary", size: "icon" })}
        >
          <span aria-hidden="true">-</span>
        </TapButton>
        <output
          aria-live="polite"
          className="min-w-11 text-center text-base font-semibold tabular-nums"
        >
          {t("party.diverCountOption", { count: size })}
        </output>
        <TapButton
          aria-label={t("party.morePeople")}
          disabled={size >= limit}
          onClick={() => onChange(Math.min(limit, size + 1))}
          className={buttonClass({ variant: "secondary", size: "icon" })}
        >
          <span aria-hidden="true">+</span>
        </TapButton>
        <input type="hidden" name="partySize" value={size} />
      </fieldset>
    </div>
  );
}

/**
 * **How many people are booking**: a stepper, a row of choices a thumb can hit,
 * or a select past six, then the one way out for a group bigger than the
 * seats left. Owns no state; the party editor holds the size.
 */
export function PartySizeControl({
  countControl,
  size,
  limit,
  hydrated,
  increasedToLimit,
  groupRequestHref,
  onChange,
}: {
  countControl: "choices" | "stepper";
  size: number;
  limit: number;
  hydrated: boolean;
  increasedToLimit: boolean;
  groupRequestHref: string | undefined;
  onChange: (size: number) => void;
}) {
  const t = useTranslations();
  const segmented = limit <= SEGMENTED_PARTY_LIMIT;
  const counts = Array.from({ length: limit }, (_, index) => index + 1);
  return (
    <>
      {/* A party of six or fewer is a row of choices a thumb can hit; past that
          it is a list to pick from. `MAX_PUBLIC_PARTY_SIZE` is 20, and a
          twenty-segment track fits no phone at any label size, so the `<Select>`
          stays the honest control above the fold-out point (ADR
          20260827-the-divers-thread, decision 2 — the party count as a segmented
          row up to six, falling back to the select). Both shapes carry the same
          accessible name and the same `data-hydrated` flag, so anything asking
          for "People" finds one element either way. */}
      {countControl === "stepper" ? (
        <PartySizeStepper size={size} limit={limit} hydrated={hydrated} onChange={onChange} />
      ) : segmented ? (
        <div>
          <p id="party-size-label" className="text-sm font-semibold">
            {t("party.numberOfDivers")}
          </p>
          {/* Deliberately **not** `SegmentedControl`: that one is a row of
              `<Link>`s for moving between routes or views, and a party count is
              a form input whose value has to reach `FormData` and survive a
              refused server parse with everything the diver typed still on
              screen. Radios named `partySize` do that; a navigation control
              cannot. The track and its segments come from the same recipe,
              `segmented.ts`, so the two read as one grammar and nest the same
              way (a copy of the recipe once drew square-cornered segments
              inside a rounder track). */}
          {/* **The segment reads as a number, not a sentence.** Six segments
              spelling "1 diver … 6 divers" are wider than any phone, so the
              track wrapped — and because each segment also grew to fill its
              row, the leftovers landed as one stretched pill centred under
              four siblings, which is what a shop reported as looking broken.
              The group is captioned "People" directly above, so the
              numeral is the whole answer; the plural sentence stays as each
              radio's accessible name, which is both what a screen reader
              announces and what the specs match on. The radio is `sr-only`,
              so its label draws the global ring from `has-[:focus-visible]`
              — keyboard focus only, as on the embed page's look. */}
          <div
            role="radiogroup"
            aria-labelledby="party-size-label"
            data-hydrated={hydrated ? "true" : "false"}
            className={`mt-2 w-fit max-w-full ${segmentedTrackClass}`}
          >
            {counts.map((count) => (
              <label
                key={count}
                className={`inline-flex min-h-11 min-w-11 flex-1 cursor-pointer items-center justify-center px-2.5 text-sm tabular-nums transition-colors has-[:focus-visible]:focus-ring ${segmentClass(
                  { selected: size === count },
                )}`}
              >
                <input
                  type="radio"
                  name="partySize"
                  value={count}
                  ref={heldChoice(size === count)}
                  checked={size === count}
                  onChange={() => onChange(count)}
                  aria-label={t("party.diverCountOption", { count })}
                  className="sr-only"
                />
                {t("party.diverCountShort", { count })}
              </label>
            ))}
          </div>
        </div>
      ) : (
        <FieldGrid columns={1} className="max-w-48">
          <Field label={t("party.numberOfDivers")} className="text-base">
            <Select
              name="partySize"
              value={size}
              data-hydrated={hydrated ? "true" : "false"}
              onChange={(event) => onChange(Number(event.target.value))}
              className={controlClass}
            >
              {counts.map((count) => (
                <option key={count} value={count}>
                  {t("party.diverCountOption", { count })}
                </option>
              ))}
            </Select>
          </Field>
        </FieldGrid>
      )}
      {/* The select tops out at `limit` (either MAX_PUBLIC_PARTY_SIZE or
          however many seats remain) — a bigger group has no way to book itself
          here, so it needs an explicit way out rather than a dead end at the
          last option. */}
      {limit < MAX_PUBLIC_PARTY_SIZE && increasedToLimit && size === limit ? (
        // The shop's address and number stand once in the page body, in
        // the "Questions?" line under this card, and once in the footer
        //; this line points there.
        <p className="-mt-2 text-sm text-muted">
          {groupRequestHref ? (
            <a
              href={groupRequestHref}
              className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4"
            >
              {t("party.bigGroupRequest", { count: limit })}
            </a>
          ) : (
            t("party.bigGroupContactGeneric", { count: limit })
          )}
        </p>
      ) : null}
    </>
  );
}
