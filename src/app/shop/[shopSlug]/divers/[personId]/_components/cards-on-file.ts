import type { DiverStatusRow } from "@/features/people/diver-status";
import { AGENCY_KEYS } from "@/i18n/agency-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  type CertificationCardKind,
  certificationCardRowState,
} from "@/lib/certifications/certification-cards";
import type { DiverProfile } from "./shared";

/** A no-break space, by code point, because a literal one is invisible in the source. */
const NBSP = String.fromCodePoint(0x00a0);

/**
 * **The one fact the closed door carries: what this diver is certified to do.**
 *
 * Every card on file in render order — level rungs first, then specialties,
 * then nitrox — joined the way a staffer reads a stack of cards at the desk.
 *
 * **Not the Certification summary** (`certificationSummaryText`, glossary), and
 * deliberately not: that phrase answers "what may this person dive" from one
 * rung plus a nitrox tick, for a row on the wait list or the deal list where it
 * is *all* the reader gets. This is the diver's own record, where the question
 * is which cards the shop holds — specialties included, and the agency named,
 * because a staffer standing at the desk with a stack of plastic is matching
 * them one to one. Two questions, two phrasings; they share their **words**
 * (`shared.certificationSummary.*`) so a claim can never be spelled two ways.
 *
 * **Every card is named through `certificationCardRowState`**, the same
 * function the rows inside the group render through, so the closed door and
 * the open one cannot disagree about a card. Three of its four values are
 * something other than "the shop has seen this":
 *
 * - `self_declared` and `pending` take the shared "— unverified" phrase. A
 *   hand-entered card still `pending` is the glossary's **claimed
 *   certification** — nobody has looked it up, and it never satisfies
 *   readiness until staff Mark certified — so a door reading it as a plain
 *   agency and level is the same failure the self-declared phrase exists to
 *   stop.
 * - `imported_unconfirmed` takes "— confirm to clear", the badge's own words
 *   (`divers.shared.cardStatus.confirmToClear`) in the wrapper this summary's
 *   list needs: the card came across already checked by the shop's previous
 *   system, and the dive or the fill waits on one tap.
 *
 * Any of the three turns the whole summary to warning ink — the treatment
 * `certificationSummaryUnchecked` earns everywhere else, and the reason the
 * glossary says such a card "must never be scanned as a plain level". The words
 * carry it on their own; the tone only has to stop contradicting them.
 *
 * A diver who has told the shop they hold nothing gets that sentence instead of
 * "None on file" — it is their own statement, and it is a different fact from
 * silence.
 */
export function cardsOnFile(
  diver: DiverProfile,
  t: StaffTranslator,
  noCertificationDeclared: boolean,
): { text: string; tone: "muted" | "warning" } {
  const named = (
    kind: CertificationCardKind,
    value: string,
    card: Parameters<typeof certificationCardRowState>[1],
  ) => {
    const state = certificationCardRowState(kind, card);
    if (state === "verified") return { phrase: value, unchecked: false };
    const phrase =
      state === "imported_unconfirmed"
        ? t("shared.certificationSummary.confirmToClear", { value })
        : t("shared.certificationSummary.selfDeclared", { value });
    return { phrase, unchecked: true };
  };
  const cards = [
    ...diver.certifications.map((card) =>
      named(
        "level",
        card.agency === "other"
          ? t(`shared.readiness.certificationLevels.${card.level}`)
          : `${t(AGENCY_KEYS[card.agency])} ${t(`shared.readiness.certificationLevels.${card.level}`)}`,
        card,
      ),
    ),
    ...diver.specialtyCertifications.map((card) =>
      named("specialty", t(`shared.readiness.specialties.${card.specialty}`), card),
    ),
    ...diver.nitroxCertifications.map((card) =>
      named("nitrox", t("shared.certificationSummary.nitrox"), card),
    ),
  ];
  if (cards.length > 0) {
    // **The fact wraps between cards, never inside one.** On a phone it takes
    // a line of its own and wraps where the width runs out, and a break inside
    // "Deep — confirm to clear" left a stray "clear" opening the next line,
    // read as the state of the card after it. Each phrase's spaces are
    // no-break, and so is the one before its "·", so the only break left is
    // after a separator (the trip log's `CertificationLine` joins the same
    // way). A phrase wider than the line still breaks: the door's
    // `max-sm:break-words`.
    return {
      text: cards.map(({ phrase }) => phrase.replaceAll(" ", NBSP)).join(`${NBSP}· `),
      tone: cards.some((card) => card.unchecked) ? "warning" : "muted",
    };
  }
  // "Not certified yet" is unverified too, and it is the row a staffer most needs to catch before a
  // two-tank charter goes out to it — the same reading `certificationSummaryUnchecked` gives it.
  if (noCertificationDeclared) {
    return { text: t("shared.certificationSummary.notCertified"), tone: "warning" };
  }
  return { text: t("divers.file.certificationsNone"), tone: "muted" };
}

/**
 * Whether the door's own fact already names the gap, so `fileGap` adds only
 * its ink and departure. An unchecked card reads "— unverified" or "— confirm
 * to clear", which is every waiting-for-a-look row; an empty file reads "None
 * on file", which is the missing-card row. Anything else — a level below the
 * trip's, a specialty the trip needs — is a fact the list of cards cannot
 * carry, so the status sentence goes beneath it.
 */
export function summarySaysGap(
  gap: DiverStatusRow | undefined,
  tone: "muted" | "warning",
  diver: DiverProfile,
): boolean {
  if (!gap) return true;
  if (!("blocker" in gap.sentence)) return tone === "warning";
  const code = gap.sentence.blocker.code;
  if (code === "certification_missing") {
    // Only the empty state says it: a Nitrox card alone is still no level,
    // and "Nitrox" in danger ink would read as a gas problem.
    return (
      diver.certifications.length === 0 &&
      diver.specialtyCertifications.length === 0 &&
      diver.nitroxCertifications.length === 0
    );
  }
  const waitingForALook =
    code.endsWith("_pending") ||
    code.endsWith("_self_declared") ||
    code === "specialty_import_unconfirmed";
  return waitingForALook && tone === "warning";
}
