import type { ComponentProps } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { EmptyState } from "@/components/EmptyState";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { sectionCardClass } from "@/components/ui/card";
import { SummaryCaret } from "@/components/ui/disclosure";
import { ChoiceRow, controlClass, Field, FormStatus } from "@/components/ui/form";
import { groupLabelClass } from "@/components/ui/group-label";
import { Select } from "@/components/ui/Select";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { TripBuddyTeam } from "@/db/boarding/buddy-team-reads";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { scopedId } from "@/lib/trips/element-id";
import { BuddyDragGroups } from "./BuddyDragGroups";

/**
 * **One box for every member chip** (pixel-craft class 12). A team of three's
 * chips carry a 44px remove target and a team of two's carry none, and the two
 * were drawn apart: 50px with the name 18px in against `px-3 py-1`, 34px with
 * it 14px in — Team 01 small and tight over a tall Team 02. Both now take the
 * removable chip's box: `min-h-12.5` is the target's 44px, 2px of air above and
 * below it and the 1px border, and the name starts `ps-4` in. The end differs
 * only by what stands there: `pe-4` after a name, `pe-1` after the target,
 * whose circle is its own padding.
 */
const MEMBER_CHIP_CLASS =
  "flex min-h-12.5 items-center gap-1 rounded-full border border-border bg-surface-sunken ps-4 font-semibold";

/** One person the builder can offer: the form's flat member token plus a name. */
export type BuddyMemberOption = { token: string; label: string };

type PartyLines = {
  together: string;
  alone: string | null;
  /** One line per party the tap leaves for the divemaster, with why. */
  left: string[];
  teamable: number;
  /**
   * One tick box per party the tap teams only once a staffer confirms
   * everyone in it is 18 or over: its seats' key and its words.
   */
  confirmAdults: { key: string; label: string }[];
};

type CopyFor = Pick<ComponentProps<typeof StaffIntlProvider>, "locale" | "timeZone">;

type FormAction = (formData: FormData) => Promise<void>;

type BuddyMember = TripBuddyTeam["members"][number];

const memberToken = (member: BuddyMember) =>
  member.kind === "diver" ? `diver:${member.bookingId}` : `crew:${member.personId}`;

function memberName(member: BuddyMember, t: StaffTranslator) {
  if (member.kind === "crew") return t("manifest.buddyCrewName", { name: member.fullName });
  return member.cancelled
    ? t("manifest.buddyCancelledName", { name: member.fullName })
    : member.fullName;
}

/**
 * Buddy teams (ADR 20260804-buddy-teams). Management controls only, so the panel is never on the
 * Boat tab's sheet; the team itself prints on each member's row.
 */
export function BuddyTeamsPanel({
  idPrefix,
  defaultOpen,
  intentLine,
  buddyTeamsList,
  diverOptions,
  crewOptions,
  unteamedDivers,
  buddyErrorText,
  buddyErrorForm,
  partyLines = null,
  teamWarnings = {},
  teamUpPartiesAction,
  formBuddyTeamAction,
  addBuddyTeamMemberAction,
  removeBuddyTeamMemberAction,
  dissolveBuddyTeamAction,
  headingClass = SECTION_TITLE_CLASS,
  copyFor,
  t,
}: {
  copyFor: CopyFor;
  /** The heading's size: the Trip page sets it at its own section heads' size. */
  headingClass?: string;
  /** Scopes this section's element ids to one departure — see `scopedId`. */
  idPrefix?: string;
  /**
   * Arrive with the panel open — set by the `?buddies=open` the buddy actions redirect back with,
   * so the panel does not fold shut between the steps of one team-building session.
   */
  defaultOpen: boolean;
  /**
   * **What the divers aboard came for, as one sentence of counts** (delight
   * report D23/#1183, folded into D12's count by ADR
   * 20260904-reef-all-the-way-down).
   *
   * The team builder is the surface D23 names, and this is the whole of what it
   * gets: an aggregate, no names, no suggested pairing. `null` whenever nobody
   * on this departure answered, which is most of them — the caller renders
   * nothing rather than a line saying nothing.
   */
  intentLine: string | null;
  buddyTeamsList: TripBuddyTeam[];
  diverOptions: BuddyMemberOption[];
  crewOptions: BuddyMemberOption[];
  unteamedDivers: ReadonlyArray<{ fullName: string }>;
  buddyErrorText: string | null;
  /**
   * Which form the refusal answers, so it renders beside that form rather
   * than floating above the whole panel (docs/design/forms-and-controls.md).
   * The page resolves it from `?buddyError=`; "builder" is the one refusal a
   * staffer earns from the new-team fieldset ("a buddy team needs at least
   * two people"), every other code answers one of the per-team forms and has
   * no single home, so it stays at the top of the panel's forms.
   */
  buddyErrorForm: "builder" | "panel" | null;
  /**
   * "Came together: … / Came alone: …" over the divers still to team, and how many parties one tap
   * would team.
   */
  partyLines?: PartyLines | null;
  /** Informational course, age and readiness cautions, already localized. */
  teamWarnings?: Readonly<Record<string, readonly string[]>>;
  teamUpPartiesAction?: FormAction;
  formBuddyTeamAction: FormAction;
  addBuddyTeamMemberAction: FormAction;
  removeBuddyTeamMemberAction: FormAction;
  dissolveBuddyTeamAction: FormAction;
  t: StaffTranslator;
}) {
  // The builder only renders when there are two people left to tick. A
  // "too few" refusal with no builder on screen has nowhere to sit, so it
  // falls back to the panel-level status rather than disappearing.
  const showBuilder = diverOptions.length + crewOptions.length >= 2;
  const builderError = buddyErrorForm === "builder" && showBuilder ? buddyErrorText : null;
  const panelError = builderError ? null : buddyErrorText;
  return (
    <section aria-labelledby={scopedId(idPrefix, "buddy-teams-heading")}>
      {/* The heading leads, then the teams that carry a caution and the one
          warning line, then the disclosure with the counts. Specific safety
          cautions stay visible beside their team without opening the editor. */}
      <h2 id={scopedId(idPrefix, "buddy-teams-heading")} className={`${headingClass} mb-2`}>
        {t("manifest.buddyHeading")}
      </h2>
      <BuddyWarnings
        teams={buddyTeamsList.map((team, index) => ({
          ...{ id: team.teamId, label: t("manifest.buddyTeamLabel", { number: index + 1 }) },
          ...{
            names: team.members.map((member) => memberName(member, t)).join(", "),
            warnings: teamWarnings[team.teamId] ?? [],
          },
        }))}
        label={t("manifest.buddyHeading")}
      />
      {/* The editor sits behind one disclosure line: grouping people is
          dock/desk prep, done once per departure, and the teams already ride on
          each member's row where roll call reads them. It arrives open when a
          refusal needs reading, so a submit's answer never hides behind the
          fold it came from. */}
      <details className="group/buddypanel" open={buddyErrorText || defaultOpen ? true : undefined}>
        <summary className="-m-2 flex min-h-11 w-fit cursor-pointer list-none items-center gap-2 rounded-lg p-2 text-sm text-muted select-none [&::-webkit-details-marker]:hidden">
          <SummaryCaret line="h-lh" className="group-open/buddypanel:rotate-90" />
          <span>
            {t("manifest.buddySummaryTeams", { count: buddyTeamsList.length })}
            {unteamedDivers.length > 0
              ? t("manifest.buddySummaryUnteamed", { count: unteamedDivers.length })
              : ""}
          </span>
        </summary>
        {/* A sentence on a safety surface: no drawing, no coral, no tone (the
            budget's rule 8). It informs a conversation and decides nothing —
            a team that ignores it still forms. */}
        {intentLine ? <p className="mt-2 text-sm text-muted">{intentLine}</p> : null}
        {partyLines ? (
          <PartySummary partyLines={partyLines} teamUpPartiesAction={teamUpPartiesAction} t={t} />
        ) : null}
        <FormStatus className="mt-2">{panelError}</FormStatus>
        {buddyTeamsList.length > 0 ? (
          <ul className="mt-3 divide-y divide-border border-y border-border">
            {buddyTeamsList.map((team, index) => (
              <BuddyTeamRow
                key={team.teamId}
                team={team}
                number={index + 1}
                diverOptions={diverOptions}
                crewOptions={crewOptions}
                addBuddyTeamMemberAction={addBuddyTeamMemberAction}
                removeBuddyTeamMemberAction={removeBuddyTeamMemberAction}
                dissolveBuddyTeamAction={dissolveBuddyTeamAction}
                t={t}
              />
            ))}
          </ul>
        ) : null}
        {showBuilder ? (
          <NewTeamBuilder
            // Its own refusal, or an empty panel above it, leaves nothing for the fold to hide.
            open={Boolean(builderError) || buddyTeamsList.length === 0}
            error={builderError}
            diverOptions={diverOptions}
            crewOptions={crewOptions}
            formBuddyTeamAction={formBuddyTeamAction}
            copyFor={copyFor}
            t={t}
          />
        ) : unteamedDivers.length === 1 && unteamedDivers[0] ? (
          // An odd roster is normal, never an error — say so instead of rendering a builder that
          // can only fail.
          <p className="mt-3 text-sm text-muted">
            {t("manifest.buddyUnteamedOne", { name: unteamedDivers[0].fullName })}
          </p>
        ) : unteamedDivers.length === 0 && buddyTeamsList.length > 0 ? (
          // The shared empty-section grammar rather than a bare `<p>` (design/principles.md, "Empty
          // states follow one rule"): nobody is left to team up, so the builder's slot has nothing
          // in it.
          <EmptyState title={t("manifest.buddyEveryoneTeamed")} icon={false} className="mt-3" />
        ) : null}
      </details>
    </section>
  );
}

/**
 * Who booked together, from the party on each seat: what the divemaster pairs from. One tap teams
 * each party of two or three; a bigger party, and everyone who came alone, stays theirs to pair.
 */
function PartySummary({
  partyLines,
  teamUpPartiesAction,
  t,
}: {
  partyLines: PartyLines;
  teamUpPartiesAction?: FormAction;
  t: StaffTranslator;
}) {
  return (
    <div className="mt-2 text-sm text-muted">
      <p>{partyLines.together}</p>
      {partyLines.alone ? <p>{partyLines.alone}</p> : null}
      {partyLines.left.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {(partyLines.teamable > 0 || partyLines.confirmAdults.length > 0) && teamUpPartiesAction ? (
        <form action={teamUpPartiesAction} className="mt-2">
          {partyLines.confirmAdults.length > 0 ? (
            <fieldset className="mb-2">
              <legend className="text-sm text-muted">{t("manifest.buddyPartyConfirmHint")}</legend>
              {partyLines.confirmAdults.map((party) => (
                <ChoiceRow
                  key={party.key}
                  type="checkbox"
                  name="adultParty"
                  value={party.key}
                  className="text-sm text-foreground"
                >
                  {party.label}
                </ChoiceRow>
              ))}
            </fieldset>
          ) : null}
          <SubmitButton
            pendingLabel={t("manifest.buddyTeamUpParties")}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("manifest.buddyTeamUpParties")}
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}

function BuddyTeamRow({
  team,
  number,
  diverOptions,
  crewOptions,
  addBuddyTeamMemberAction,
  removeBuddyTeamMemberAction,
  dissolveBuddyTeamAction,
  t,
}: {
  team: TripBuddyTeam;
  number: number;
  diverOptions: BuddyMemberOption[];
  crewOptions: BuddyMemberOption[];
  addBuddyTeamMemberAction: FormAction;
  removeBuddyTeamMemberAction: FormAction;
  dissolveBuddyTeamAction: FormAction;
  t: StaffTranslator;
}) {
  const onThisTeam = new Set(team.members.map(memberToken));
  const free = (options: BuddyMemberOption[]) =>
    options.filter((option) => !onThisTeam.has(option.token));
  const addableDivers = free(diverOptions);
  const addableCrew = free(crewOptions);
  return (
    <li className="py-3">
      <p className={groupLabelClass()}>{t("manifest.buddyTeamLabel", { number })}</p>
      {/* **"Dissolve team" is the chip row's last item, at the
                      row's size** (pixel-craft class 1). Beside the whole
                      label-and-chips block, a 48px `md` button topped against
                      it set its words 15px off the chips' centre on a team of
                      two and 23px on a team of three. Here it takes the chips'
                      centre from the list's `items-center`, follows the last
                      name rather than the panel's right margin (a
                      `justify-between` once put it ~500px from the team it
                      dissolves), and wraps with the names on a phone. No
                      `data-buddy-member`: it is not a member.

                      Nothing in this panel is worked at the rail — grouping
                      people is desk/dock prep — so it is `sm`, a chip row's
                      size, rather than the roll-call buttons' `boat`.
                      Dissolving is destructive but never this section's main
                      action — and with two or three teams open, a red-boxed
                      `danger` button per row framed the panel's calm content
                      in warnings, so it is the quieter `danger-ghost`: the hue
                      stays, the box waits for hover. */}
      <ul className="mt-1.5 flex flex-wrap items-center gap-2">
        {team.members.map((member) => (
          <MemberChip
            key={memberToken(member)}
            member={member}
            teamId={team.teamId}
            // At two, losing a member is a dissolve, which has its own button.
            removable={team.members.length > 2}
            removeBuddyTeamMemberAction={removeBuddyTeamMemberAction}
            t={t}
          />
        ))}
        <li>
          <form action={dissolveBuddyTeamAction} className="flex">
            <input type="hidden" name="teamId" value={team.teamId} />
            <SubmitButton
              pendingLabel={t("manifest.buddyDissolve")}
              className={buttonClass({ variant: "danger-ghost", size: "sm" })}
            >
              {t("manifest.buddyDissolve")}
            </SubmitButton>
          </form>
        </li>
      </ul>
      <p className="mt-1 text-sm text-muted">
        {t("manifest.buddyRecordedBy", { name: team.recordedByName })}
      </p>
      {addableDivers.length + addableCrew.length > 0 ? (
        <AddMemberForm
          teamId={team.teamId}
          addableDivers={addableDivers}
          addableCrew={addableCrew}
          addBuddyTeamMemberAction={addBuddyTeamMemberAction}
          t={t}
        />
      ) : null}
    </li>
  );
}

function MemberChip({
  member,
  teamId,
  removable,
  removeBuddyTeamMemberAction,
  t,
}: {
  member: BuddyMember;
  teamId: string;
  removable: boolean;
  removeBuddyTeamMemberAction: FormAction;
  t: StaffTranslator;
}) {
  return (
    <li
      // A team row carries two lists of names — who is *on* the team, and who
      // its divers must dive with — so "the row with Omar in it" is not a
      // question the DOM can answer.
      data-buddy-member=""
      className={`${MEMBER_CHIP_CLASS} ${removable ? "pe-1" : "pe-4"}`}
    >
      <span className="min-w-0">{memberName(member, t)}</span>
      {removable ? (
        <form action={removeBuddyTeamMemberAction} className="flex">
          <input type="hidden" name="teamId" value={teamId} />
          <input type="hidden" name="member" value={memberToken(member)} />
          {/* A real target, not a bare "×" glyph: this
                                panel is worked on a moving deck, and the
                                chip shape is what makes the control read
                                as a control rather than a typo. `size-11`
                                is the dock test's floor (44px,
                                design/principles.md §2) — at `size-7` this
                                was a 28px hit area for wet fingers, and
                                the act behind it removes a person from a
                                buddy team. The chip's box is sized round
                                it (`MEMBER_CHIP_CLASS`).

                                `SubmitButton`, not a raw `<button>`: a wet
                                deck is where a tap that seems not to have
                                registered gets tapped again, and without
                                `useFormStatus` this posted twice — the same
                                double-submit every other destructive control
                                in the app is already guarded against. The
                                pending label is the glyph again rather than
                                a word, because the label lives inside a
                                44px circle that a word would burst; the
                                disabled + `aria-busy` state is what says
                                the tap landed. The glyph is the drawn
                                cross every remove control shares, at the
                                names' 16px, not a typed "×" at the font's
                                size (pixel-craft K-545).

                                Ringed inside its own circle
                                (`focus-ring-inset`): the global ring's
                                5px reach put its left arm on the last
                                letter of the name 4px before it. */}
          <SubmitButton
            pendingLabel={<DiveDayIcon name="close" className="size-4" />}
            ariaLabel={t("manifest.buddyRemoveMember", {
              name: member.fullName,
            })}
            className="flex size-11 cursor-pointer items-center justify-center rounded-full text-muted disabled:cursor-wait disabled:opacity-70 hover:bg-danger-tint hover:text-danger focus-visible:focus-ring-inset"
          >
            <DiveDayIcon name="close" className="size-4" />
          </SubmitButton>
        </form>
      ) : null}
    </li>
  );
}

function AddMemberForm({
  teamId,
  addableDivers,
  addableCrew,
  addBuddyTeamMemberAction,
  t,
}: {
  teamId: string;
  addableDivers: BuddyMemberOption[];
  addableCrew: BuddyMemberOption[];
  addBuddyTeamMemberAction: FormAction;
  t: StaffTranslator;
}) {
  return (
    <form action={addBuddyTeamMemberAction} className="mt-3 flex flex-wrap items-end gap-2">
      <input type="hidden" name="teamId" value={teamId} />
      {/* `markRequired={false}`: this is a one-field form
                          whose submit button is "Add", so the asterisk
                          distinguishes nothing — and two or three open teams
                          put two or three red marks into a panel whose only
                          meaningful warning colour is the dissolve control. The
                          `<Select>` keeps `required`; the server refusal it
                          pairs with is real. */}
      <Field label={t("manifest.buddyAddMemberLabel")} markRequired={false}>
        <Select name="member" required defaultValue="" className={controlClass}>
          <option value="" disabled>
            {t("manifest.buddySelectPlaceholder")}
          </option>
          <optgroup label={t("manifest.buddyDiverGroupLabel")}>
            {addableDivers.map((option) => (
              <option key={option.token} value={option.token}>
                {option.label}
              </option>
            ))}
          </optgroup>
          <optgroup label={t("manifest.buddyCrewGroupLabel")}>
            {addableCrew.map((option) => (
              <option key={option.token} value={option.token}>
                {option.label}
              </option>
            ))}
          </optgroup>
        </Select>
      </Field>
      <SubmitButton
        pendingLabel={t("manifest.buddyAddMemberSubmit")}
        className={buttonClass({ variant: "secondary" })}
      >
        {t("manifest.buddyAddMemberSubmit")}
      </SubmitButton>
    </form>
  );
}

function NewTeamBuilder({
  open,
  error,
  diverOptions,
  crewOptions,
  formBuddyTeamAction,
  copyFor,
  t,
}: {
  open: boolean;
  error: string | null;
  diverOptions: BuddyMemberOption[];
  crewOptions: BuddyMemberOption[];
  formBuddyTeamAction: FormAction;
  copyFor: CopyFor;
  t: StaffTranslator;
}) {
  return (
    <details className="group/buddies mt-4" open={open ? true : undefined}>
      <summary className="-mx-2 flex min-h-11 w-fit cursor-pointer list-none items-start gap-2 rounded-lg px-2 py-3 text-sm font-semibold select-none [&::-webkit-details-marker]:hidden">
        <SummaryCaret className="group-open/buddies:rotate-90" />
        {t("manifest.buddyNewTeamHeading")}
      </summary>
      <form action={formBuddyTeamAction} className="mt-2 max-w-4xl">
        <fieldset className={sectionCardClass()}>
          <p className="max-w-prose text-sm text-muted">{t("manifest.buddyNewTeamHint")}</p>
          <StaffIntlProvider
            {...copyFor}
            namespaces={[
              "manifest.buddyDragHint",
              "manifest.buddyDragHolding",
              "manifest.buddyDragOver",
            ]}
          >
            <BuddyDragGroups
              groups={[
                { heading: t("manifest.buddyDiverGroupLabel"), options: diverOptions },
                { heading: t("manifest.buddyCrewGroupLabel"), options: crewOptions },
              ].filter((group) => group.options.length > 0)}
            />
          </StaffIntlProvider>
          {/* The action row is where this form's own answer lands — a
                single tick is a worded refusal beside the button that earned
                it, not a floating line at the top of the panel. */}
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <SubmitButton pendingLabel={t("manifest.buddyFormSubmit")} className={buttonClass()}>
              {t("manifest.buddyFormSubmit")}
            </SubmitButton>
            <FormStatus>{error}</FormStatus>
          </div>
        </fieldset>
      </form>
    </details>
  );
}

/**
 * **One plain row per warned team, full width**: the team and its members, then only what is its
 * own; a caution every warned team shares is said once, under them.
 */
function BuddyWarnings({
  teams,
  label,
}: {
  teams: readonly { id: string; label: string; names: string; warnings: readonly string[] }[];
  label: string;
}) {
  const warnedTeams = teams.filter((team) => team.warnings.length > 0);
  if (warnedTeams.length === 0) return null;
  const shared =
    warnedTeams.length > 1
      ? (warnedTeams[0]?.warnings ?? []).filter((warning) =>
          warnedTeams.every((team) => team.warnings.includes(warning)),
        )
      : [];
  const caution = (warning: string) => (
    <p key={warning} className="text-sm text-warning-strong">
      {warning}
    </p>
  );
  return (
    <div className="mb-3 space-y-2">
      <ul className="divide-y divide-border border-y border-border" aria-label={label}>
        {warnedTeams.map((team) => (
          <li key={team.id} className="py-3">
            <p className="font-semibold [overflow-wrap:anywhere]">
              {team.label}
              <span className="font-normal text-muted"> · {team.names}</span>
            </p>
            {team.warnings.filter((warning) => !shared.includes(warning)).map(caution)}
          </li>
        ))}
      </ul>
      {shared.map(caution)}
    </div>
  );
}
