import type { ComponentProps, ReactNode } from "react";
import { CertificationCardRow } from "@/components/person/rows";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { isUnsightedSelfDeclaration, needsCardSighting } from "@/lib/boarding/readiness";
import type { CardKind } from "@/lib/certifications/card-kinds";
import {
  certificationCardRowState,
  isImportedCard,
  isShopIssuedCard,
  needsImportConfirm,
} from "@/lib/certifications/certification-cards";
import { formatShortDate } from "@/lib/time/format";
import {
  deleteCertificationAction,
  deleteSpecialtyAction,
  markCertifiedAction,
  reviewAction,
  reviewSpecialtyAction,
} from "../card-actions";
import { AgencyCheckLink } from "./AgencyCheckLink";
import { CardSightingForm } from "./CardSightingForm";
import { agencyCheckActions, levelCardCheck, listedChecks } from "./card-checks";
import { JuniorCardControl, JuniorCardStatus } from "./JuniorCardControl";
import { MarkCertifiedControl } from "./MarkCertifiedControl";
import type { DiverProfile, Shop } from "./shared";

/** Whose record the card is on, and how it is read: the same for every row of the group. */
export type CardRecord = {
  person: DiverProfile["person"];
  personId: string;
  shop: Shop;
  shopSlug: string;
  locale: string;
  t: StaffTranslator;
};

export type CardAnchors = {
  /** The first card that is waiting for somebody, for the ledger's fix. */
  first: boolean;
  /** The first card of its kind waiting for somebody — see `cardAwaitingAnchor`. */
  ofKind: string | undefined;
};

type CardRowProps<
  Kind extends "certifications" | "specialtyCertifications" | "nitroxCertifications",
> = {
  card: DiverProfile[Kind][number];
  on: CardRecord;
  /** The refused number, when this card's own box is the one it names. */
  numberError: string | undefined;
  anchors: CardAnchors;
};

/** The anchor the status ledger's "Verify it" lands on — see `STATUS_TARGET_ANCHORS`. */
const AWAITING_ANCHOR = "card-awaiting";

/**
 * The one card row every kind renders through, so the three kinds of card
 * cannot drift into three shapes. `state` is `certificationCardRowState`'s — computed
 * once, in the domain layer, because flattening the two display unions is
 * exactly where H-20260725-two-findings-dive-domain gets lost.
 */
function CardRow({
  t,
  title,
  detail,
  state,
  imported,
  actions,
  anchors,
}: {
  t: StaffTranslator;
  title: ReactNode;
  detail: ReactNode;
  state: ReturnType<typeof certificationCardRowState>;
  imported: { source?: string | null } | undefined;
  actions: ReactNode;
  anchors: CardAnchors;
}) {
  return (
    <CertificationCardRow
      as="li"
      t={t}
      title={title}
      detail={detail}
      state={state}
      imported={imported}
      actions={actions}
      // The anchor is an attribute on the row's own action group, never a wrapper around it: a
      // wrapper that appears and disappears as the anchor moves changes the subtree's element type,
      // and React unmounts the controls under it.
      actionsId={anchors.first ? AWAITING_ANCHOR : undefined}
      rowId={anchors.ofKind}
    />
  );
}

/** What a card's mark-certified control shows: the import to confirm, the card waiting, or settled. */
function markState(card: {
  status: "pending" | "verified";
  importedAt: Date | null;
  reviewedAt: Date | null;
}) {
  return needsImportConfirm(card) ? "confirm" : card.status === "pending" ? "pending" : "settled";
}

/**
 * Under a nitrox or specialty card: the agency's link while it waits
 * (`awaiting`), and the agency's own words when it has any. A card an agency
 * check filed from the page's list (layer 3) carries them, and says where they
 * came from by its stamp (`listedFromCertificationId`), before and after Mark
 * certified: its note is the agency's words, never a staffer's.
 */
function PendingCardFoot({
  t,
  card,
  awaiting,
  check,
}: {
  t: StaffTranslator;
  card: {
    reviewNote: string | null;
    listedFromCertificationId: string | null;
    agency: keyof typeof AGENCY_KEYS;
  };
  awaiting: boolean;
  /**
   * The agency check, for a card the extension may check: the link becomes a button when the
   * extension is here.
   */
  check: ComponentProps<typeof AgencyCheckLink>["check"];
}) {
  return (
    <>
      {check ? (
        <AgencyCheckLink agency={card.agency} t={t} check={check} />
      ) : awaiting ? (
        <AgencyCheckLink agency={card.agency} t={t} />
      ) : null}
      {card.listedFromCertificationId ? (
        <span className="block">
          {t("divers.certifications.listedByAgency", { agency: t(AGENCY_KEYS[card.agency]) })}
        </span>
      ) : null}
      {card.reviewNote ? <span className="block italic">{card.reviewNote}</span> : null}
    </>
  );
}

/**
 * A card an agency check listed with no number of its own (an agency that numbers each card, its
 * page showing none): confirmed through the sighting, as an unsighted self-declaration is.
 */
function listedWithoutANumber(card: {
  status: "pending" | "verified";
  listedFromCertificationId: string | null;
  identifier: string | null;
}): boolean {
  return needsCardSighting({
    status: card.status,
    listedFromCertificationId: card.listedFromCertificationId,
    identifier: card.identifier,
  });
}

/** The settled control keeps its Undo toast mounted after review. */
function MarkControl({
  personId,
  cardType,
  card,
}: {
  personId: string;
  cardType: CardKind;
  card: Parameters<typeof markState>[0] & { id: string };
}) {
  return (
    <MarkCertifiedControl
      action={markCertifiedAction.bind(null, personId)}
      certificationId={card.id}
      cardType={cardType}
      state={markState(card)}
    />
  );
}

/** The agency check for a nitrox or specialty card on this record. */
function listedCheck(on: CardRecord) {
  return listedChecks(
    on.person,
    { ...on.shop, locale: on.locale },
    agencyCheckActions(on.personId),
  );
}

/**
 * **Quiet ink, not a bordered button.** A filled `danger` control stood on
 * every card row at rest — the loudest thing in the group a staffer reads to
 * decide whether somebody dives, and the one act on the row that is never the
 * reason they opened it. `danger-ghost` keeps the warning colour the rule
 * requires for a destructive control while dropping the border and the fill,
 * which is the same weight the record's note rows already use.
 *
 * No confirm dialog: the delete lands and a toast offers a one-tap undo.
 */
function DeleteCardButton({
  action,
  id,
  nitrox,
  t,
}: {
  action: (formData: FormData) => void;
  id: string;
  nitrox: boolean;
  t: StaffTranslator;
}) {
  return (
    <form action={action}>
      <input type="hidden" name="certificationId" value={id} />
      {nitrox ? <input type="hidden" name="cardType" value="nitrox" /> : null}
      <SubmitButton
        pendingLabel={t("words.busy.deleting")}
        className={buttonClass({ variant: "danger-ghost", size: "sm" })}
      >
        {t("divers.certifications.delete")}
      </SubmitButton>
    </form>
  );
}

/** A level card waits while it is a diver's own claim or pending; a listed one also waits for its import. */
export function levelCardAwaits(card: DiverProfile["certifications"][number]): boolean {
  return isUnsightedSelfDeclaration(card) || card.status === "pending";
}

export function listedCardAwaits(
  card: DiverProfile["specialtyCertifications" | "nitroxCertifications"][number],
): boolean {
  return isUnsightedSelfDeclaration(card) || card.status === "pending" || needsImportConfirm(card);
}

/** One level card on file. */
export function LevelCardRow({ card, on, numberError, anchors }: CardRowProps<"certifications">) {
  const { t, locale, shop, person } = on;
  const selfDeclared = isUnsightedSelfDeclaration(card);
  const awaiting = levelCardAwaits(card);
  return (
    <CardRow
      t={t}
      anchors={anchors}
      state={certificationCardRowState("level", card)}
      imported={isImportedCard(card) ? { source: card.importedFromLabel } : undefined}
      title={
        <>
          {card.agency === "other" ? null : <>{t(AGENCY_KEYS[card.agency])} · </>}
          {t(`shared.readiness.certificationLevels.${card.level}`)}
        </>
      }
      detail={
        <LevelCardDetail
          card={card}
          t={t}
          locale={locale}
          timezone={shop.timezone}
          agencyLink={
            <AgencyCheckLink
              agency={card.agency}
              t={t}
              check={{
                certificationId: card.id,
                awaiting: awaiting || needsImportConfirm(card),
                ...levelCardCheck(card, person, { ...shop, locale }, selfDeclared),
                ...agencyCheckActions(on.personId),
              }}
            />
          }
        />
      }
      actions={
        <>
          {selfDeclared ? (
            <CardSightingForm
              t={t}
              action={reviewAction.bind(null, on.personId)}
              certificationId={card.id}
              claimedLevel={card.level}
              numberError={numberError}
            />
          ) : (
            <MarkControl personId={on.personId} cardType="level" card={card} />
          )}
          {card.status === "verified" ? (
            <JuniorCardControl
              {...{
                card,
                shopSlug: on.shopSlug,
                personId: on.personId,
                locale,
                timezone: shop.timezone,
                t,
              }}
            />
          ) : null}
          <DeleteCardButton
            action={deleteCertificationAction.bind(null, on.personId)}
            id={card.id}
            nitrox={false}
            t={t}
          />
        </>
      }
    />
  );
}

/** One specialty card on file. */
export function SpecialtyCardRow({
  card,
  on,
  numberError,
  anchors,
}: CardRowProps<"specialtyCertifications">) {
  const { t } = on;
  const selfDeclared = isUnsightedSelfDeclaration(card);
  const awaiting = listedCardAwaits(card);
  return (
    <CardRow
      t={t}
      anchors={anchors}
      state={certificationCardRowState("specialty", card)}
      imported={isImportedCard(card) ? { source: card.importedFromLabel } : undefined}
      title={
        <>
          {t(AGENCY_KEYS[card.agency])} · {t(`shared.readiness.specialties.${card.specialty}`)}
        </>
      }
      detail={
        <>
          {card.identifier}
          <PendingCardFoot
            t={t}
            card={card}
            awaiting={awaiting}
            check={listedCheck(on)(card, { id: card.id, type: "specialty", kind: card.specialty })}
          />
        </>
      }
      actions={
        <>
          {selfDeclared || listedWithoutANumber(card) ? (
            <CardSightingForm
              t={t}
              action={reviewSpecialtyAction.bind(null, on.personId)}
              certificationId={card.id}
              numberError={numberError}
            />
          ) : (
            <MarkControl personId={on.personId} cardType="specialty" card={card} />
          )}
          <DeleteCardButton
            action={deleteSpecialtyAction.bind(null, on.personId)}
            id={card.id}
            nitrox={false}
            t={t}
          />
        </>
      }
    />
  );
}

/** One nitrox card on file. */
export function NitroxCardRow({
  card,
  on,
  numberError,
  anchors,
}: CardRowProps<"nitroxCertifications">) {
  const { t } = on;
  const selfDeclared = isUnsightedSelfDeclaration(card);
  const awaiting = listedCardAwaits(card);
  return (
    <CardRow
      t={t}
      anchors={anchors}
      state={certificationCardRowState("nitrox", card)}
      imported={isImportedCard(card) ? { source: card.importedFromLabel } : undefined}
      title={
        selfDeclared
          ? t("divers.specialty.nitroxLine")
          : t("divers.specialty.nitroxAgencyLine", { agency: t(AGENCY_KEYS[card.agency]) })
      }
      detail={
        <>
          {selfDeclared ? null : card.identifier}
          <PendingCardFoot
            t={t}
            card={card}
            awaiting={awaiting && !selfDeclared}
            check={
              selfDeclared
                ? undefined
                : listedCheck(on)(card, { id: card.id, type: "nitrox", kind: "nitrox" })
            }
          />
        </>
      }
      actions={
        <>
          {selfDeclared || listedWithoutANumber(card) ? (
            <CardSightingForm
              t={t}
              action={reviewSpecialtyAction.bind(null, on.personId)}
              certificationId={card.id}
              cardType="nitrox"
              numberError={numberError}
            />
          ) : (
            <MarkControl personId={on.personId} cardType="nitrox" card={card} />
          )}
          <DeleteCardButton
            action={deleteSpecialtyAction.bind(null, on.personId)}
            id={card.id}
            nitrox
            t={t}
          />
        </>
      }
    />
  );
}

function LevelCardDetail({
  card,
  agencyLink,
  locale,
  timezone,
  t,
}: {
  card: DiverProfile["certifications"][number];
  agencyLink: ReactNode;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  const selfDeclared = isUnsightedSelfDeclaration(card);
  const claimWithoutANumber = selfDeclared && !card.identifier;
  const declaredNumber = selfDeclared ? card.declaredIdentifier : null;
  const shopIssuedWithoutANumber = isShopIssuedCard(card) && !card.identifier;
  return (
    <>
      {declaredNumber
        ? t("divers.certifications.declaredNumber", { number: declaredNumber })
        : claimWithoutANumber
          ? t("divers.certifications.selfDeclaredLabel")
          : shopIssuedWithoutANumber
            ? t("divers.certifications.shopIssuedNoNumberLabel")
            : card.identifier}
      {isShopIssuedCard(card) ? <> · {t("divers.certifications.shopIssuedLabel")}</> : null}
      {agencyLink}
      {card.reviewNote ? <span className="block italic">{card.reviewNote}</span> : null}
      {card.reviewedAt && card.reviewedByName ? (
        <span className="block">
          {card.agencyCheckedAt && card.agency !== "other"
            ? t("divers.certifications.checkedWithAgencyBy", {
                agency: t(AGENCY_KEYS[card.agency]),
                name: card.reviewedByName,
                date: formatShortDate(card.reviewedAt, locale, timezone),
              })
            : t("divers.certifications.verifiedBy", {
                name: card.reviewedByName,
                date: formatShortDate(card.reviewedAt, locale, timezone),
              })}
        </span>
      ) : null}
      <JuniorCardStatus card={card} t={t} />
    </>
  );
}
