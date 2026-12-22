import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { ITEM_TITLE_CLASS } from "@/components/ui/typography";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { welcomeCueText } from "@/i18n/welcome-cue-labels";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { formatTime } from "@/lib/time/format";

/** The name line of one diver's printed row. */
export function DiverRowTrigger({
  diver,
  index,
  capsule,
  typeBadge,
  lateAt,
  checkedInAtDesk = false,
  locale,
  timezone,
  t,
}: {
  diver: TripManifest["divers"][number];
  /** The row's position in the roster — the rail numbering, never a sort. */
  index: number;
  capsule: ReactNode;
  typeBadge: ReactNode;
  /** When the diver said they are running late, while it still applies (`runningLateOnManifest`). */
  lateAt: Date | null;
  /** The desk checked this diver in and the crew has said nothing yet (`diverRowState`). */
  checkedInAtDesk?: boolean;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  const flags = diverRowFlags({ diver, capsule, typeBadge, t });
  return (
    <>
      <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-surface text-sm font-bold tabular-nums">
        {String(index + 1).padStart(2, "0")}
      </span>
      <span data-person-row-name="" className={`min-w-0 flex-1 ${flags ? "flex-initial" : ""}`}>
        <span className={`block ${ITEM_TITLE_CLASS}`}>{diver.fullName}</span>
        <UnderName
          t={t}
          welcomeCue={diver.welcomeCue}
          lateAt={lateAt}
          checkedInAtDesk={checkedInAtDesk}
          locale={locale}
          timezone={timezone}
        />
      </span>
      {flags ? (
        <span
          data-person-row-flags=""
          className={`flex flex-1 flex-wrap items-center gap-2 ${diver.welcomeCue || lateAt ? "self-start" : ""}`}
        >
          {flags}
        </span>
      ) : null}
    </>
  );
}

/** The same facts on the live Deck, in the open under the diver's name. */
export function DiverDeckFlags({
  diver,
  capsule,
  typeBadge,
  lateAt,
  checkedInAtDesk,
  locale,
  timezone,
  t,
}: Omit<Parameters<typeof DiverRowTrigger>[0], "index">) {
  const flags = diverRowFlags({ diver, capsule, typeBadge, t });
  return (
    <>
      <UnderName
        t={t}
        welcomeCue={diver.welcomeCue}
        lateAt={lateAt}
        checkedInAtDesk={checkedInAtDesk ?? false}
        locale={locale}
        timezone={timezone}
      />
      {flags ? <span className="mt-2 flex flex-wrap items-center gap-2">{flags}</span> : null}
    </>
  );
}

/** Every flag beside a name, or null with none: the one capsule, the seat's type, and two plain facts. */
function diverRowFlags({
  diver,
  capsule,
  typeBadge,
  t,
}: {
  diver: TripManifest["divers"][number];
  capsule: ReactNode;
  typeBadge: ReactNode;
  t: StaffTranslator;
}): ReactNode {
  // A held seat's release may be somebody else's: no chip (H-20260724-one-person-per-email).
  const alerted = Boolean(diver.medicalAlert) && !diver.identityWithheld;
  if (!capsule && !typeBadge && !diver.notHere && !alerted) return null;
  return (
    <>
      {capsule}
      {typeBadge}
      {alerted ? (
        <Badge tone="primary" wraps className="max-w-full">
          {t("manifest.medicalAlertChip")}
        </Badge>
      ) : null}
      {/* Neutral, and never an exception: it is why a crew member should stop looking. */}
      {diver.notHere ? (
        <Badge tone="neutral" wraps className="max-w-full">
          {diver.turnedAway ? t("manifest.turnedAwayPill") : t("manifest.notHerePill")}
        </Badge>
      ) : null}
    </>
  );
}

function UnderName({
  t,
  welcomeCue,
  lateAt,
  checkedInAtDesk,
  locale,
  timezone,
}: {
  t: StaffTranslator;
  welcomeCue: TripManifest["divers"][number]["welcomeCue"];
  lateAt: Date | null;
  checkedInAtDesk: boolean;
  locale: string;
  timezone: string;
}) {
  return (
    <>
      {welcomeCue ? (
        <span className="mt-0.5 block text-base text-muted">
          {welcomeCueText(t, welcomeCue, locale)}
        </span>
      ) : null}
      {lateAt ? (
        <span className="mt-0.5 block text-base text-muted">
          {t("manifest.runningLate", { time: formatTime(lateAt, locale, timezone) })}
        </span>
      ) : null}
      {checkedInAtDesk ? (
        <span className="mt-0.5 block text-base text-muted">{t("manifest.checkedInAtDesk")}</span>
      ) : null}
    </>
  );
}
