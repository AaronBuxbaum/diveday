import { InsetGroup } from "@/components/ui/ledger";
import type { DiverStatusRow } from "@/features/people/diver-status";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { isUnsightedSelfDeclaration } from "@/lib/boarding/readiness";
import { AddCertificationForm } from "./AddCertificationForm";
import {
  type CardAnchors,
  type CardRecord,
  LevelCardRow,
  levelCardAwaits,
  listedCardAwaits,
  NitroxCardRow,
  SpecialtyCardRow,
} from "./CertificationRows";
import { cardsOnFile, summarySaysGap } from "./cards-on-file";
import { DiverFileGroupDisclosure } from "./DiverFileGroupDisclosure";
import { DrysuitExperienceRow } from "./DrysuitExperienceRow";
import { fileGap } from "./file-gap";
import { NoCertificationRows } from "./NoCertificationRows";
import type { DiverNotice } from "./NoticeBanner";
import { type CardAwaitingKind, cardAwaitingAnchor, type DiverProfile, type Shop } from "./shared";
import { onlyNotHeld, saysNotCertified, TripNeedsRow, tripNeedsLines } from "./trip-needs";

/**
 * **Every card this diver holds, as one group** (ADR 20260827-people-not-lists,
 * decision 1: "Certifications (all three kinds as one group of card rows, one
 * add flow)").
 *
 * It replaces `CertificationCards` and `SpecialtyCards` — ~660 lines of
 * near-identical markup that put a level card and a specialty card in two
 * separate sections with two separate add buttons, two empty states and two
 * spellings of the same row. A staffer verifying a stack of cards at the desk
 * was reading one list in two places, and the ladder they were checking (level,
 * then the specialties it unlocks) ran across the boundary.
 *
 * The row itself is the shared `CertificationCardRow` (8a), so "verify a card"
 * looks identical here, on the counter and on a trip roster; the four-state
 * badge table and the H-20260725-two-findings-dive-domain rule about an imported card's gate live once, in
 * `src/lib/certifications/certification-cards.ts` and `src/i18n/card-labels.ts`, and are
 * deliberately not re-derived here.
 *
 * **One add flow, one select.** The two forms asked different questions
 * (agency + level + number; agency + specialty + number) and the SPEC's "kind
 * select" would have needed a field that appears and disappears as the select
 * moves — a client component, or a CSS trick, for a form the front desk fills
 * in twice a week. Instead the *card* is the one question: an option list
 * grouped into levels and specialties, which is how a staffer holding a card
 * reads it anyway. `addCardAction` splits the value and lands it in the right
 * table.
 */

/** What the rows' own controls read: Mark certified with its Undo, and the agency check. */
const CARD_WORDS = [
  "divers.certifications.markCertified",
  "divers.certifications.markingCertified",
  "divers.certifications.confirmCard",
  "divers.certifications.agencyCheck",
  "divers.certifications.checkWithAgency",
  "divers.certifications.searchAgencyPortal",
  "divers.certifications.checkWithAgencyMemberSignIn",
  "divers.shared.agencies",
  "divers.notices.cardCertifiedToast",
  "divers.notices.cardConfirmedToast",
  "divers.notices.cardSightingRequired",
  "divers.notices.duplicateCard",
  "divers.notices.invalid",
  "divers.notices.cardUndoFailed",
  "shared.certificationSummary.nitrox",
  "shared.readiness.specialties",
  "shared.undoToast",
  "words.busy.confirming",
  "words.busy.undoing",
  "words.busy.adding",
] as const;

/**
 * The rows the status ledger's fixes land on, claimed in render order: the first row anybody has to
 * act on, so "Verify it" always lands on one with a control, and the first of each *kind*, because
 * a blocker on the Advanced card must not land on a pending Deep card.
 */
function anchorClaims() {
  let anchored = false;
  const kinds = new Set<CardAwaitingKind>();
  return (awaiting: boolean, kind: CardAwaitingKind): CardAnchors => {
    if (!awaiting) return { first: false, ofKind: undefined };
    const first = !anchored;
    anchored = true;
    const ofKind = kinds.has(kind) ? undefined : cardAwaitingAnchor(kind);
    kinds.add(kind);
    return { first, ofKind };
  };
}

export function CertificationsGroup({
  diver,
  shop,
  shopSlug,
  personId,
  locale,
  t,
  status,
  gap,
  canAssist = false,
  keptScope,
}: {
  diver: DiverProfile;
  shop: Shop;
  shopSlug: string;
  personId: string;
  locale: string;
  t: StaffTranslator;
  /** This group's own outcome, rendered beside its controls — never page-top. */
  status?: DiverNotice;
  /** The status row about this diver's cards, said by this row (`splitDiverStatus`). */
  gap: DiverStatusRow | undefined;
  /** Assists are available for this shop (the add-a-card photo read). */
  canAssist?: boolean;
  keptScope: string;
}) {
  // A refused card *number* belongs on the box it names, not in the group's
  // action row — and emphatically not opening the add-a-card form, which is a
  // different form entirely and had nothing to do with the submit.
  //
  // **On one box, not on every box of that kind.** A diver can hold two
  // self-declared cards, and `field` says only which *kind* of box the refusal
  // is about — so this opened every sighting disclosure on the record and
  // printed the same red sentence under each. `numberErrorFor` compares the id
  // the action refused (`?card=`); a refusal that names none is the older link
  // shape and still lands on the group's row rather than nowhere.
  const numberError = status?.field === "sighted-identifier" ? status.text : undefined;
  const numberErrorFor = (cardId: string) =>
    numberError && status?.cardId === cardId ? numberError : undefined;
  const groupStatus = numberError && status?.cardId ? undefined : status;

  // The diver's own "I hold no card", still standing: set, never cleared by
  // staff, and not yet refuted by a card the shop holds.
  const noCertificationDeclared =
    Boolean(diver.person.noCertificationDeclaredAt) &&
    !diver.person.noCertificationClearedAt &&
    !diver.certifications.some((card) => !isUnsightedSelfDeclaration(card)) &&
    !diver.nitroxCertifications.some((card) => !isUnsightedSelfDeclaration(card)) &&
    diver.specialtyCertifications.length === 0;

  const onFile = cardsOnFile(diver, t, noCertificationDeclared);
  // A card the diver does not hold reads as one fact on the row, and the
  // reasons wait behind the door. The row stays in danger
  // ink with the departure it keeps them off, so the block is never quieter;
  // only the paragraph explaining it moved.
  // A card the fact already names (an empty file's "None on file") keeps the
  // fact alone; any other card not held makes the row say "Not certified",
  // even beside a card waiting for a look — that look clears only its own card.
  const summarySays = summarySaysGap(gap, onFile.tone, diver);
  const notCertified = saysNotCertified(gap) && !(summarySays && onlyNotHeld(gap));
  const missing = fileGap(gap, {
    t,
    locale,
    timezone: shop.timezone,
    factSaysIt: summarySays && !notCertified,
    says: notCertified ? t("divers.file.notCertified") : undefined,
  });

  const on: CardRecord = { person: diver.person, personId, shop, shopSlug, locale, t };
  const claim = anchorClaims();
  const noCards =
    diver.certifications.length +
      diver.specialtyCertifications.length +
      diver.nitroxCertifications.length ===
    0;

  return (
    <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={CARD_WORDS}>
      <DiverFileGroupDisclosure
        id="certifications"
        label={t("divers.certifications.heading")}
        // **The levels on file, not the queue state.** "None waiting" answered a
        // question nobody asked of a closed door. What a staffer wants off this
        // row is what this diver is certified to do; a gap the cards cannot
        // name (a trip that needs Deep) is `detail`, beneath it. An unsighted claim wears the shared "— unverified" phrase, so
        // the door cannot read as though the shop has seen a card it has not.
        summary={onFile.text}
        summaryTone={missing?.tone ?? onFile.tone}
        detail={missing?.detail}
        open={Boolean(status) || (Boolean(missing?.open) && !(notCertified && onlyNotHeld(gap)))}
        stacked
      >
        <InsetGroup
          // A list of cards is a list: each row is one record a staffer can act on, so the shell is a
          // `<ul>` and every row a real `<li>`. A screen reader gets the count before it starts
          // reading, which a run of `<div>`s cannot give it.
          bodyAs="ul"
        >
          {notCertified ? <TripNeedsRow t={t} lines={tripNeedsLines(t, gap)} /> : null}
          {diver.certifications.map((card) => (
            <LevelCardRow
              key={`level:${card.id}`}
              {...{ card, on, numberError: numberErrorFor(card.id) }}
              anchors={claim(levelCardAwaits(card), "level")}
            />
          ))}
          {diver.specialtyCertifications.map((card) => (
            <SpecialtyCardRow
              key={`specialty:${card.id}`}
              {...{ card, on, numberError: numberErrorFor(card.id) }}
              anchors={claim(listedCardAwaits(card), card.specialty)}
            />
          ))}
          {diver.nitroxCertifications.map((card) => (
            <NitroxCardRow
              key={`nitrox:${card.id}`}
              {...{ card, on, numberError: numberErrorFor(card.id) }}
              anchors={claim(listedCardAwaits(card), "nitrox")}
            />
          ))}
          <NoCertificationRows
            diver={diver}
            shop={shop}
            personId={personId}
            locale={locale}
            t={t}
            declared={noCertificationDeclared}
            empty={noCards}
          />
          <DrysuitExperienceRow
            diver={diver}
            shop={shop}
            personId={personId}
            locale={locale}
            t={t}
          />
          <AddCertificationForm
            t={t}
            personId={personId}
            groupStatus={groupStatus}
            canAssist={canAssist}
            keptScope={keptScope}
          />
        </InsetGroup>
      </DiverFileGroupDisclosure>
    </StaffIntlProvider>
  );
}
