import { SubmitButton } from "@/components/SubmitButton";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { CompactDisclosureRow } from "@/components/ui/disclosure";
import { FormStatus } from "@/components/ui/form";
import type { StaffMember } from "@/features/accounts/staff-accounts";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { staffRoleLabelRecord } from "@/i18n/staff-role-labels";
import { type Role, STAFF_ROLES } from "@/lib/accounts/authz";
import { type FormNotice, noticeForForm } from "@/lib/platform/staff-notices";
import { cachedListFormat } from "@/lib/time/intl-cache";
import {
  deleteStaffCredentialAction,
  removeStaffAction,
  reviewStaffCredentialAction,
  saveStaffLanguagesAction,
  saveStaffRolesAction,
  setStaffStatusAction,
} from "../actions";
import type { CardCredential } from "../credential-rows";
import { TEAM_FORMS } from "../notices";
import { EmergencyContactForm } from "./EmergencyContactForm";
import { LanguageCheckboxes, StaffLanguagesValue } from "./LanguageCheckboxes";
import { PendingInviteActions } from "./PendingInviteActions";
import { StaffCardCredentialsWithActions as StaffCardCredentials } from "./StaffCardCredentialsWithActions";
import { StaffIdentity } from "./StaffIdentity";
import { StaffRolesDisclosure } from "./StaffRolesDisclosure";
import type { CrewYear } from "./StaffYear";

/**
 * **Only the exceptional state wears a badge.** Four rows each carrying a green
 * "Active" is the expected state formatted as information, which is principle
 * 9's whole subject — the roster's answer to "is this person on?" is that they
 * are on the roster. An account that is waiting on its invite or switched off
 * is the fact a reader came for, and `active` is deliberately absent from this
 * record so a future state has to decide rather than default into a pill.
 */
function statusBadge(
  t: StaffTranslator,
): Record<Exclude<StaffMember["accountStatus"], "active">, { label: string; tone: BadgeTone }> {
  return {
    invited: { label: t("settings.team.statusBadge.invited"), tone: "warning" },
    disabled: { label: t("settings.team.statusBadge.disabled"), tone: "neutral" },
  };
}

/** Display labels for every staff role, in the reader's language. */
const roleLabels = staffRoleLabelRecord;

const EMPTY_PRINT_ROW_CLASS = "mt-4";

export function StaffRow({
  member,
  credentials,
  notice,
  priorRoles,
  locale,
  timezone,
  t,
  year,
}: {
  member: StaffMember;
  /** This person's credentials on file: the card is their whole ledger (A09). */
  credentials: readonly CardCredential[];
  /** The page's one resolved notice, already told which form it belongs to. */
  notice: FormNotice | undefined;
  /** The roles this row held before the save it just made — its Undo, or nothing. */
  priorRoles: Role[];
  locale: string;
  /** The shop's own zone, so a consent stamp reads as the day the shop lived. */
  timezone: string;
  t: StaffTranslator;
  year?: CrewYear;
}) {
  const isDisabled = member.accountStatus === "disabled";
  const status = member.accountStatus === "active" ? null : statusBadge(t)[member.accountStatus];
  const labels = roleLabels(t);
  const held = STAFF_ROLES.filter((role) => member.roles.includes(role));
  const rolesNotice = noticeForForm(notice, TEAM_FORMS.roles(member.personId));
  const contactStatus = noticeForForm(notice, TEAM_FORMS.contact(member.personId));
  const languagesStatus = noticeForForm(notice, TEAM_FORMS.languages(member.personId));
  const hasContact = Boolean(member.emergencyContactName && member.emergencyContactPhone);
  return (
    <li id={`staff-${member.personId}`} className="min-w-0 scroll-mt-24 px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StaffIdentity member={member} year={year} t={t} locale={locale} timezone={timezone} />
        {status ? <Badge tone={status.tone}>{status.label}</Badge> : null}
      </div>

      {/* Roles read as words at rest and open in place to be edited; closing
          the row is the save (ADR 20260827-the-shops-shelves, slice 9h). */}
      <div className="mt-4">
        <StaffRolesDisclosure
          personId={member.personId}
          summary={
            held.length > 0
              ? cachedListFormat(locale).format(held.map((role) => labels[role]))
              : t("settings.team.rolesLegend")
          }
          legend={t("settings.team.rolesLegend")}
          editLabel={t("settings.team.roles.editAriaLabel", { name: member.fullName })}
          options={STAFF_ROLES.map((role) => ({
            value: role,
            label: labels[role],
            checked: member.roles.includes(role),
          }))}
          action={saveStaffRolesAction}
          refusal={rolesNotice?.tone === "danger" ? rolesNotice.text : undefined}
          // Composed here — it is an answer about the save that just landed,
          // not a control on the panel — but rendered *inside* the row, so
          // reaching for it never closes-and-saves the row on the way and
          // turns one Undo into two writes.
          footer={
            rolesNotice?.tone === "success" ? (
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <FormStatus tone="success">{rolesNotice.text}</FormStatus>
                {/* Undo is one re-save of exactly what this row held a moment
                    ago — `undo=1` so the answer to it offers no undo back, and
                    `baseline` so an Undo left on screen while somebody else
                    edited the same person refuses instead of reverting them. */}
                {priorRoles.length > 0 ? (
                  <form action={saveStaffRolesAction}>
                    <input type="hidden" name="personId" value={member.personId} />
                    <input type="hidden" name="undo" value="1" />
                    <input type="hidden" name="baseline" value={[...held].sort().join(",")} />
                    {priorRoles.map((role) => (
                      <input key={role} type="hidden" name={`role_${role}`} value="on" />
                    ))}
                    <SubmitButton
                      pendingLabel={t("words.busy.undoing")}
                      ariaLabel={t("settings.team.roles.undoAriaLabel", { name: member.fullName })}
                      className={buttonClass({ variant: "secondary", size: "sm" })}
                    >
                      {t("shared.undoToast.undo")}
                    </SubmitButton>
                  </form>
                ) : null}
              </div>
            ) : undefined
          }
        />
      </div>

      {/* What this person can say to a diver, shown to divers before they
          book (a shop's "we speak …" line and each trip's crew section) and
          nowhere gated — a shop that never fills this in loses nothing
          . Its own immediate form, like the emergency contact
          below. */}
      <div className={member.spokenLanguages.length ? "mt-4" : EMPTY_PRINT_ROW_CLASS}>
        <CompactDisclosureRow
          id={`languages-${member.personId}`}
          label={t("settings.team.languagesLabel")}
          value={<StaffLanguagesValue languages={member.spokenLanguages} locale={locale} t={t} />}
          open={Boolean(languagesStatus)}
        >
          <form action={saveStaffLanguagesAction} className="flex flex-col gap-3">
            <input type="hidden" name="personId" value={member.personId} />
            <LanguageCheckboxes defaultLanguages={member.spokenLanguages} locale={locale} t={t} />
            <div className="flex flex-wrap items-center gap-3">
              <SubmitButton
                pendingLabel={t("words.busy.saving")}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                {t("settings.team.languagesSave")}
              </SubmitButton>
              <FormStatus tone={languagesStatus?.tone}>{languagesStatus?.text}</FormStatus>
            </div>
          </form>
        </CompactDisclosureRow>
      </div>

      <StaffCardCredentials
        personId={member.personId}
        roles={member.roles}
        credentials={credentials}
        locale={locale}
        t={t}
        reviewAction={reviewStaffCredentialAction}
        deleteAction={deleteStaffCredentialAction}
        status={noticeForForm(notice, TEAM_FORMS.credential(member.personId))}
      />

      {/* Who to call for this person, and the one place a shop can say so.
          Behind a disclosure because it is the rare edit — a contact is typed
          once and then read off a printed manifest for years (principle 8) —
          and because a roster of eleven people with four open boxes each is a
          form, not a team page.

          It prints on the boat manifest, which is the whole reason it exists:
          the sheet a coastguard reads answered "who do we call?" for every
          paying diver and for neither of the two staff most reliably in the
          water. */}
      <div className={hasContact ? "mt-4" : EMPTY_PRINT_ROW_CLASS}>
        <CompactDisclosureRow
          id={`emergency-contact-${member.personId}`}
          label={t("settings.team.emergencyContact.label")}
          // The label names the fact, the value answers it — the row used to
          // say "Add an emergency contact" beside "Marisol Reyes (wife)".
          value={
            hasContact ? (
              member.emergencyContactName
            ) : (
              <span>{t("settings.team.emergencyContact.addValue")}</span>
            )
          }
          open={Boolean(contactStatus)}
        >
          <EmergencyContactForm member={member} status={contactStatus} t={t} />
        </CompactDisclosureRow>
      </div>

      {/* One of two things, never both: Resend at the start for somebody still
          invited, or the account's switches at the end for everybody else.
          The Resend slot used to be an empty `<div>` on every other card,
          which took this row's 8px gap and pushed the switches 8px down on a
          phone (the pixel probe, settings-team). `sm:ms-auto` holds the
          switches to the end without a placeholder holding the start. */}
      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        {member.accountStatus === "invited" ? <PendingInviteActions member={member} t={t} /> : null}
        {member.accountStatus !== "invited" ? (
          <div className="flex gap-2 sm:ms-auto">
            <form action={setStaffStatusAction}>
              <input type="hidden" name="personId" value={member.personId} />
              <input type="hidden" name="userAccountId" value={member.userAccountId} />
              <input type="hidden" name="status" value={isDisabled ? "active" : "disabled"} />
              <SubmitButton
                pendingLabel={
                  isDisabled
                    ? t("settings.team.staffRow.enabling")
                    : t("settings.team.staffRow.disabling")
                }
                ariaLabel={
                  isDisabled
                    ? t("settings.team.staffRow.enableAriaLabel", { name: member.fullName })
                    : t("settings.team.staffRow.disableAriaLabel", { name: member.fullName })
                }
                // Disable is demoted from a standing `secondary`: switching a
                // colleague off is rare and consequential, and a bordered
                // button on every one of four cards read as one of the row's
                // ordinary moves. Ghost weight in the danger hue is the pair
                // `button.ts` documents for a rare destructive act sitting
                // among quiet ones. Enable is the recovery from it and keeps
                // ordinary secondary weight.
                className={buttonClass({
                  variant: isDisabled ? "secondary" : "danger-ghost",
                  size: "sm",
                  // On `danger-ghost`, the word ends on the card's edge (the
                  // rows' values above end there), and the unseen half of its
                  // target sinks into the card's padding, so the card has as
                  // much room under "Disable" as over the name. A `secondary`
                  // box ignores both.
                  flush: true,
                  outdent: "block-end",
                  // The outdent leaves the box 4px above the row's rule, inside
                  // a list that clips: the outset ring would paint over the
                  // hairline, and lose its last pixel on the last card. The
                  // Enable box sits 16px clear and keeps the app's ring.
                  className: isDisabled ? undefined : "focus-visible:focus-ring-inset",
                })}
              >
                {isDisabled
                  ? t("settings.team.staffRow.enable")
                  : t("settings.team.staffRow.disable")}
              </SubmitButton>
            </form>
            {isDisabled ? (
              <form action={removeStaffAction}>
                <input type="hidden" name="personId" value={member.personId} />
                <input type="hidden" name="userAccountId" value={member.userAccountId} />
                <input type="hidden" name="fullName" value={member.fullName} />
                {/* Land-then-undo, not a blocking confirm: stripping roles and
                    disabling sign-in is a purely reversible edit (principle 7,
                    docs/design/principles.md) — the toast on the next render
                    carries what's needed to hand back to setStaffRoles.

                    The button says "Delete" and the deletion is soft, which is
                    the rule everywhere (ADR 20260820-every-delete-is-soft).
                    `removeStaffMember` strips staff roles, disables the login,
                    and revokes the person's push subscriptions — the `people`
                    row, and every booking, manifest and signature attached to
                    it, deliberately survives. The reader is never told that:
                    reversibility is a promise we keep, not a concept they hold,
                    and this page's one irreversible act is erasure, which says
                    so itself. */}
                <SubmitButton
                  pendingLabel={t("words.busy.deleting")}
                  ariaLabel={t("settings.team.staffRow.deleteAriaLabel", {
                    name: member.fullName,
                  })}
                  className={buttonClass({ variant: "danger", size: "sm" })}
                >
                  {t("settings.team.staffRow.delete")}
                </SubmitButton>
              </form>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}
