"use client";

import { useTranslations } from "next-intl";
import { type KeyboardEvent, type ReactNode, type RefObject, useRef, useState } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { useDocumentVisible } from "@/components/use-document-visible";
import { useReducedMotion } from "@/components/use-reduced-motion";
import { useWalkClock } from "@/components/walkthrough/use-walk-clock";
import { useWalkFrameInView } from "@/components/walkthrough/use-walk-frame-in-view";
import { useWalkMarks } from "@/components/walkthrough/use-walk-marks";
import type { WalkBeat } from "@/components/walkthrough/walk-list";
import { useWalkPress } from "./useWalkPress";

/**
 * **The homepage's booking, one step at a time.** It wraps the server-rendered list of steps
 * (`STEPS` in `src/app/(marketing)/page.tsx`) and changes nothing about it: with no script, or
 * before this one runs, the reader has the full list.
 */
export function HomeWalkthrough({
  beats,
  children,
}: {
  beats: readonly WalkBeat[];
  children: ReactNode;
}) {
  const t = useTranslations("marketing.home.walk");
  const [index, setIndex] = useState(0);
  const [choice, setChoice] = useState<boolean | null>(null);
  const [held, setHeld] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const sliding = useRef(false);
  const total = beats.length;
  const beat = beats[index] ?? beats[0];

  // Null until the script has run: the controls are for a reader whose script ran.
  const reducedMotion = useReducedMotion();
  const ready = reducedMotion !== null;
  const playing = ready && (choice ?? !reducedMotion);

  useWalkMarks(rootRef, beat);
  const onScreen = useWalkFrameInView(rootRef, beat);
  const tabVisible = useDocumentVisible();
  useWalkClock({
    rootRef,
    fillRef,
    index,
    beat,
    running: playing && onScreen && tabVisible && !held,
    onBeatEnd: () => setIndex((i) => (i + 1) % total),
  });

  const go = (to: number) => setIndex(((to % total) + total) % total);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof HTMLElement && event.target.closest("a")) return;
    if (event.key === "ArrowRight") go(index + 1);
    else if (event.key === "ArrowLeft") go(index - 1);
    else return;
    event.preventDefault();
  };

  const { onPointerDown, onPointerMove, onPointerUp, onPointerEnd } = useWalkPress({
    rootRef,
    sliding,
    index,
    total,
    beats,
    go,
    onHeld: setHeld,
  });

  return (
    // biome-ignore lint/a11y/useSemanticElements: a labelled group is the pattern for a stepper
    <div
      ref={rootRef}
      role="group"
      aria-roledescription="walkthrough"
      aria-label={t("label")}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerEnd}
      onPointerLeave={onPointerEnd}
      className="relative scroll-mt-20 overflow-x-clip"
    >
      {ready ? (
        <>
          <WalkControls
            index={index}
            total={total}
            playing={playing}
            onToggle={() => setChoice(!playing)}
            go={go}
          />
          <p className="sr-only" aria-live={playing ? "off" : "polite"}>
            {beat?.caption}
          </p>
          <WalkBar beats={beats} index={index} fillRef={fillRef} go={go} />
        </>
      ) : null}
      {children}
      {ready ? <p className="mt-4 text-sm text-muted">{t("hint")}</p> : null}
    </div>
  );
}

function WalkControls({
  index,
  total,
  playing,
  onToggle,
  go,
}: {
  index: number;
  total: number;
  playing: boolean;
  onToggle: () => void;
  go: (to: number) => void;
}) {
  const t = useTranslations("marketing.home.walk");
  return (
    <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2" data-walk-controls>
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={playing}
        className="inline-flex min-h-11 items-center rounded-lg border border-border bg-surface px-4 text-sm font-semibold text-foreground"
      >
        {playing ? t("pause") : t("play")}
      </button>
      <button
        type="button"
        onClick={() => go(index - 1)}
        aria-label={t("previous")}
        className="inline-flex size-11 items-center justify-center rounded-lg border border-border bg-surface text-foreground"
      >
        <DiveDayIcon name="chevron-left" className="size-4" />
      </button>
      <button
        type="button"
        onClick={() => go(index + 1)}
        aria-label={t("next")}
        className="inline-flex size-11 items-center justify-center rounded-lg border border-border bg-surface text-foreground"
      >
        <DiveDayIcon name="chevron-right" className="size-4" />
      </button>
      <p className="text-sm text-muted tabular-nums">
        {t("position", { n: String(index + 1), total: String(total) })}
      </p>
    </div>
  );
}

function WalkBar({
  beats,
  index,
  fillRef,
  go,
}: {
  beats: readonly WalkBeat[];
  index: number;
  fillRef: RefObject<HTMLSpanElement | null>;
  go: (to: number) => void;
}) {
  const t = useTranslations("marketing.home.walk");
  return (
    <div className="mt-3 flex gap-1.5">
      {beats.map((b, i) => (
        // Each segment is a door to its step: tall enough to hit, thin to look at.
        <button
          type="button"
          key={`${b.step}-${b.frame}`}
          onClick={() => go(i)}
          aria-label={t("goTo", { n: String(i + 1) })}
          aria-current={i === index ? "step" : undefined}
          className="group flex h-6 flex-1 items-center"
        >
          <span className="block h-1 w-full overflow-hidden rounded-full bg-border transition-[height] group-hover:h-1.5">
            {i < index ? (
              <span className="block size-full bg-primary" />
            ) : i === index ? (
              <span
                key={index}
                ref={fillRef}
                className="block size-full origin-left bg-primary"
                style={{ transform: "scaleX(0)" }}
              />
            ) : null}
          </span>
        </button>
      ))}
    </div>
  );
}
