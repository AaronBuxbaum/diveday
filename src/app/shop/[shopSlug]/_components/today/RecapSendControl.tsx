"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { useInterval } from "@/components/use-interval";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MINUTE_MS } from "@/lib/time/clock";

function remainingLabel(remainingMs: number, lessThanMinute: string): string {
  const minutes = Math.ceil(Math.max(0, remainingMs) / MINUTE_MS);
  if (minutes === 0) return lessThanMinute;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${minutes}m`;
  return `${hours}h ${String(rest).padStart(2, "0")}m`;
}

const STATUS_KEYS = {
  noScheduledReturn: "closeout.recap.noScheduledReturn",
  failed: "closeout.recap.failed",
  paused: "closeout.recap.paused",
  due: "closeout.recap.due",
  waiting: "closeout.recap.waiting",
} as const satisfies Record<string, StaffMessageKey>;

function recapSendStatus({
  remainingMs,
  paused,
  failed,
}: {
  remainingMs: number | null;
  paused: boolean;
  failed: boolean;
}): keyof typeof STATUS_KEYS {
  if (remainingMs === null) return "noScheduledReturn";
  if (failed) return "failed";
  if (paused) return "paused";
  return remainingMs <= 0 ? "due" : "waiting";
}

export function RecapSendControl({
  sendAction,
  togglePauseAction,
  tripId,
  autoSendAt,
  paused,
  failed,
  nowMs,
  autoSendAtLabel,
}: {
  sendAction: (formData: FormData) => void;
  togglePauseAction: (formData: FormData) => void;
  tripId: string;
  autoSendAt: string | null;
  paused: boolean;
  failed?: boolean;
  /** Server-rendered start time keeps the first client render deterministic. */
  nowMs: number;
  /** The exact scheduled instant shown when staff hover the live duration. */
  autoSendAtLabel?: string;
}) {
  const t = useStaffTranslations();
  const dueAtMs = autoSendAt ? Date.parse(autoSendAt) : null;
  const [currentMs, setCurrentMs] = useState(nowMs);
  const remainingMs = dueAtMs !== null ? dueAtMs - currentMs : null;

  useInterval(() => setCurrentMs(Date.now()), 30_000);

  const status = recapSendStatus({ remainingMs, paused, failed: failed ?? false });
  const [beforeTime, afterTime = ""] =
    status === "waiting"
      ? t(STATUS_KEYS.waiting, { remaining: "{remaining}" }).split("{remaining}")
      : [];

  const canTogglePause = autoSendAt !== null;

  return (
    <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p
        aria-live="polite"
        className={`text-sm ${status === "failed" ? "font-medium text-danger" : "text-muted"}`}
      >
        {status === "waiting" && remainingMs !== null ? (
          <>
            {beforeTime}
            <span title={autoSendAtLabel} className="whitespace-nowrap">
              {remainingLabel(remainingMs, t("closeout.recap.lessThanMinute"))}
            </span>
            {afterTime}
          </>
        ) : (
          t(STATUS_KEYS[status])
        )}
      </p>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {canTogglePause && (
          <form action={togglePauseAction}>
            <input type="hidden" name="tripId" value={tripId} />
            <input type="hidden" name="paused" value={paused ? "false" : "true"} />
            <SubmitButton
              pendingLabel={paused ? t("closeout.recap.unpausing") : t("closeout.recap.pausing")}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              {paused ? t("closeout.recap.unpause") : t("closeout.recap.pause")}
            </SubmitButton>
          </form>
        )}
        <form action={sendAction}>
          <input type="hidden" name="tripId" value={tripId} />
          <SubmitButton
            pendingLabel={t("closeout.recap.sending")}
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            {t("closeout.recap.send")}
          </SubmitButton>
        </form>
      </div>
    </div>
  );
}
