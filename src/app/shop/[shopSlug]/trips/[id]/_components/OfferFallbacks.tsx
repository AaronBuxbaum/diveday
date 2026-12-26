"use client";

import { proseLinkClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { OfferFallback } from "./offer-fallback";

/** The last message put on the clipboard, and whether it got there. */
export type CopiedOffer = { interestId: string; ok: boolean };

/** Everyone the shop's mail could not reach, each with the message to send them by hand. */
export function OfferFallbacks({
  fallbacks,
  copied,
  onCopy,
}: {
  fallbacks: readonly OfferFallback[];
  copied: CopiedOffer | null;
  onCopy: (fallback: OfferFallback) => void;
}) {
  const t = useStaffTranslations();
  if (fallbacks.length === 0) return null;
  return (
    <div className="text-xs text-muted">
      <p>{t("trips.whoWantsIn.couldntSend")}</p>
      <ul className="mt-1 space-y-1">
        {fallbacks.map((fallback) => {
          const { interestId, name } = fallback.interest;
          return (
            <li key={interestId}>
              {fallback.mailto ? (
                <a href={fallback.mailto} className={proseLinkClass}>
                  {t("trips.whoWantsIn.writeTo", { name })}
                </a>
              ) : (
                <TapButton onClick={() => onCopy(fallback)} className={proseLinkClass}>
                  {copied?.interestId !== interestId
                    ? t("trips.whoWantsIn.copyFor", { name })
                    : copied.ok
                      ? t("words.did.copied")
                      : t("trips.whoWantsIn.copyFailed")}
                </TapButton>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
