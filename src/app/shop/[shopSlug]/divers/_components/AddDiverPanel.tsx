import Link from "next/link";
import { bindFormDraft, draftForForm } from "@/app/actions/form-draft-props";
import { seatExistingDiverAction } from "@/app/actions/seat-diver";
import { SEAT_SURFACES } from "@/app/actions/seat-diver-surfaces";
import { addToWaitlistAction } from "@/app/shop/[shopSlug]/trips/[id]/roster-seating-actions";
import { FormDraft } from "@/components/FormDraft";
import { formDraftCopy } from "@/components/form-draft-copy";
import { KeepTypedOnRefusal } from "@/components/KeepTypedOnRefusal";
import { keptTypedScope } from "@/components/kept-typed-scope";
import { SubmitButton } from "@/components/SubmitButton";
import { NameMatchCandidateFacts } from "@/components/seat-diver/NameMatchCandidateFacts";
import { PersonFieldTrio } from "@/components/seat-diver/PersonFieldTrio";
import { buttonClass } from "@/components/ui/button";
import { FieldActions } from "@/components/ui/form";
import { ShopNotice } from "@/components/ui/outcome";
import type { ShopSurface } from "@/features/accounts/session";
import { getNewDiverPage } from "@/features/people/new-diver-page";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { PARTY_FIRST_ROW, PARTY_FORM, PARTY_MAX } from "@/lib/bookings/seat-party-form";
import { maxPlausibleBirthDate } from "@/lib/people/age";
import { noDiveDayNeedsSaying } from "@/lib/people/name-match-evidence";
import { diverSearchPrefill } from "@/lib/people/person-fields";
import { addPanelCloseHref } from "@/lib/platform/add-panel";
import { noticeFromParam, shopPath } from "@/lib/platform/staff-notices";
import { keysOf } from "@/lib/platform/typed-record";
import { uuidParam } from "@/lib/platform/uuid";
import { createDiverFormAction } from "../add-diver-actions";
import { NOTICES } from "./add-diver-notices";
import { PartyOnFileChoices } from "./PartyOnFileChoices";
import { PartyRows } from "./PartyRows";
import { PersonExtras } from "./PersonExtras";

const PARTY_WORDS = [
  "divers.page.party.add",
  "divers.page.party.person",
  "divers.page.party.remove",
  "divers.page.party.removeFor",
  "divers.page.party.under18",
  "divers.page.party.under18Hint",
  "divers.page.party.dob",
  "divers.page.party.dobHint",
  "divers.page.fullNameLabel",
  "divers.page.emailLabel",
  "divers.page.phoneLabel",
  "participants.roster.typeLabel",
  "manifest.participantType",
] as const;

type NewDiverPage = Awaited<ReturnType<typeof getNewDiverPage>>;
type NameMatch = NewDiverPage["potentialMatches"][number];

/** What the roster's URL carries into its add panel (`/divers?add=1`). */
export type AddDiverSearch = {
  notice?: string;
  q?: string;
  name?: string;
  email?: string;
  phone?: string;
  surface?: string;
  tripId?: string;
  waitlist?: string;
  request?: string;
  confirmName?: string;
  confirmEmail?: string;
  confirmPhone?: string;
  /** `onFile-<row>`: a party row the on-file check stopped on, by the name typed. */
  [onFile: `onFile-${number}`]: string | undefined;
};

/** The panel's own URL keys, which closing it drops; the roster's search stays. */
const ADD_DIVER_KEYS = [
  "name",
  "email",
  "phone",
  "surface",
  "tripId",
  "waitlist",
  "request",
  "confirmName",
  "confirmEmail",
  "confirmPhone",
] as const;

/**
 * Where closing the panel goes: back to the departure that sent the staffer
 * here to type a diver the search did not find, or the roster as it was.
 */
export function addDiverCloseHref(shopSlug: string, search: AddDiverSearch): string {
  const tripId = search.tripId?.trim();
  if (search.surface === "departure" && tripId) {
    return `${shopPath(shopSlug, "trips", tripId)}#add-diver`;
  }
  const onFile = Object.keys(search).filter((key) => key.startsWith("onFile-"));
  return addPanelCloseHref(shopPath(shopSlug, "divers"), search, [...ADD_DIVER_KEYS, ...onFile]);
}

function onFileRowsNamed(params: Record<string, string | undefined>) {
  return Object.entries(params)
    .flatMap(([key, value]) => {
      const row = /^onFile-(\d{1,4})$/.exec(key)?.[1];
      return row !== undefined && typeof value === "string" && value.trim()
        ? [{ row: Number(row), typedName: value.trim() }]
        : [];
    })
    .sort((a, b) => a.row - b.row)
    .slice(0, PARTY_MAX);
}

/**
 * **Add a diver**: the roster's add panel, from whichever door opened it — the roster's own "Add
 * diver", or a seat flow (`surface` + `tripId`, and `waitlist` from a full trip) that sent the
 * staffer here to type someone the search did not find.
 */
export async function AddDiverPanel({
  surface: { db, shop, session },
  shopSlug,
  search,
  t,
  locale,
}: {
  surface: ShopSurface;
  shopSlug: string;
  search: AddDiverSearch;
  t: StaffTranslator;
  locale: string;
}) {
  const {
    notice,
    q,
    name,
    email,
    phone,
    surface: surfaceParam,
    tripId: tripIdParam,
    waitlist: waitlistParam,
    request: requestParam,
    confirmName,
    confirmEmail: _confirmEmail,
    confirmPhone: _confirmPhone,
    ...rest
  } = search;

  const draftBinding = bindFormDraft(session.user);
  const keptScope = keptTypedScope(shopSlug, session.user.personId);

  const surface = keysOf(SEAT_SURFACES).find((id) => id === surfaceParam) ?? null;
  const isWaitlist = waitlistParam === "true";
  const tripId = tripIdParam?.trim() || null;
  // The rest of a party can be typed on the form for a boat, but not for a date
  // request's one seat or a wait-list entry.
  const party =
    surface === "departure" && tripId !== null && !isWaitlist && !uuidParam(requestParam ?? "");
  // What this person had typed here when they were last interrupted (ADR 20260906-before-you-ask,
  // decision 3), applied by `FormDraft` below; who a name being confirmed reads like; and each
  // party row the on-file check stopped on, with who it reads like.
  const { draft, potentialMatches, onFileRows } = await getNewDiverPage(
    db,
    shop.id,
    session.user.personId,
    {
      confirmName,
      onFile: party && notice === "party-on-file" ? onFileRowsNamed(rest) : [],
    },
  );
  const newDiverDraft = draftForForm(draft, locale, shop.timezone);

  const rawQuery = q?.trim() ?? "";
  const prefill = diverSearchPrefill(rawQuery);
  const defaultName = name ?? prefill.name ?? "";
  const defaultEmail = email ?? prefill.email ?? "";
  const defaultPhone = phone ?? "";

  const closeHref = addDiverCloseHref(shopSlug, search);

  const submitLabel =
    surface === "departure" && isWaitlist
      ? t("divers.page.addToWaitlistButton")
      : surface === "departure"
        ? t("divers.page.addToTripButton")
        : t("divers.page.addDiver");

  const banner = noticeFromParam(notice, NOTICES);
  const noticeText = banner ? t(banner.key) : null;
  const noticeIsError = banner?.tone === "danger";
  const dobMax = maxPlausibleBirthDate();

  // A wait-list entry is the one form that needs a way to reach the diver when
  // the seat opens; every other add is a name at least.
  const emailRequired = isWaitlist;

  return (
    <div className="space-y-6">
      {emailRequired ? null : <p className="text-sm text-muted">{t("divers.page.newDiverLead")}</p>}

      {noticeText ? (
        <ShopNotice tone={noticeIsError ? "danger" : "success"}>
          <p role="status">{noticeText}</p>
        </ShopNotice>
      ) : null}

      {potentialMatches.length > 0 ? (
        <NameMatches
          matches={potentialMatches}
          {...{ search, shopSlug, surface, tripId, isWaitlist, t, locale }}
          timeZone={shop.timezone}
        />
      ) : null}

      <PersonFieldTrio
        key={draftBinding.scope}
        as="form"
        action={createDiverFormAction}
        name={surface ? "required" : "optional"}
        email={emailRequired ? "required" : "optional"}
        nameLabel={t("divers.page.fullNameLabel")}
        emailLabel={t("divers.page.emailLabel")}
        phoneLabel={t("divers.page.phoneLabel")}
        // "Optional" is said once, by the lead line under the heading
        //; a required field keeps its mark.
        optionalHint=""
        defaultValues={{
          fullName: defaultName,
          email: defaultEmail,
          phone: defaultPhone,
        }}
        emailMaxLength={320}
        phoneMaxLength={40}
      >
        <FormDraft
          form="new_diver"
          draft={newDiverDraft}
          actions={draftBinding.actions}
          copy={formDraftCopy(t)}
        />
        <input type="hidden" name="surface" value={surfaceParam ?? ""} />
        <input type="hidden" name="tripId" value={tripIdParam ?? ""} />
        <input type="hidden" name="waitlist" value={waitlistParam ?? ""} />
        <input type="hidden" name="request" value={requestParam ?? ""} />
        {party ? (
          <PartyFields
            {...{ onFileRows, keptScope, dobMax, t, locale }}
            timeZone={shop.timezone}
            refused={noticeIsError}
          />
        ) : null}
        <FieldActions>
          <SubmitButton pendingLabel={t("words.busy.adding")} className={buttonClass()}>
            {submitLabel}
          </SubmitButton>
          <Link href={closeHref} scroll={false} className={buttonClass({ variant: "secondary" })}>
            {t("divers.page.cancel")}
          </Link>
        </FieldActions>
      </PersonFieldTrio>
    </div>
  );
}

function PartyFields({
  onFileRows,
  keptScope,
  refused,
  dobMax,
  t,
  locale,
  timeZone,
}: {
  onFileRows: NewDiverPage["onFileRows"];
  keptScope: string;
  refused: boolean;
  dobMax: string;
  t: StaffTranslator;
  locale: string;
  timeZone: string;
}) {
  return (
    <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={PARTY_WORDS}>
      <KeepTypedOnRefusal form={PARTY_FORM} scope={keptScope} restore={refused} />
      <div className="col-span-full">
        <PersonExtras row={PARTY_FIRST_ROW} typeField="participantType" dobMax={dobMax} />
      </div>
      {onFileRows.length > 0 ? (
        <PartyOnFileChoices rows={onFileRows} t={t} locale={locale} timeZone={timeZone} />
      ) : null}
      <PartyRows keptScope={keptScope} restore={refused} dobMax={dobMax} />
    </StaffIntlProvider>
  );
}

type SeatFlow = {
  search: AddDiverSearch;
  shopSlug: string;
  surface: keyof typeof SEAT_SURFACES | null;
  tripId: string | null;
  isWaitlist: boolean;
};

function NameMatches({
  matches,
  search,
  shopSlug,
  surface,
  tripId,
  isWaitlist,
  t,
  locale,
  timeZone,
}: SeatFlow & {
  matches: NameMatch[];
  t: StaffTranslator;
  locale: string;
  timeZone: string;
}) {
  // A candidate with no dive day says so only when a sibling has one; the rule
  // and the bias it corrects are in `noDiveDayNeedsSaying`.
  const sayNoDiveDay = noDiveDayNeedsSaying(matches);
  return (
    <ShopNotice tone="warning">
      <div className="flex flex-col gap-2 text-start">
        <h3 className="font-semibold text-base">
          {t("divers.page.confirmMatchesTitle", { name: search.confirmName ?? "" })}
        </h3>
        <ul className="list-disc ps-5 space-y-1 text-sm text-muted">
          {matches.map((match) => (
            <li key={match.id}>
              <MatchDoor {...{ match, search, shopSlug, surface, tripId, isWaitlist }} />
              <NameMatchCandidateFacts
                match={match}
                sayNoDiveDay={sayNoDiveDay}
                t={t}
                locale={locale}
                timeZone={timeZone}
                size="sm"
              />
            </li>
          ))}
        </ul>
        <form action={createDiverFormAction} className="mt-2">
          <input type="hidden" name="fullName" value={search.confirmName} />
          <input type="hidden" name="email" value={search.confirmEmail ?? ""} />
          <input type="hidden" name="phone" value={search.confirmPhone ?? ""} />
          <input type="hidden" name="surface" value={search.surface ?? ""} />
          <input type="hidden" name="tripId" value={search.tripId ?? ""} />
          <input type="hidden" name="waitlist" value={search.waitlist ?? ""} />
          <input type="hidden" name="request" value={search.request ?? ""} />
          <input type="hidden" name="force" value="true" />
          <SubmitButton
            pendingLabel={t("words.busy.adding")}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("divers.page.confirmMatchesSubmit")}
          </SubmitButton>
        </form>
      </div>
    </ShopNotice>
  );
}

function MatchDoor({
  match,
  search,
  shopSlug,
  surface,
  tripId,
  isWaitlist,
}: SeatFlow & { match: NameMatch }) {
  if (!surface || !tripId) {
    return (
      <Link href={shopPath(shopSlug, "divers", match.id)} className="underline font-medium">
        {match.fullName}
      </Link>
    );
  }
  return (
    <form
      action={
        isWaitlist
          ? addToWaitlistAction.bind(null, tripId)
          : seatExistingDiverAction.bind(null, surface)
      }
      className="inline"
    >
      <input type="hidden" name="tripId" value={tripId} />
      <input type="hidden" name="personId" value={match.id} />
      <input type="hidden" name="fullName" value={match.fullName} />
      <input type="hidden" name="email" value={match.email ?? ""} />
      <input type="hidden" name="phone" value={match.phone ?? ""} />
      {isWaitlist ? null : (
        <>
          <input type="hidden" name="fromNameMatch" value="true" />
          <input type="hidden" name="nameMatchQuery" value={search.confirmName ?? ""} />
          <input type="hidden" name="request" value={search.request ?? ""} />
        </>
      )}
      <SubmitButton pendingLabel={match.fullName} className="underline font-medium text-start">
        {match.fullName}
      </SubmitButton>
    </form>
  );
}
