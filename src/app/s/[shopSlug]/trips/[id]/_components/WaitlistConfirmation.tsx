"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { StatusInView } from "@/components/ui/StatusInView";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { embedCalendarPath } from "@/lib/public-site/embed-routes";
import { publicSchedulePath } from "@/lib/public-site/public-routes";

export function WaitlistConfirmation({
  firstName,
  shopSlug,
  embed,
}: {
  firstName: string;
  shopSlug: string;
  embed?: boolean;
}) {
  const t = useTranslations();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // The submitted form (and its focused button) has gone. Give keyboard
    // users a place to continue, unless they have already focused elsewhere.
    // StatusInView owns the minimal reveal after preserved scroll settles.
    if (document.activeElement === document.body) {
      heading.current?.focus({ preventScroll: true });
    }
  }, []);
  return (
    // A wait-list join isn't the earned win the rationed accent is for
    // (design/principles.md #3) — a seat isn't held yet, so this sits on the
    // same sunken material as the full-boat state it came from: a place in
    // line, not a seat on the boat. Only a real confirmed booking gets coral.
    <>
      <section role="status" className="rise-in rounded-panel bg-surface-sunken p-6">
        <h2 ref={heading} tabIndex={-1} className={`${SECTION_TITLE_CLASS} text-balance`}>
          {t("booking.waitlistConfirmedHeading", { name: firstName })}
        </h2>
        <p className="mt-2 text-muted">{t("booking.waitlistConfirmedBody")}</p>
        <Link
          href={embed ? embedCalendarPath(shopSlug) : publicSchedulePath(shopSlug)}
          className="mt-3 inline-flex min-h-11 items-center text-base font-medium text-primary hover:underline"
        >
          {t("common.backToSchedule")}
        </Link>
      </section>
      <StatusInView />
    </>
  );
}
