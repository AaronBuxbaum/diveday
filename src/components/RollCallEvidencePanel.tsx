import type { ReactNode } from "react";
import type { OfflineManifestTranslator } from "@/i18n/offline-manifest-messages";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { DangerDisclosure } from "./ui/disclosure";

/** Original statements are displayed together before crew resolve the named evidence. */
export function RollCallEvidencePanel({
  context,
  checkpoint,
  personName,
  t,
  locale,
  timeZone,
  children,
}: {
  context: RollCallCausalContext;
  checkpoint: RollCallCheckpoint;
  personName: string;
  t: OfflineManifestTranslator;
  locale: string;
  timeZone: string;
  children: ReactNode;
}) {
  if (!context.conflict) return null;
  const format = cachedFormatter("dateTime", Intl.DateTimeFormat, locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone,
  });
  // The first statement is the one that leaves this person at risk. ID order
  // breaks ties without implying that a device clock establishes causality.
  const atRisk = checkpoint === "departure" ? "boarded" : "not_boarded";
  const priority = (status: (typeof context.evidence)[number]["status"]) =>
    status === atRisk ? 0 : status === "cleared" ? 1 : 2;
  const evidence = context.evidence.toSorted((a, b) => {
    return priority(a.status) - priority(b.status) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  const statuses = {
    boarded: "manifest.conflicts.aboard",
    not_boarded:
      checkpoint === "departure" ? "manifest.conflicts.ashore" : "manifest.conflicts.missing",
    cleared: "manifest.conflicts.cleared",
  } as const;
  return (
    <DangerDisclosure
      open
      className="my-4"
      summary={t("manifest.conflicts.heading", { name: personName })}
    >
      {context.orderingUnknown ? <p>{t("manifest.conflicts.unknownOrder")}</p> : null}
      {context.unknownMeetingDay ? <p>{t("manifest.conflicts.unknownDay")}</p> : null}
      <ul className="my-3 space-y-2">
        {evidence.map((item) => (
          <li key={item.id}>
            <p className="font-medium">{t(statuses[item.status])}</p>
            <p>
              {item.recordedByName}{" "}
              <time dateTime={item.occurredAt}>{format.format(new Date(item.occurredAt))}</time>
            </p>
            {item.note ? <p>{item.note}</p> : null}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-3">{children}</div>
    </DangerDisclosure>
  );
}
