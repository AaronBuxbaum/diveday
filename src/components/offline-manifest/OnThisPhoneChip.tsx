"use client";

import { useEffect, useState } from "react";
import { fill } from "@/i18n/fill";
import {
  loadOfflineManifest,
  subscribeOfflineManifestChanges,
} from "@/lib/boarding/offline-manifest-store";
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
 * **Whether this departure is on this phone** (mobile-dock-06): "On this
 * phone · 7:42", or in warning ink "Not on this phone yet", read from the
 * device's own store so it says what the phone will actually open at sea.
 * Shown on Today's departure cards and the Deck's home.
 *
 * Green only while the copy is current: it takes the saved copy's own
 * freshness tone, says "Old copy" once stale and "Expired" once past its
 * expiry (a record the store keeps only for an unsent roll-call mark is not a
 * boarding source). A copy saved on another day names its date and zone.
 *
 * Only on a touch device: a desk computer never goes to sea, and the chip
 * there would be noise. Nothing until the store has answered.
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
  /** `saved`, `stale` and `expired` carry `{time}`. */
  words: { saved: string; stale: string; expired: string; notSaved: string };
}) {
  const [saved, setSaved] = useState<SavedStamp | null | undefined>(undefined);
  const [onPhone, setOnPhone] = useState(false);
  const [now, setNow] = useState(nowDate);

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
    // A copy ages while the card sits open; re-read the clock each minute.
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
