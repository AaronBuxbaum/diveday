"use client";

import { useEffect, useState } from "react";
import { fill } from "@/i18n/fill";
import { formatTime } from "@/lib/format";
import { loadOfflineManifest, subscribeOfflineManifestChanges } from "@/lib/offline-manifest-store";

/**
 * **Whether this departure is on this phone** (mobile-dock-06): "On this
 * phone · 7:42", or in warning ink "Not on this phone yet", read from the
 * device's own store so it says what the phone will actually open at sea.
 * Shown on Today's departure cards and the Deck's home.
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
  /** `saved` carries `{time}`. */
  words: { saved: string; notSaved: string };
}) {
  const [savedAt, setSavedAt] = useState<string | null | undefined>(undefined);
  const [onPhone, setOnPhone] = useState(false);

  useEffect(() => {
    if (typeof matchMedia !== "function" || !matchMedia("(pointer: coarse)").matches) return;
    setOnPhone(true);
    let current = true;
    const read = () =>
      loadOfflineManifest(tripId)
        .then((saved) => (current ? setSavedAt(saved?.snapshot.savedAt ?? null) : undefined))
        .catch(() => (current ? setSavedAt(null) : undefined));
    void read();
    const unsubscribe = subscribeOfflineManifestChanges((changed) => {
      if (changed === tripId) void read();
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [tripId]);

  if (!onPhone || savedAt === undefined) return null;
  return savedAt ? (
    <span className="inline-flex items-center rounded-full border border-success/30 bg-success-tint px-2.5 py-0.5 text-sm font-semibold text-success-strong">
      {fill(words.saved, { time: formatTime(new Date(savedAt), locale, timeZone) })}
    </span>
  ) : (
    <span className="inline-flex items-center rounded-full border border-warning/40 bg-warning-tint px-2.5 py-0.5 text-sm font-semibold text-warning-strong">
      {words.notSaved}
    </span>
  );
}
