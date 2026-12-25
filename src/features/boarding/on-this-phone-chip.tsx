"use client";

import { useCallback, useState, useSyncExternalStore } from "react";
import { useInterval } from "@/components/use-interval";
import { useLatestRead } from "@/components/use-latest-read";
import { loadOfflineManifest, subscribeOfflineManifestChanges } from "@/features/boarding/offline";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  isOfflineManifestExpired,
  type OfflineManifestFreshness,
  type OfflineManifestSnapshot,
  offlineManifestFreshness,
} from "@/lib/boarding/offline-manifests";
import { MINUTE_MS, nowDate } from "@/lib/time/clock";
import { formatDateTimeTz, formatTime, isSameCalendarDay } from "@/lib/time/format";

type SavedStamp = Pick<OfflineManifestSnapshot, "savedAt" | "expiresAt">;

const CHIP_CLASS =
  "inline-flex items-center rounded-full border px-2.5 py-0.5 text-sm font-semibold";

const TONE: Record<OfflineManifestFreshness | "missing", string> = {
  current: "border-success/30 bg-success-tint text-success-strong",
  aging: "border-warning/40 bg-warning-tint text-warning-strong",
  stale: "border-danger/30 bg-danger-tint text-danger",
  missing: "border-warning/40 bg-warning-tint text-warning-strong",
};

const subscribeNever = () => () => {};
const isTouchDevice = () =>
  typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

/**
 * Whether this departure is on this phone, read from the device's store. Green only while current; an
 * expired copy is not a boarding source. Touch devices only.
 */
export function OnThisPhoneChip({
  tripId,
  locale,
  timeZone,
  t,
}: {
  tripId: string;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  const [saved, setSaved] = useState<SavedStamp | null | undefined>(undefined);
  const [now, setNow] = useState(nowDate);
  const onPhone = useSyncExternalStore(subscribeNever, isTouchDevice, isTouchDevice);

  const read = useCallback(
    (overtaken: AbortSignal) => {
      void loadOfflineManifest(tripId)
        .catch(() => null)
        .then((copy) => {
          if (overtaken.aborted) return;
          setNow(nowDate());
          setSaved(
            copy ? { savedAt: copy.snapshot.savedAt, expiresAt: copy.snapshot.expiresAt } : null,
          );
        });
    },
    [tripId],
  );
  const subscribe = useCallback(
    (again: () => void) =>
      subscribeOfflineManifestChanges((changed) => {
        if (changed === tripId) again();
      }),
    [tripId],
  );
  useLatestRead(onPhone ? read : null, subscribe);
  // A copy ages while the card sits open.
  useInterval(() => setNow(nowDate()), onPhone ? MINUTE_MS : null);

  if (!onPhone || saved === undefined) return null;
  if (!saved)
    return (
      <span className={`${CHIP_CLASS} ${TONE.missing}`}>
        {t("shared.offlineManifest.onThisPhone.notSaved")}
      </span>
    );

  const savedAt = new Date(saved.savedAt);
  const time = isSameCalendarDay(savedAt, now, timeZone)
    ? formatTime(savedAt, locale, timeZone)
    : formatDateTimeTz(savedAt, locale, timeZone);
  const expired = isOfflineManifestExpired(saved, now);
  const freshness = expired ? "stale" : offlineManifestFreshness(savedAt, now);
  const wording = expired ? "expired" : freshness === "stale" ? "stale" : "saved";
  return (
    <span className={`${CHIP_CLASS} ${TONE[freshness]}`}>
      {t(`shared.offlineManifest.onThisPhone.${wording}`, { time })}
    </span>
  );
}
