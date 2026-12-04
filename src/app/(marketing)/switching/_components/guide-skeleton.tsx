import { SkeletonLineBars, type SkeletonLines } from "@/components/ShopPageHeader";
import {
  CONTEXT_PARAGRAPHS_CLASS,
  DIVIDED_ITEM_CLASS,
  DIVIDED_LIST_CLASS,
  GUIDE_BAND_CLASS,
  HERO_BOX_CLASS,
} from "./guide";

/** The note under the hero's doors: two lines on a phone, one from `sm`. Shared copy. */
const HERO_NOTE_LINES: SkeletonLines = { base: 2, sm: 1 };

/**
 * **How far one guide's own words wrap**, for {@link GuideBodySkeleton}: its
 * title, its lede, each "you are here" paragraph, and (the spreadsheet guide's
 * wedge list) each list item's title and detail. Each is a `SkeletonLines`, one
 * count or one below `sm` and one from it, counted on the guide's captures at
 * 390 and 1280. The counts live in `guide-skeleton-lines.ts`.
 */
export type GuideSkeletonLines = {
  title: SkeletonLines;
  lede: SkeletonLines;
  context: SkeletonLines[];
  list?: { title: SkeletonLines; detail: SkeletonLines }[];
};

/**
 * **What a guide paints while its localized body streams** (K-342, K-410):
 * {@link GuideHero} and {@link GuideContext}, in their own boxes (the class
 * constants above are shared with them) and with a bar per line the guide's
 * words wrap to — each bar the line's own height, stacked as a paragraph's line
 * boxes are (`SkeletonLineBars`) — so the page lands where the bars stood.
 *
 * `/switching/[competitor]` used to paint an empty `<main>` here, 0px against a
 * 6,338–13,076px guide, so the footer painted at the top of the screen and the
 * whole page jumped when the body arrived. `/switching/spreadsheet` drew bars,
 * but wrong ones: two headline lines at every width, two lede lines where a
 * phone wraps four, 44px doors that are 48, a note and facts a line short —
 * "Where you are today" landed 264px below its bar at 390.
 *
 * Nothing in it is a link, a button or a form: a fallback holds shape, never
 * interaction (ADR 20260804-instant-navigation's 2026-08-14 amendment).
 */
export function GuideBodySkeleton({ lines }: { lines: GuideSkeletonLines }) {
  const bar = "rounded bg-surface-sunken";
  const door = "h-12 w-full rounded-lg bg-surface-sunken";
  return (
    <main className="flex-1 animate-pulse">
      <section className="border-b border-border">
        <div className={HERO_BOX_CLASS}>
          {/* The back link's 20px line, then the eyebrow's. */}
          <div className={`h-5 w-40 ${bar}`} />
          <div className={`mt-6 h-5 w-52 ${bar}`} />
          {/* `DISPLAY_TITLE_CLASS`'s 40px lines, `sm:text-5xl`'s 48. */}
          <div className="mt-4">
            <SkeletonLineBars lines={lines.title} height="h-10 sm:h-12" width="w-full max-w-xl" />
          </div>
          <div className="mt-6">
            <SkeletonLineBars lines={lines.lede} height="h-8" width="w-full max-w-2xl" />
          </div>
          {/* The demo and set-up doors: md buttons, 48px, stacked below sm. */}
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <div className={`${door} sm:w-40`} />
            <div className={`${door} sm:w-28`} />
          </div>
          <div className="mt-3">
            <SkeletonLineBars lines={1} height="h-5" width="w-full max-w-md" />
          </div>
          <div className="mt-2">
            <SkeletonLineBars lines={{ base: 3, sm: 1 }} height="h-5" width="w-full max-w-2xl" />
          </div>
          <div className="mt-3">
            <SkeletonLineBars lines={HERO_NOTE_LINES} height="h-5" width="w-full max-w-md" />
          </div>
        </div>
      </section>

      <div aria-hidden className="mx-auto max-w-4xl px-6 py-6">
        <div className={`h-12 w-full ${bar}`} />
      </div>
      <section aria-hidden className="border-b border-border bg-surface">
        <div className={GUIDE_BAND_CLASS}>
          <div className={`h-5 w-52 ${bar}`} />
          <div className="mt-3">
            <SkeletonLineBars
              lines={{ base: 3, sm: 2 }}
              height="h-9 sm:h-10"
              width="w-full max-w-2xl"
            />
          </div>
          <div className="mt-5">
            <SkeletonLineBars lines={{ base: 4, sm: 2 }} height="h-8" width="w-full max-w-2xl" />
          </div>
          <div className="mt-8 grid items-start gap-8 md:grid-cols-[1.2fr_1fr]">
            <div className={`h-[28rem] ${bar}`} />
            <div className="space-y-6">
              <div className={`h-36 ${bar}`} />
              <div className={`h-36 ${bar}`} />
            </div>
          </div>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <div className={`${door} sm:w-40`} />
            <div className={`${door} sm:w-28`} />
          </div>
        </div>
      </section>

      <section className="border-b border-border">
        <div className={GUIDE_BAND_CLASS}>
          <div className={`h-5 w-44 ${bar}`} />
          <div className={CONTEXT_PARAGRAPHS_CLASS}>
            {lines.context.map((paragraph, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: bars, not records — the paragraph's place is the only identity a placeholder has
              <div key={index}>
                <SkeletonLineBars lines={paragraph} height="h-8" width="w-full" />
              </div>
            ))}
          </div>
          {lines.list ? (
            <div className={DIVIDED_LIST_CLASS}>
              {lines.list.map((item, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: as above
                <div key={index} className={DIVIDED_ITEM_CLASS}>
                  <div>
                    <SkeletonLineBars lines={item.title} height="h-6" width="w-40 max-w-full" />
                  </div>
                  <div className="mt-1.5">
                    <SkeletonLineBars lines={item.detail} height="h-6" width="w-full max-w-sm" />
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}
