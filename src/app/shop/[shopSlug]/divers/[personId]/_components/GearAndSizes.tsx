import Link from "next/link";
import type { ReactNode } from "react";
import { AssistFillButton } from "@/components/assists/AssistFillButton";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { controlClass, Field, FieldActions, FieldGrid } from "@/components/ui/form";
import { InsetGroup } from "@/components/ui/ledger";
import type { CounterRentalTicket } from "@/features/gear/gear-counter-rentals";
import { rentableItemLabel, rentalFitLineText, rentalItemLabel } from "@/i18n/rental-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { suitChoiceLabel } from "@/i18n/suit-choice-labels";
import {
  defaultSuitChoice,
  offeredRentableItems,
  offeredSuitChoices,
  SUIT_KINDS,
} from "@/lib/gear/rentals";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { rentalFitLine } from "@/lib/trips/dive-prep";
import { readGearNoteAction } from "../card-assist-actions";
import { saveProfileAction, setNeedsStaffFitAction } from "../fit-actions";
import { DiverFileGroupDisclosure } from "./DiverFileGroupDisclosure";
import { DiverFormStatus, type DiverNotice } from "./NoticeBanner";
import { RentalFitFields, type RentalFitSize, type RentalFitSuit } from "./RentalFitFields";
import type { DiverProfile } from "./shared";

/**
 * **Gear and sizes — two facts and a way to change them** (ADR
 * 20260827-people-not-lists, decision 1: "Gear & sizes (edit in place)").
 *
 * The section this replaces was a heading, a caption, a nine-control form
 * always open, and a second bordered card beneath it for the hands-on-fitting
 * flag — four boxes for a fact that reads in one line. What a staffer opening
 * a record wants to know is what this diver rents and what sizes to pull; the
 * form is what they want *sometimes*, so it is behind the one disclosure and
 * the two rows lead.
 *
 * Nothing about the rules moved. Recording a first fit is data entry, open to
 * whoever took the call; rewriting one already on file is the gated override
 * (H-20260724-initial-gear-policy-sizing, `canPersonOverrideGearRequest`). Raising the can't-fill flag stays
 * open to every staff member — the captain who finds the empty rack is exactly
 * who needs it — and clearing it stays the judgement call.
 */

/** One label/value row of the group. The settings grammar, which is the file's. */
function FactRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 px-5 py-4 sm:flex-row sm:items-baseline sm:gap-6 sm:px-6">
      <span className="shrink-0 text-sm text-muted sm:w-40">{label}</span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  );
}

function RentalNoteFact({
  profile,
  flagged,
  t,
}: {
  profile: DiverProfile["rentalFit"];
  flagged: boolean;
  t: StaffTranslator;
}) {
  return profile?.note?.trim() &&
    (!flagged || profile.note.trim() !== profile.needsStaffFitNote?.trim()) ? (
    <FactRow label={t("divers.file.rentalNotes")}>{profile.note}</FactRow>
  ) : null;
}

const FIT_SUMMARY_CLASS =
  "w-fit min-w-11 cursor-pointer list-none [&::-webkit-details-marker]:hidden";

/** The door is a status, not a packing list; the facts are inside. */
function gearDoorSummary(t: StaffTranslator, state: string, statusText: string) {
  if (state === "rents") return t("divers.file.rentalFitOnFile");
  return state === "not_recorded" ? t("divers.file.noneOnFile") : statusText;
}

export function GearAndSizes({
  diver,
  shopSlug,
  personId,
  rentalItems,
  canOverride,
  locale,
  t,
  status,
  counterRentals = [],
  rentGearHref,
  canAssist = false,
}: {
  diver: DiverProfile;
  shopSlug: string;
  personId: string;
  rentalItems: string[];
  /** Instructor/divemaster/manager may rewrite the diver's stated fit (H-20260724-initial-gear-policy-sizing). */
  canOverride: boolean;
  locale: string;
  t: StaffTranslator;
  /** This group's own outcome, beside the form that earned it. */
  status?: DiverNotice;
  /** Units this person has from the counter now, one entry per ticket. */
  counterRentals?: CounterRentalTicket[];
  /** The rent-out form for this person, when the shop has a fleet to lend. */
  rentGearHref?: string;
  /** Claude can read the diver's gear note into the size boxes (`gear-text`). */
  canAssist?: boolean;
}) {
  const profile = diver.rentalFit;
  const mayEdit = canOverride || !profile;
  const offered = offeredRentableItems(rentalItems);
  const offers = new Set(offered.map((item) => item.kind));
  // The same catalog the size list below is built from: the summary at the top
  // of this group must not read a piece the shop dropped as one to hand over
  // while the form under it offers no size for it (issue #1804).
  const line = rentalFitLine(profile ?? null, rentalItems);
  const statusText =
    line.state === "needs_staff_fit"
      ? t("shared.rentalFit.needsStaffFit")
      : rentalFitLineText(t, locale, line);
  const list = cachedListFormat(locale, { style: "long", type: "unit" });
  // Only sizes the shop can actually hand over. `requires` is the second half
  // of that question — which ticks make this size worth asking for — and it is
  // the client component's to answer, since it changes as the staffer types.
  const sizes: RentalFitSize[] = [
    offers.has("bcd") && {
      name: "bcdSize",
      label: t("divers.rentalFit.bcdSizeLabel"),
      placeholder: t("divers.rentalFit.bcdSizePlaceholder"),
      defaultValue: profile?.bcdSize ?? "",
      requires: ["bcd"],
    },
    offers.has("wetsuit") && {
      name: "wetsuitSize",
      label: t("divers.rentalFit.wetsuitSizeLabel"),
      placeholder: t("divers.rentalFit.wetsuitSizePlaceholder"),
      defaultValue: profile?.wetsuitSize ?? "",
      requires: ["wetsuit"],
    },
    // Free text, not the diver form's select: staff-side is where a size off
    // the proposed drysuit grid gets recorded (issue 1414). The hint is the
    // other half of that freedom. A drysuit renter gets no boots line at all,
    // because a rental drysuit usually has its boots vulcanised on
    // (`src/lib/trips/dive-prep.ts`); a fleet whose suits take separate rock boots
    // has no column, no tick and no piece to say so with, and a missing line
    // on a packing list is invisible until the dock. This box is the one field
    // that reaches the line verbatim, so it is where the rock-boot size goes,
    // and nothing but this hint tells the staffer that.
    offers.has("drysuit") && {
      name: "drysuitSize",
      label: t("divers.rentalFit.drysuitSizeLabel"),
      placeholder: t("divers.rentalFit.drysuitSizePlaceholder"),
      defaultValue: profile?.drysuitSize ?? "",
      requires: ["drysuit"],
      info: {
        label: t("divers.rentalFit.drysuitSizeHintLabel"),
        detail: t("divers.rentalFit.drysuitSizeHint"),
      },
    },
    // Free text too, and for a narrower reason than the drysuit's: a hood and
    // gloves both rack by size and thickness ("M, 5 mm", "L, 3 mm"), and no
    // closed grid has an owner yet (H-20261007-hood-glove-sizes, issue #1816).
    offers.has("hood") && {
      name: "hoodSize",
      label: t("divers.rentalFit.hoodSizeLabel"),
      placeholder: t("divers.rentalFit.hoodSizePlaceholder"),
      defaultValue: profile?.hoodSize ?? "",
      requires: ["hood"],
    },
    offers.has("gloves") && {
      name: "gloveSize",
      label: t("divers.rentalFit.gloveSizeLabel"),
      placeholder: t("divers.rentalFit.gloveSizePlaceholder"),
      defaultValue: profile?.gloveSize ?? "",
      requires: ["gloves"],
    },
    offers.has("fins") && {
      name: "finSize",
      label: t("divers.rentalFit.finSizeLabel"),
      placeholder: t("divers.rentalFit.finSizePlaceholder"),
      defaultValue: profile?.finSize ?? profile?.bootSize ?? "",
      requires: ["fins"],
    },
    offers.has("wetsuit") && {
      name: "bootSize",
      label: t("divers.rentalFit.bootSizeLabel"),
      placeholder: t("divers.rentalFit.finSizePlaceholder"),
      defaultValue: profile?.bootSize ?? profile?.finSize ?? "",
      requires: ["wetsuit"],
    },
    offers.has("weights") && {
      name: "weightPreference",
      label: t("divers.rentalFit.weightPreferenceLabel"),
      placeholder: t("divers.rentalFit.weightPreferencePlaceholder"),
      drysuitPlaceholder: t("divers.rentalFit.weightPreferencePlaceholderDry"),
      defaultValue: profile?.weightPreference ?? "",
      requires: ["weights"],
    },
  ].filter((size) => size !== false);

  // The suit is its own question, one choice of four (H-20260916-rental-fit-describe-shop), so the wetsuit
  // and drysuit leave the ticks. The diver's stored choice stays on offer even
  // after the shop drops that suit, so a save does not rewrite it (issue #1755).
  // A diver with no fit on file starts where the ticks always started them:
  // on the shop's wetsuit when it rents one.
  const storedSuit = defaultSuitChoice(profile, rentalItems);
  const suit: RentalFitSuit = {
    legend: t("divers.rentalFit.suitLegend"),
    defaultValue: storedSuit,
    options: offeredSuitChoices(rentalItems, storedSuit).map((value) => ({
      value,
      label: suitChoiceLabel(t, value),
    })),
  };

  const sized = line.state === "rents" ? line.items.filter((item) => item.size) : [];
  const gearSummary = gearDoorSummary(t, line.state, statusText);
  const flagged = Boolean(profile?.needsStaffFitAt);
  // **Only an outcome this form produced.** All four fit notices carry
  // `form: "fit"` — the two flag controls below the disclosure share it with
  // the size editor inside it — so `Boolean(status)` popped the editor open
  // when a staffer merely cleared a flag, and the "Edit" control they then
  // reached for *closed* it. Saving a fit and being refused one are the two
  // that belong to the box.
  const editorOutcome = status?.code === "profile-saved" || status?.code === "not-authorized-fit";
  // The other two, which belong to the flag form below rather than to the
  // editor — one `form: "fit"` covers all four, so the split is by code.
  const flagOutcome = status?.code === "fit-flagged" || status?.code === "fit-cleared";

  return (
    <DiverFileGroupDisclosure
      id="gear"
      label={t("divers.file.gearHeading")}
      summary={gearSummary}
      // A standing can't-fill flag is open work — the crew has to fit this
      // diver by hand — so the group that carries it opens with the record.
      open={Boolean(status) || flagged || counterRentals.length > 0}
    >
      <InsetGroup>
        {/* What this person has from the counter right now (ADR
            20260815-minimal-gear-register, amended 2026-10-08): units that
            leave the building are the first thing a record should say. */}
        {counterRentals.length > 0 ? (
          <FactRow label={t("counterRentals.diver.rented")}>
            <ul className="flex flex-col gap-1">
              {counterRentals.map((rental) => (
                <li key={rental.ticketId}>
                  <Link
                    href={shopPath(shopSlug, "gear", "rentals", rental.ticketId)}
                    className="font-medium text-primary hover:underline"
                  >
                    {t("counterRentals.diver.rentalLine", {
                      units: list.format(rental.units.map((unit) => unit.label)),
                      date: formatCalendarDate(rental.reservedUntil, locale),
                    })}
                  </Link>
                </li>
              ))}
            </ul>
          </FactRow>
        ) : null}
        {line.state === "needs_staff_fit" ? null : (
          <FactRow label={t("divers.file.rentsFromUs")}>
            {line.state === "rents"
              ? list.format(line.items.map((item) => rentalItemLabel(t, item.kind)))
              : statusText}
          </FactRow>
        )}
        {line.state === "rents" ? (
          <FactRow label={t("divers.file.sizes")}>
            {sized.length > 0
              ? sized.map((item) => `${rentalItemLabel(t, item.kind)} ${item.size}`).join(" · ")
              : t("divers.file.noSizes")}
          </FactRow>
        ) : null}
        <RentalNoteFact profile={profile} flagged={flagged} t={t} />
        {mayEdit ? (
          <details
            className="group px-5 py-3 sm:px-6"
            // Open when *this form* has an outcome to show. The save redirects
            // and the record re-renders with its disclosures shut, so the
            // "Saved." this form is about would otherwise sit inside a closed
            // box and the staffer be told nothing at all. `undefined` rather
            // than `false` for every other render: a `<details>` React drives
            // to `open={false}` cannot be opened by the reader's own tap.
            open={editorOutcome || undefined}
          >
            {/* Link weight, like the can't-fill door below it: both are forms
                this group opens on request, and a filled button beside a link
                would say one of them is the group's action when neither is. */}
            <summary
              className={buttonClass({
                variant: "link",
                size: "sm",
                flush: true,
                className: FIT_SUMMARY_CLASS,
              })}
            >
              {t("divers.file.editSizes")}
              <DisclosureCaret direction="down" className="group-open:rotate-180" />
            </summary>
            <FieldGrid
              as="form"
              action={saveProfileAction.bind(null, shopSlug, personId)}
              columns={2}
              className="mt-4 gap-y-3"
            >
              <RentalFitFields
                legend={t("divers.rentalFit.rentsFromShop")}
                suit={suit}
                toggles={offered
                  .filter(({ kind }) => !SUIT_KINDS.has(kind))
                  .map(({ kind, name, field, defaultRented }) => ({
                    name,
                    label: rentableItemLabel(t, kind),
                    defaultChecked: profile?.[field] ?? defaultRented,
                  }))}
                /* The shop's catalog decides which sizes exist at all; the
                   ticks above decide which of them are asked for. */
                sizes={sizes}
                optional={t("divers.rentalFit.optionalHint")}
              />
              <FieldActions>
                {canAssist && profile?.note?.trim() ? (
                  <AssistFillButton
                    draft={readGearNoteAction.bind(null, shopSlug, personId)}
                    label={t("deskAssists.gearNote")}
                    pendingLabel={t("deskAssists.gearNotePending")}
                    emptyLabel={t("deskAssists.nothing")}
                  />
                ) : null}
                <SubmitButton
                  pendingLabel={t("words.busy.saving")}
                  className={buttonClass({ variant: "secondary" })}
                >
                  {t("divers.rentalFit.recordRentalFit")}
                </SubmitButton>
                <DiverFormStatus status={editorOutcome ? status : undefined} />
              </FieldActions>
            </FieldGrid>
          </details>
        ) : (
          <div className="px-5 py-4 sm:px-6">
            <p className="text-sm text-muted">{t("divers.rentalFit.changeRestricted")}</p>
            {/* No editable form to hang it on, and a refusal aimed at this
                group still belongs in it. */}
            <DiverFormStatus status={status} className="mt-3" />
          </div>
        )}
        {/* The H-20260724-initial-gear-policy-sizing safe fallback: when the shop can't fill a requested size,
            flag the diver for hands-on fitting instead of packing a size they
            never chose. Only ever offered once a fit exists — there is nothing
            to fall back *from* otherwise.

            **Raised on request, answered in the open.** Asking for a hands-on
            fit is a thing that happens to a minority of divers on the morning
            the rack is empty, so at rest it is one link-weight control and
            nothing else; the caption that explained what the flag does to the
            packing list went with the standing form, because a staffer who has
            not raised it does not need the mechanism. A flag that *is* up is
            the opposite — open work the crew has to act on — so it states
            itself, its note and its one way out. */}
        {profile ? (
          flagged ? (
            <form
              action={setNeedsStaffFitAction.bind(null, shopSlug, personId)}
              className="px-5 py-4 sm:px-6"
            >
              <p className="font-medium text-warning-strong">
                {t("divers.rentalFit.flaggedHeading")}
              </p>
              <p className="mt-1 text-sm text-muted">{t("divers.rentalFit.flaggedBody")}</p>
              {profile.needsStaffFitNote ? (
                <p className="mt-2 text-sm font-medium">{profile.needsStaffFitNote}</p>
              ) : null}
              {canOverride ? (
                <SubmitButton
                  pendingLabel={t("divers.rentalFit.clearing")}
                  className={buttonClass({ variant: "secondary", size: "sm", className: "mt-3" })}
                >
                  {t("divers.rentalFit.fitResolved")}
                </SubmitButton>
              ) : (
                <p className="mt-3 text-sm text-muted">
                  {t("divers.rentalFit.clearingRestricted")}
                </p>
              )}
              {/* Beside the control that produced it. Flagging and resolving both
                  answer here rather than inside the size editor's disclosure,
                  which is a different form and had nothing to do with the tap. */}
              <DiverFormStatus status={flagOutcome ? status : undefined} className="mt-3" />
            </form>
          ) : (
            <details className="group px-5 py-3 sm:px-6" open={flagOutcome || undefined}>
              <summary
                className={buttonClass({
                  variant: "link",
                  size: "sm",
                  flush: true,
                  className: FIT_SUMMARY_CLASS,
                })}
              >
                {t("divers.rentalFit.cantFillHeading")}
                <DisclosureCaret direction="down" className="group-open:rotate-180" />
              </summary>
              <FieldGrid
                as="form"
                action={setNeedsStaffFitAction.bind(null, shopSlug, personId)}
                columns={1}
                className="mt-3"
              >
                <Field
                  label={t("divers.rentalFit.whatsShortLabel")}
                  hint={t("divers.rentalFit.optionalHint")}
                >
                  <input
                    name="needsStaffFitNote"
                    maxLength={200}
                    placeholder={t("divers.rentalFit.whatsShortPlaceholder")}
                    className={controlClass}
                  />
                </Field>
                <FieldActions>
                  {/* The checkbox the action reads; this form only sets the flag. */}
                  <input type="hidden" name="needed" value="on" />
                  <SubmitButton
                    pendingLabel={t("divers.rentalFit.flagging")}
                    className={buttonClass({ variant: "secondary", size: "sm" })}
                  >
                    {t("divers.rentalFit.flagForStaffFit")}
                  </SubmitButton>
                  <DiverFormStatus status={flagOutcome ? status : undefined} />
                </FieldActions>
              </FieldGrid>
            </details>
          )
        ) : null}
        {rentGearHref ? (
          <div className="px-5 py-3 sm:px-6">
            <Link
              href={rentGearHref}
              className={buttonClass({ variant: "link", size: "sm", flush: true })}
            >
              {t("counterRentals.diver.rentGear")}
            </Link>
          </div>
        ) : null}
      </InsetGroup>
    </DiverFileGroupDisclosure>
  );
}
