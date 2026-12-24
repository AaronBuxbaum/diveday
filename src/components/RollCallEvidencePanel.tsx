import type { ReactNode } from "react";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { DangerDisclosure } from "./ui/disclosure";

export type RollCallEvidenceCopy = {
  // copy-type-ok: there when the rule was set
  heading: string;
  // copy-type-ok: there when the rule was set
  unknownOrder: string;
  // copy-type-ok: there when the rule was set
  unknownDay: string;
  statuses: Record<"boarded" | "not_boarded" | "cleared", string>;
};

/** Original statements are displayed together before crew resolve the named evidence. */
export function RollCallEvidencePanel({
  context,
  checkpoint,
  copy,
  locale,
  timeZone,
  children,
}: {
  context: RollCallCausalContext;
  checkpoint: RollCallCheckpoint;
  copy: RollCallEvidenceCopy;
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
  return (
    <DangerDisclosure open className="my-4" summary={copy.heading}>
      {context.orderingUnknown ? <p>{copy.unknownOrder}</p> : null}
      {context.unknownMeetingDay ? <p>{copy.unknownDay}</p> : null}
      <ul className="my-3 space-y-2">
        {evidence.map((item) => (
          <li key={item.id}>
            <p className="font-medium">{copy.statuses[item.status]}</p>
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
