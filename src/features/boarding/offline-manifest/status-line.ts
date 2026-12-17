/**
 * A saved row's one status line: roll-call state, then each present fact, joined by " · ". A block with
 * no reason saved still says the blocked word.
 */
export function offlineDiverStatusLine(parts: {
  stateWord: string;
  blockerTexts: readonly string[] | null;
  blockedWord: string;
  notHereWord: string | null;
  medicalWord: string | null;
  medicalAlertWord: string | null;
  participantWord: string | null;
  lateWord: string | null;
}): string {
  const blocked =
    parts.blockerTexts === null
      ? []
      : parts.blockerTexts.length > 0
        ? parts.blockerTexts
        : [parts.blockedWord];
  return [
    parts.stateWord,
    ...blocked,
    parts.notHereWord,
    parts.medicalWord,
    parts.medicalAlertWord,
    parts.participantWord,
    parts.lateWord,
  ]
    .filter((part): part is string => part !== null && part !== "")
    .join(" · ");
}
