"use client";

import { type ReactNode, useState, useTransition } from "react";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { useHydrated } from "@/components/use-hydrated";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { ConfirmProposalsResult } from "../proposal-actions";

/** A proposal names a suggested unit but reserves nothing; Change reveals its picker. */
export function ProposedUnit({
  unit,
  children,
}: {
  /** The proposed unit's line, or undefined when nothing is proposed (the row is muted). */
  unit: string | undefined;
  children: ReactNode;
}) {
  const [changing, setChanging] = useState(false);
  const t = useStaffTranslations();
  // Keep client-only controls inert until hydration completes.
  const hydrated = useHydrated();

  if (changing) return <>{children}</>;

  return (
    <div data-hydrated={hydrated ? "true" : undefined}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          className={`min-w-0 flex-1 basis-20 break-words ${unit === undefined ? "text-muted" : "font-medium"}`}
        >
          {unit === undefined
            ? t("gear.prep.proposal.none")
            : t("gear.prep.proposal.unit", { unit })}
        </span>
        <TapButton
          onClick={() => setChanging(true)}
          className={buttonClass({
            variant: "ghost",
            size: "sm",
            flush: true,
            className: "min-w-12 max-w-full whitespace-normal break-words",
          })}
        >
          {t(unit === undefined ? "gear.prep.proposal.pick" : "gear.prep.proposal.change")}
        </TapButton>
      </div>
    </div>
  );
}

/** Confirm all visible proposals together; refused picks remain open for staff. */
export function ConfirmProposals({
  tripId,
  picks,
  confirm,
  count,
  className = "",
}: {
  tripId: string;
  picks: { bookingId: string; gearItemId: string }[];
  confirm: (input: {
    tripId: string;
    picks: { bookingId: string; gearItemId: string }[];
  }) => Promise<ConfirmProposalsResult>;
  count: number;
  /** Placement from the section's header row. */
  className?: string;
}) {
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const hydrated = useHydrated();
  const t = useStaffTranslations();
  return (
    <div
      className={`flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 ${className}`}
      data-hydrated={hydrated ? "true" : undefined}
    >
      <TapButton
        disabled={isPending}
        onClick={() => {
          setMessage(null);
          startTransition(async () => {
            const result = await confirm({ tripId, picks });
            if (!result.ok) setMessage(t("gear.prep.notice.assignFailed"));
            else if (result.refused > 0) setMessage(t("gear.prep.proposal.someRefused"));
          });
        }}
        className={buttonClass({ className: "max-w-full whitespace-normal break-words" })}
      >
        {isPending ? t("gear.prep.assigning") : t("gear.prep.proposal.assignAll", { count })}
      </TapButton>
      {message ? <ErrorToast message={message} tone="warning" /> : null}
    </div>
  );
}
