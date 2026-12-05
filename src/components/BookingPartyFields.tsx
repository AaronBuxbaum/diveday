"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { SMS_CONSENT_ONCE_FILLED, SmsConsentNote } from "@/components/SmsConsentNote";
import { buttonClass } from "@/components/ui/button";
import { ChoicePill, ChoiceRow, controlClass, Field, FieldGrid } from "@/components/ui/form";
import { segmentClass, segmentedTrackClass } from "@/components/ui/segmented";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { juniorRuleForAge } from "@/lib/certifications/junior-rule";
import { JUNIOR_MINIMUM_AGE } from "@/lib/people/age";
import { suggestEmailTypo } from "@/lib/people/email-typo";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { initialBookingPartySize, MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";
import { emptyMember, usePartyMembers } from "./use-party-members";

// **One slot per bookable seat, derived rather than listed.** This was a
// six-name tuple, which silently became the real cap the moment
// MAX_PUBLIC_PARTY_SIZE rose above it: the select offered twenty, `slice(0,
// size)` rendered six, and a party of nine submitted three blank names for
// boxes that were never on screen (caught in review of issue #725). Deriving
// it means the form and the validator cannot disagree about how many divers a
// booking holds.
//
// The values are only React keys, and they are stable per position — which is
// all the comment at the `key=` below asks for: raising the party size mounts
// the newly-added fieldsets and leaves the ones already on screen alone, so
// `rise-in` plays for what just appeared.
const diverSlots = Array.from({ length: MAX_PUBLIC_PARTY_SIZE }, (_, index) => `diver-${index}`);

/**
 * The largest party that still reads as a row of choices rather than a list.
 * Above it the control falls back to the `<select>` — see the comment at the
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
        <button
          type="button"
          aria-label={t("party.fewerPeople")}
          disabled={size <= 1}
          onClick={() => onChange(Math.max(1, size - 1))}
          className={buttonClass({ variant: "secondary", size: "icon" })}
        >
          <span aria-hidden="true">-</span>
        </button>
        <output
          aria-live="polite"
          className="min-w-11 text-center text-base font-semibold tabular-nums"
        >
          {t("party.diverCountOption", { count: size })}
        </output>
        <button
          type="button"
          aria-label={t("party.morePeople")}
          disabled={size >= limit}
          onClick={() => onChange(Math.min(limit, size + 1))}
          className={buttonClass({ variant: "secondary", size: "icon" })}
        >
          <span aria-hidden="true">+</span>
        </button>
        <input type="hidden" name="partySize" value={size} />
      </fieldset>
    </div>
  );
}

/** What the departure says about depth, for the junior rule beside a child's age. */
export type JuniorFacts = {
  /** The deepest planned site, in metres as stored; null when none is planned. */
  deepestSiteMeters: number | null;
  depthUnit: DepthUnit;
};

/** Per-input error keyed by the field's form name, e.g. `email-0` or `phone`. */
export type BookingFieldErrors = Record<string, string>;

/**
 * The party editor for booking and waitlist forms. Controlled so a failed
 * server parse re-renders with everything the diver typed still in place
 * (the audit's "six divers' names, gone" was the redirect throwing it away).
 *
 * Email is the diver's only lifeline — confirmation, waiver, readiness link —
 * so it carries `autoComplete`/`inputMode` for autofill and a one-tap "did you
 * mean gmail.com?" correction. The nudge never blocks: the form submits
 * whatever was typed regardless.
 *
 * **Names and addresses, and nothing about anyone's diving.** This form does
 * not collect certification; the scoped `/ready/<token>` link lets its bearer
 * submit pending evidence for that booking afterward.
 *
 * **Steps of one sheet, not boxes inside a box** (ADR
 * 20260827-the-divers-thread, decision 2). Each diver's fieldset used to wear
 * its own `rounded-xl border` inside the booking card's own border, so a party
 * of three read as four nested frames; they are hairline-separated now and the
 * card is the only edge on the page.
 */
export function BookingPartyFields({
  maxPartySize,
  initialSize = 1,
  groupRequestHref,
  leadPhone = false,
  fieldErrors,
  rememberForShop,
  getTrustedServerTime,
  onSizeChange,
  lead,
  onLeadEmailSettled,
  participantChoices,
  onTypesChange,
  leadOnly = false,
  countControl = "choices",
  junior,
}: {
  maxPartySize: number;
  initialSize?: number;
  /** Booking uses a bounded stepper; waitlist retains its existing count choices. */
  countControl?: "choices" | "stepper";
  groupRequestHref?: string;
  /** Show an optional phone field for the lead booker (diver 1). */
  leadPhone?: boolean;
  fieldErrors?: BookingFieldErrors;
  /** Prefill from this shop's unexpired, explicitly opted-in device memory. */
  rememberForShop?: string | null;
  /** A server-clock read used to check the 30-day expiry before prefill. */
  getTrustedServerTime?: () => Promise<number>;
  /** Told every time the diver-selected party size changes (including on
   * mount), so a caller can show its own party-size-dependent content (task
   * 18's running total). Pass a stable reference (`useState`'s setter, not
   * an inline arrow) — this fires from an effect keyed on it. */
  onSizeChange?: (size: number) => void;
  /**
   * The lead diver as the shop already knows them, when the page was reached
   * through their own handoff (ADR 20260906-before-you-ask, decision 3).
   * Prefilled into the ordinary fields, which stay the doors to change them;
   * outranks the device's remembered diver, which is a weaker claim.
   */
  lead?: { fullName: string; email: string | null; phone: string | null } | null;
  /**
   * The lead's email once they leave the field with something in it (H-20260906-diveday-fill-already-knows b).
   * The caller may offer one link to that address; nothing comes back here,
   * and nothing on the form changes either way.
   */
  onLeadEmailSettled?: (email: string) => void;
  /**
   * The kinds of seat this departure sells, each already worded (with its
   * price) by the caller (ADR 20261007-participant-types). With more than one,
   * every person in the party gets a "Joining as" choice posted as
   * `participantType-N`; with one or none the form asks nothing and every seat
   * books as a diver, exactly as before. The server checks the answer against
   * the departure again, so this list is a convenience, not a gate.
   */
  participantChoices?: ReadonlyArray<{ type: ParticipantType; label: string }>;
  /**
   * Told the party's types whenever one changes or the party resizes, so the
   * caller's money block can price each seat. Pass a stable reference.
   */
  onTypesChange?: (types: ParticipantType[]) => void;
  /** The size and only the lead's details: a wait-list party (`TripFullSection`). */
  leadOnly?: boolean;
  /**
   * A boat departure's facts for a child's age: with it, "Under 18" also asks
   * the age and says the junior rule for it (issue #4897). Absent (a course,
   * where the course page states its own rule) the box asks nothing more.
   */
  junior?: JuniorFacts;
}) {
  const t = useTranslations();
  const [size, setSize] = useState(() => initialBookingPartySize(initialSize, maxPartySize));
  const [hydrated, setHydrated] = useState(false);
  const [increasedToLimit, setIncreasedToLimit] = useState(false);
  const changeSize = (next: number) => {
    setIncreasedToLimit(next === limit && next > size);
    setSize(next);
  };
  const { party, updateMember, rememberedDiver, forgetRememberedDiver, forgetCouldNotConfirm } =
    usePartyMembers(lead, rememberForShop, getTrustedServerTime);
  const [phone, setPhone] = useState(lead?.phone ?? "");
  const [blurred, setBlurred] = useState<Record<number, boolean>>({});
  // Per-member (index > 0 only): "use the main contact's email instead of
  // typing one" (task 21) — Priya's kids don't each need their own address.
  // The field is simply left out of the submission when checked (a disabled
  // input never lands in FormData), so the booking transaction takes the
  // same no-email walk-in path a counter booking already uses — a fresh
  // person row with no email, never a second row sharing the lead's address
  // (which would collide with it as "already booked" the moment a second
  // member opted in — see src/db/bookings/bookings/ and its "rolls back the whole
  // party" test). On by default: most parties are a family or a couple
  // booking together, and the box is one tap to untick for the friend who
  // wants their own reminders.
  const [leadEmailChoice, setLeadEmailChoice] = useState<Record<number, boolean>>({});
  const usesLeadEmail = (index: number) => index > 0 && (leadEmailChoice[index] ?? true);
  const [types, setTypes] = useState<ParticipantType[]>(() =>
    Array.from({ length: MAX_PUBLIC_PARTY_SIZE }, () => "diver" as const),
  );
  const asksType = (participantChoices?.length ?? 0) > 1;
  const limit = Math.max(1, Math.min(MAX_PUBLIC_PARTY_SIZE, maxPartySize));
  useEffect(() => setHydrated(true), []);
  useEffect(() => onSizeChange?.(size), [size, onSizeChange]);
  useEffect(() => onTypesChange?.(types.slice(0, size)), [types, size, onTypesChange]);

  const segmented = limit <= SEGMENTED_PARTY_LIMIT;
  const counts = Array.from({ length: limit }, (_, index) => index + 1);
  return (
    <>
      {/* A party of six or fewer is a row of choices a thumb can hit; past that
          it is a list to pick from. `MAX_PUBLIC_PARTY_SIZE` is 20, and a
          twenty-segment track fits no phone at any label size, so the `<select>`
          stays the honest control above the fold-out point (ADR
          20260827-the-divers-thread, decision 2 — the party count as a segmented
          row up to six, falling back to the select). Both shapes carry the same
          accessible name and the same `data-hydrated` flag, so anything asking
          for "People" finds one element either way. */}
      {countControl === "stepper" ? (
        <PartySizeStepper size={size} limit={limit} hydrated={hydrated} onChange={changeSize} />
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
              way. They were a copy until 2026-09-25, and the copy had kept
              `rounded-lg` segments 5px inside a 12px track, where a nested
              corner is 7px; before 2026-09-06 it carried `rounded-panel`
              (28px) around 8px segments, so the selected pill's corners stood
              outside the track's own curve at both ends. */}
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
                  checked={size === count}
                  onChange={() => changeSize(count)}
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
            <select
              name="partySize"
              value={size}
              data-hydrated={hydrated ? "true" : "false"}
              onChange={(event) => changeSize(Number(event.target.value))}
              className={controlClass}
            >
              {counts.map((count) => (
                <option key={count} value={count}>
                  {t("party.diverCountOption", { count })}
                </option>
              ))}
            </select>
          </Field>
        </FieldGrid>
      )}
      {/* The select tops out at `limit` (either MAX_PUBLIC_PARTY_SIZE or
          however many seats remain) — a bigger group has no way to book itself
          here, so it needs an explicit way out rather than a dead end at the
          last option (task 24). */}
      {limit < MAX_PUBLIC_PARTY_SIZE && increasedToLimit && size === limit ? (
        // The shop's address and number stand once in the page body, in
        // the "Questions?" line under this card, and once in the footer
        // (visual review 2026-10-24, B23); this line points there.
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
      {diverSlots.slice(0, leadOnly ? 1 : size).map((slot, index) => {
        const member = party[index] ?? emptyMember;
        const nameError = fieldErrors?.[`fullName-${index}`];
        const emailError = fieldErrors?.[`email-${index}`];
        const suggestion = blurred[index] ? suggestEmailTypo(member.email) : null;
        return (
          // Keyed by a stable slot name, so raising the party size only mounts
          // the newly-added fieldsets — `rise-in`'s entrance plays for those,
          // not the ones already on screen, explaining what just changed
          // instead of the page silently jumping taller (design/principles.md #5).
          // A wrapper carries the hairline rather than the `<fieldset>` itself:
          // a `<legend>` is laid out *in* its fieldset's block-start border,
          // so putting the rule there would leave a gap punched through it
          // exactly where the step's own name sits.
          <div key={slot} className="rise-in border-t border-border pt-4">
            <fieldset>
              {/* The card's one caption — "People" above, "Who is
                  diving" in the card — in foreground ink, with the same 8px to
                  what it captions that the count's track keeps (`mt-2`). It
                  was the muted one of three spellings, sitting on "Name". The
                  8px is the body's `mt-2`, as `ChoiceFieldset` puts its gap on
                  its body and never on the legend (K-72): the one gap under
                  it, to "Name" or to the remembered line, and nothing under it
                  takes a margin of its own. */}
              <legend className="text-sm font-semibold">
                {index === 0 ? t("party.yourDetails") : t("party.diverN", { number: index + 1 })}
              </legend>
              <div className="mt-2">
                {index === 0 && rememberedDiver ? (
                  <p className="mb-3 text-sm text-muted">
                    {t.rich("party.rememberedChip", {
                      name: rememberedDiver.fullName,
                      strong: (chunks) => (
                        <strong className="font-semibold text-foreground">{chunks}</strong>
                      ),
                      button: (chunks) => (
                        <button
                          type="button"
                          onClick={forgetRememberedDiver}
                          className="relative text-base font-medium text-primary before:absolute before:-inset-x-1 before:-inset-y-3 before:min-h-11 before:content-[''] hover:underline"
                        >
                          {chunks}
                        </button>
                      ),
                    })}
                  </p>
                ) : null}
                {index === 0 && forgetCouldNotConfirm ? (
                  <p role="status" className="mb-3 text-sm text-muted">
                    {t("party.rememberClearUnconfirmed")}
                  </p>
                ) : null}
                {/* One box to a row. Name and Email stood side by side in a
                  478px card body, which left Email 231px and cut a prefilled
                  address at its right padding; the card is narrow enough on
                  every screen that each box wants its whole width. */}
                <FieldGrid columns={1}>
                  <Field
                    label={
                      index === 0
                        ? t("party.nameLabel")
                        : t("party.diverNameLabel", { number: index + 1 })
                    }
                    className="text-base"
                    error={nameError}
                  >
                    <input
                      name={`fullName-${index}`}
                      required={index === 0}
                      placeholder={index > 0 ? t("party.guestN", { number: index + 1 }) : undefined}
                      maxLength={120}
                      // Every slot gets a real autofill token (task 22) — a
                      // browser scopes repeated `name`/`email` tokens per
                      // fieldset via `section-*`, so diver 2's autofill offer
                      // never collides with diver 1's. `autoComplete="off"` here
                      // used to suppress that entirely for every diver past the
                      // first, which is exactly the friction Priya hits typing
                      // three names by hand on a phone.
                      autoComplete={index === 0 ? "name" : `section-diver${index} name`}
                      value={member.fullName}
                      onChange={(event) => updateMember(index, { fullName: event.target.value })}
                      className={controlClass}
                    />
                  </Field>
                  {asksType && participantChoices ? (
                    <Field
                      label={t("participants.joiningAs")}
                      className="text-base"
                      error={fieldErrors?.[`participantType-${index}`]}
                    >
                      <select
                        name={`participantType-${index}`}
                        value={types[index] ?? "diver"}
                        onChange={(event) => {
                          const next = participantChoices.find(
                            (choice) => choice.type === event.target.value,
                          );
                          if (!next) return;
                          setTypes((current) =>
                            current.map((type, i) => (i === index ? next.type : type)),
                          );
                        }}
                        className={controlClass}
                      >
                        {participantChoices.map((choice) => (
                          <option key={choice.type} value={choice.type}>
                            {choice.label}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : null}
                  {!usesLeadEmail(index) ? (
                    <Field
                      label={
                        index === 0
                          ? t("party.emailLabel")
                          : t("party.diverEmailLabel", { number: index + 1 })
                      }
                      className="text-base"
                      error={emailError}
                      description={
                        suggestion ? (
                          <button
                            type="button"
                            onClick={() => updateMember(index, { email: suggestion })}
                            className={buttonClass({
                              variant: "link",
                              size: "sm",
                              flush: true,
                              className: "justify-self-start",
                            })}
                          >
                            {t("party.didYouMeanEmail", { email: suggestion })}
                          </button>
                        ) : undefined
                      }
                    >
                      <input
                        name={`email-${index}`}
                        type="email"
                        required
                        maxLength={200}
                        inputMode="email"
                        autoComplete={index === 0 ? "email" : `section-diver${index} email`}
                        value={member.email}
                        onChange={(event) => updateMember(index, { email: event.target.value })}
                        onBlur={() => {
                          setBlurred((current) => ({ ...current, [index]: true }));
                          const settled = member.email.trim();
                          if (index === 0 && settled) onLeadEmailSettled?.(settled);
                        }}
                        className={controlClass}
                      />
                    </Field>
                  ) : null}
                  {index > 0 ? (
                    <LeadEmailChoice
                      checked={usesLeadEmail(index)}
                      onChange={(checked) => {
                        setLeadEmailChoice((current) => ({ ...current, [index]: checked }));
                        if (checked) updateMember(index, { email: "" });
                      }}
                    />
                  ) : null}
                  {index === 0 && leadPhone ? (
                    <Field
                      label={t("party.phoneLabel")}
                      hint={t("party.phoneHint")}
                      // The consent's words show once the field holds a
                      // number, the moment they start to apply (visual review
                      // 2026-10-24, B22). They are always in the server HTML and
                      // hidden by CSS while the box is empty, so a form posted
                      // before hydration, or autofilled without an event, still
                      // carried them (H-20260724-channel-sends-booking-waiver).
                      description={<SmsConsentNote t={t} />}
                      className={`text-base ${SMS_CONSENT_ONCE_FILLED}`}
                      error={fieldErrors?.phone}
                    >
                      <input
                        name="phone"
                        type="tel"
                        maxLength={30}
                        autoComplete="tel"
                        inputMode="tel"
                        placeholder=" "
                        value={phone}
                        onChange={(event) => setPhone(event.target.value)}
                        className={controlClass}
                      />
                    </Field>
                  ) : null}
                  {/* The boxes close the diver's block, together: "Under 18" stood
                      between Joining as and Email, a 44px row with the grid's
                      16px either side, so it read as a gap in the person's
                      details rather than a question about them. Stacked
                      without a gap, each row's own 44px is the rhythm. */}
                  {leadOnly ? null : (
                    <UnderEighteenChoice index={index} junior={junior} type={types[index]} />
                  )}
                </FieldGrid>
              </div>
            </fieldset>
          </div>
        );
      })}
    </>
  );
}

/** "Use the main contact's email" (task 21), under the email it stands in for. */
function LeadEmailChoice({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const t = useTranslations();
  return (
    <ChoiceRow
      type="checkbox"
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
      className="text-sm text-muted"
    >
      {t("party.useMainContactEmail")}
    </ChoiceRow>
  );
}

/**
 * **The parent's "Under 18"** (H-20261013-under-18-on-party, 2026-10-13). The form asks nobody a date
 * of birth, so without this a parent who booked a twelve-year-old watched her
 * sign her release alone. Stamped on the seat (`minor-N`); the waiver then asks
 * a parent or guardian to co-sign. Controlled so a refused submit keeps the
 * tick, and never remembered with the diver: a child grows up, and the next
 * booking asks again.
 *
 * The last box of each diver's block, drawn as a bordered box at the inputs'
 * width and type size (Aaron, 2026-10-22): as a bare checkbox row between the
 * fields it read as a gap in the form rather than a question in it.
 */
function UnderEighteenChoice({
  index,
  junior,
  type = "diver",
}: {
  index: number;
  junior?: JuniorFacts;
  type?: ParticipantType;
}) {
  const t = useTranslations();
  const [checked, setChecked] = useState(false);
  const [age, setAge] = useState("");
  return (
    <>
      <ChoicePill
        type="checkbox"
        size="field"
        name={`minor-${index}`}
        checked={checked}
        onChange={(event) => setChecked(event.target.checked)}
      >
        {t("party.under18")}
        {checked ? (
          <span className="block text-sm font-normal text-muted">{t("party.under18Hint")}</span>
        ) : null}
      </ChoicePill>
      {checked && junior ? (
        <JuniorAge index={index} junior={junior} type={type} age={age} onAgeChange={setAge} />
      ) : null}
    </>
  );
}

/**
 * **The child's age, and the junior rule for it** (issue #4897). A whole number,
 * optional, never a birth date. The line under it states the limits as the Open
 * Water course page words them; it informs and never stops a booking, and an
 * age under the agency's minimum says the shop will be in touch.
 */
function JuniorAge({
  index,
  junior,
  type,
  age,
  onAgeChange,
}: {
  index: number;
  junior: JuniorFacts;
  type: ParticipantType;
  age: string;
  onAgeChange: (age: string) => void;
}) {
  const t = useTranslations();
  const typed = /^\d{1,2}$/.test(age.trim()) ? Number(age.trim()) : null;
  const found =
    typed === null ? null : juniorRuleForAge(typed, junior.deepestSiteMeters, junior.depthUnit);
  // Depth and supervision are a diver's rules; a snorkeler or rider is only told
  // the minimum age, which the shop follows up on whatever the seat.
  const rule = found && (type === "diver" || found.kind === "below_minimum") ? found : null;
  const depth =
    rule?.kind === "junior"
      ? t(rule.unit === "feet" ? "course.depthUnits.feet" : "course.depthUnits.meters", {
          value: rule.limit,
        })
      : "";
  return (
    <>
      <Field label={t("party.ageLabel")} hint={t("common.optional")} className="text-base">
        <input
          name={`age-${index}`}
          inputMode="numeric"
          autoComplete="off"
          maxLength={2}
          value={age}
          onChange={(event) => onAgeChange(event.target.value)}
          className={controlClass}
        />
      </Field>
      {rule ? (
        <div aria-live="polite" className="space-y-2 text-sm text-muted">
          <p>
            {rule.kind === "below_minimum"
              ? t("party.juniorBelowMinimum", { age: JUNIOR_MINIMUM_AGE })
              : t(
                  rule.supervision === "professional_or_parent"
                    ? "party.juniorUnderTwelve"
                    : "party.juniorTwelveToFourteen",
                  { age: typed ?? 0, depth },
                )}
          </p>
          {rule.kind === "junior" && rule.deeperSites ? (
            <p>{t("party.juniorDeeperSites")}</p>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
