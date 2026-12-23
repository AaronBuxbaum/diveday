"use client";

import { useEffect, useState } from "react";
import { loadOfflineManifest, subscribeOfflineManifestChanges } from "@/features/boarding/offline";
import { fill } from "@/i18n/fill";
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

/**
 * Whether this departure is on this phone, read from the device's store. Green only while current; an
 * expired copy is not a boarding source. Touch devices only.
 */
export function OnThisPhoneChip({
  tripId,
  locale,
  timeZone,
  words,
}: {
  tripId: string;
  locale: string;
  timeZone: string;
  // copy-type-ok: there when the rule was set
  words: { saved: string; stale: string; expired: string; notSaved: string };
}) {
  const [saved, setSaved] = useState<SavedStamp | null | undefined>(undefined);
  const [onPhone, setOnPhone] = useState(false);
  const [now, setNow] = useState(nowDate);

  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (typeof matchMedia !== "function" || !matchMedia("(pointer: coarse)").matches) return;
    setOnPhone(true);
    let current = true;
    const read = () =>
      loadOfflineManifest(tripId)
        .then((copy) => {
          if (!current) return;
          setNow(nowDate());
          setSaved(
            copy ? { savedAt: copy.snapshot.savedAt, expiresAt: copy.snapshot.expiresAt } : null,
          );
        })
        .catch(() => (current ? setSaved(null) : undefined));
    void read();
    const unsubscribe = subscribeOfflineManifestChanges((changed) => {
      if (changed === tripId) void read();
    });
    // A copy ages while the card sits open.
    // effect-ok: over the limit when the rule was set
    const tick = setInterval(() => setNow(nowDate()), MINUTE_MS);
    return () => {
      current = false;
      unsubscribe();
      clearInterval(tick);
    };
  }, [tripId]);

  if (!onPhone || saved === undefined) return null;
  if (!saved) return <span className={`${CHIP_CLASS} ${TONE.missing}`}>{words.notSaved}</span>;

  const savedAt = new Date(saved.savedAt);
  const time = isSameCalendarDay(savedAt, now, timeZone)
    ? formatTime(savedAt, locale, timeZone)
    : formatDateTimeTz(savedAt, locale, timeZone);
  const expired = isOfflineManifestExpired(saved, now);
  const freshness = expired ? "stale" : offlineManifestFreshness(savedAt, now);
  const template = expired ? words.expired : freshness === "stale" ? words.stale : words.saved;
  return <span className={`${CHIP_CLASS} ${TONE[freshness]}`}>{fill(template, { time })}</span>;
}
