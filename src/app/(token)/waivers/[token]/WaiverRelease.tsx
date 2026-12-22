import type { DiverTranslator } from "@/i18n/messages";
import type { ReleaseParagraph } from "@/lib/waivers/courtesy-copy";
import { CourtesyCopy } from "./CourtesyCopy";

/**
 * **The release, presented in full.** It reads as a document, not a widget:
 * no card, no box — a quiet titled rule above, the text set at reading size, a
 * closing rule below. The form after it is where the boxes are, so "read this"
 * and "do this" stop looking like the same component. Presenting the full text
 * is part of what typed consent means here: no disclosure, no clamp, no scroll
 * box (ADR 20260827-the-divers-thread).
 */
export function WaiverRelease({
  record,
  paragraphs,
  t,
}: {
  record: { templateTitle: string; templateVersion: number; templateBody: string };
  paragraphs: readonly ReleaseParagraph[];
  t: DiverTranslator;
}) {
  const translated = paragraphs.some(({ courtesy }) => courtesy);
  return (
    <section className="mt-8">
      <p className="border-b border-border pb-3 text-sm font-medium text-muted">
        {t("waiver.templateVersion", {
          title: record.templateTitle,
          version: record.templateVersion,
        })}
      </p>
      {translated ? (
        <p className="mt-4 text-sm font-medium text-muted">{t("waiver.courtesyLabel")}</p>
      ) : null}
      {/* `wrap-anywhere`, not just `whitespace-pre-wrap`. A shop's waiver text
          is pasted in, usually out of a PDF or a word processor, and real
          releases carry runs a line break can't fall inside: a signature rule
          of underscores, a policy URL, a long insurer name. `pre-wrap` alone
          only breaks at whitespace, so one of those lays the page out wider
          than the phone it is being signed on — measured at 455px against a
          390px viewport. `body { overflow-x: clip }` then stops the sideways
          scroll but not the widened layout viewport, which is what shows as
          empty space beside the page. */}
      <div
        data-waiver-template-body
        className="mt-4 wrap-anywhere whitespace-pre-wrap border-b border-border pb-8 text-base leading-7"
      >
        {translated
          ? paragraphs.map(({ position, english, courtesy }) => (
              <div key={position} className="mt-5 first:mt-0">
                <p lang="en">{english}</p>
                {courtesy ? <CourtesyCopy>{courtesy}</CourtesyCopy> : null}
              </div>
            ))
          : record.templateBody}
      </div>
    </section>
  );
}
