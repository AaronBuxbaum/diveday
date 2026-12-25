"use client";

import { useState } from "react";
import {
  RescheduleHold,
  type RescheduleNoticeSnapshot,
} from "@/app/shop/[shopSlug]/_components/RescheduleHold";
import { FlashParams } from "@/components/FlashParams";
import { ShopNotice } from "@/components/ui/outcome";
import { noticeRole } from "@/components/ui/tone";
import { BOARD_RESULT_PARAMS } from "./board-search-params";

type BoardNotice = { tone: "success" | "danger" | "warning"; message: string };
type GearNotice = { id: string; message: string };

/** Keeps action-result copy on this visit, then removes replayable result values from the URL. */
export function ScheduleBoardNoticeView({
  notice,
  initialNotice,
  gearMessage,
  resultId,
  resultKey,
}: {
  notice: BoardNotice | undefined;
  initialNotice: RescheduleNoticeSnapshot | null;
  gearMessage: string | undefined;
  resultId: string | undefined;
  /** Action-result identity, including the unique signed token for a move. */
  resultKey?: string;
}) {
  const gearNotice = gearMessage && resultId ? { id: resultId, message: gearMessage } : null;
  const [gearNotices, setGearNotices] = useState<GearNotice[]>(gearNotice ? [gearNotice] : []);
  if (gearNotice && !gearNotices.some(({ id }) => id === gearNotice.id)) {
    setGearNotices([...gearNotices, gearNotice]);
  }
  const [activeNotice, setActiveNotice] = useState(initialNotice);
  if (initialNotice && initialNotice !== activeNotice) setActiveNotice(initialNotice);
  const consumedParams = resultKey ? (
    <FlashParams key={resultKey} params={BOARD_RESULT_PARAMS} keepOnRefresh />
  ) : null;

  const hasGearWarning = gearNotices.length > 0;
  const tone = hasGearWarning
    ? "warning"
    : (notice?.tone ?? (activeNotice ? "success" : undefined));
  if (
    !tone ||
    (!notice && !hasGearWarning && !activeNotice) ||
    (gearMessage && !hasGearWarning && !activeNotice)
  )
    return consumedParams;

  return (
    <>
      {consumedParams}
      <ShopNotice
        tone={tone}
        role={noticeRole(tone)}
        className="mb-6"
        persistent={activeNotice !== null}
        occurrenceKey={resultId}
      >
        {gearMessage ? (
          hasGearWarning ? (
            <div className="space-y-1">
              {gearNotices.map((entry) => (
                <p key={entry.id}>{entry.message}</p>
              ))}
            </div>
          ) : null
        ) : (
          notice?.message
        )}
        {activeNotice ? (
          <div className="mt-2">
            <RescheduleHold key={activeNotice.ticket.id} initialNotice={activeNotice} />
          </div>
        ) : null}
      </ShopNotice>
    </>
  );
}
