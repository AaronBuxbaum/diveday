import Link from "next/link";
import { Eyebrow } from "@/app/_components/Eyebrow";
import { ARROW_LINK_CLASS } from "@/components/ui/button";
import type { DiverTranslator } from "@/i18n/messages";

/** **Why the roll call is by name**, after the practical home journey. */
export function HomeWhyBand({ t }: { t: DiverTranslator }) {
  return (
    <section className="border-b border-border bg-surface">
      <div className="mx-auto w-full max-w-7xl px-6 py-14 lg:py-20">
        <div className="max-w-3xl">
          <Eyebrow as="h2">{t("marketing.home.whyEyebrow")}</Eyebrow>
          <p className="mt-4 text-xl leading-8 text-pretty sm:text-2xl sm:leading-9">
            {t("marketing.home.whyStory")}
          </p>
          <p className="mt-4 text-lg leading-8 text-pretty text-muted">
            {t("marketing.home.whyTie")}
          </p>
          <p className="mt-4">
            <Link
              href="/about"
              className={`inline-flex min-h-11 items-center font-medium text-primary underline-offset-4 hover:underline ${ARROW_LINK_CLASS}`}
            >
              {t("marketing.home.whyLink")}
            </Link>
          </p>
        </div>
      </div>
    </section>
  );
}
