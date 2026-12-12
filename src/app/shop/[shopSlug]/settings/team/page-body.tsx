import { EmptyState } from "@/components/EmptyState";
import { FlashParams } from "@/components/FlashParams";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import { InsetGroup } from "@/components/ui/ledger";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { getTeamSettingsPage } from "@/features/crew-and-boats/team-settings-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { type FormNotice, noticeForForm, noticeFromParam } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { settingsPaneClass } from "../_components/settings-pane";
import { AddCredentialDisclosure } from "./_components/AddCredentialDisclosure";
import { InviteStaffDisclosure } from "./_components/InviteStaffDisclosure";
import { StaffRow } from "./_components/StaffRow";
import { readStaffYears } from "./_components/StaffYear";
import { restoreStaffAction } from "./actions";
import { credentialRowsFor } from "./credential-rows";
import { noticeMessages } from "./notice-messages";
import { parseRoles, TEAM_FORMS, teamNoticeForm, teamNoticeOnRoster } from "./notices";

export async function TeamSettingsPageBody({
  surface: { db, shop },
  searchParams: {
    notice,
    undoPersonId,
    undoUserAccountId,
    undoRoles,
    undoName,
    credentialFor,
    credentialChangeFor,
    contactFor,
    languagesFor,
    rolesFor,
    priorRoles,
  },
}: StaffPageBodyProps<
  { shopSlug: string },
  {
    notice?: string;
    undoPersonId?: string;
    undoUserAccountId?: string;
    undoRoles?: string;
    undoName?: string;
    credentialFor?: string;
    credentialChangeFor?: string;
    contactFor?: string;
    languagesFor?: string;
    rolesFor?: string;
    priorRoles?: string;
  }
>) {
  const [{ staff, credentials }, years] = await Promise.all([
    getTeamSettingsPage(db, shop.id),
    readStaffYears(db, shop, nowDate()),
  ]);
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  // One resolution, then `noticeForForm` hands each form its own: the invite
  // box, the invite form, and — per person — roles, languages, and the
  // emergency contact. What is left for the page banner is what is genuinely
  // about the page (`./notices.ts`).
  const resolved = noticeFromParam(notice, noticeMessages(t));
  // `teamNoticeOnRoster` is the second half, and it is not decoration: three of
  // these codes are emitted precisely *because* the person is no longer live
  // staff of this shop, which is the same condition `listShopStaff` filters on
  // — so the row the answer names is the one row that is not here to render it.
  // Without the demotion that refusal renders nowhere at all.
  const pageNotice: FormNotice | undefined =
    notice && resolved
      ? {
          form: teamNoticeOnRoster(
            teamNoticeForm(notice, { rolesFor, contactFor, languagesFor, credentialChangeFor }),
            staff.map((member) => member.personId),
          ),
          ...resolved,
        }
      : undefined;
  const inviteEmailError = noticeForForm(pageNotice, TEAM_FORMS.inviteEmail)?.text;
  const inviteStatus = noticeForForm(pageNotice, TEAM_FORMS.invite);
  const pageBanner = noticeForForm(pageNotice, TEAM_FORMS.page);
  const undoRolesFor = parseRoles(priorRoles);
  // Through the clock and the shop's zone: this decides which renewals read
  // as due soon or expired.
  const today = calendarDateInTimezone(nowDate(), shop.timezone);
  const credentialRows = credentialRowsFor(credentials, today, locale, t);
  const needReview = credentialRows.filter((row) => !row.reviewed).length;
  return (
    <main className={settingsPaneClass()}>
      <FlashParams
        params={[
          "notice",
          "undoPersonId",
          "undoUserAccountId",
          "undoRoles",
          "undoName",
          "credentialFor",
          "contactFor",
          "languagesFor",
          "rolesFor",
          "priorRoles",
        ]}
      />
      <ShopPageHeader
        eyebrow={t("settings.main.eyebrow")}
        title={t("settings.team.title")}
        description={
          needReview > 0
            ? t("settings.team.credentialsNeedReview", { count: needReview })
            : undefined
        }
      />

      {(notice === "removed" || notice === "invite-canceled") &&
      undoPersonId &&
      undoUserAccountId &&
      undoRoles ? (
        <UndoToast
          message={t(
            notice === "invite-canceled"
              ? "settings.team.staffRow.inviteCanceledToast"
              : "settings.team.staffRow.deletedToast",
            { name: undoName ?? "" },
          )}
          action={restoreStaffAction}
          fields={{
            personId: undoPersonId,
            userAccountId: undoUserAccountId,
            roles: undoRoles,
          }}
          pendingLabel={t("words.busy.undoing")}
          undoLabel={t("shared.undoToast.undo")}
          dismissLabel={t("shared.undoToast.dismiss")}
        />
      ) : pageBanner ? (
        <StaffNoticeBanner tone={pageBanner.tone}>{pageBanner.text}</StaffNoticeBanner>
      ) : null}

      {/* Section rhythm belongs to the page, not to each section: one
          `space-y-10` here, and no `mt-*` on any card
          (docs/design/forms-and-controls.md). */}
      <div className="space-y-10">
        {/* The team first; inviting is a button under its heading (item 58). */}
        <section id="credentials" className="scroll-mt-24">
          {/* Not a card — a heading over a list of them, so a bare `h2` at
              `SECTION_TITLE_CLASS`, the rung `SectionCard` draws its own title
              at and `card.tsx` prescribes for a heading over a plural body. */}
          <h2 className={SECTION_TITLE_CLASS}>{t("settings.team.current.heading")}</h2>
          <InviteStaffDisclosure
            emailError={inviteEmailError}
            status={inviteStatus}
            notice={notice}
            t={t}
          />
          {staff.length === 0 ? (
            <EmptyState
              title={t("settings.team.current.empty")}
              action={
                <a href="#invite" className={buttonClass({ size: "sm" })}>
                  {t("settings.team.current.emptyAction")}
                </a>
              }
              className="mt-4"
            />
          ) : (
            <InsetGroup className="mt-4" bodyAs="ul">
              {staff.map((member) => (
                <StaffRow
                  key={member.personId}
                  member={member}
                  credentials={credentialRows.filter((row) => row.personId === member.personId)}
                  notice={pageNotice}
                  priorRoles={rolesFor === member.personId ? undoRolesFor : []}
                  locale={locale}
                  timezone={shop.timezone}
                  t={t}
                  year={years.get(member.personId)}
                />
              ))}
            </InsetGroup>
          )}
          {/* Every credential is read, reviewed and removed on its person's
              card above (A09); adding one is the door under the team. */}
          <AddCredentialDisclosure staff={staff} credentialFor={credentialFor} t={t} />
        </section>
      </div>
    </main>
  );
}
