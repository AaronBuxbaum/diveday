"use client";

import { useTranslations } from "next-intl";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { useKeptReadyCopy } from "@/components/use-ready-page-copy";

/**
 * Keeps this page's snapshot on the diver's phone for the marina with no
 * signal (`src/worker/ready-page-cache.ts`), and says so once it is kept. What
 * the phone shows offline is not this page but a read-only snapshot of where to
 * go and when, built by the server (`/ready/<token>/offline`) and dated in its
 * own banner; this component draws nothing into it.
 *
 * **The copy is kept on any browser that opens the link**, a
 * hotel PC or a shop tablet as well as the diver's phone, so once one is kept
 * the page says so and offers "Remove saved copy" (`forgetReadyPageCopy`).
 * **Never offline** (domain review 2, blocking): a page still open when the
 * signal drops would delete the diver's only copy, with no way to keep it
 * again, on one wet tap. Removal is for a device you are on with signal, and
 * the snapshot itself has no such button.
 */
export function ReadyOfflineCopy() {
  const t = useTranslations("ready.keptCopy");
  const { copy, online, remove } = useKeptReadyCopy();
  return copy === "kept" && online ? (
    <p className="mt-2 text-sm text-muted">
      {`${t("saved")} `}
      <TapButton
        onClick={remove}
        className={buttonClass({ variant: "link", size: "sm", flush: true })}
      >
        {t("remove")}
      </TapButton>
    </p>
  ) : copy === "removed" ? (
    <p role="status" className="mt-2 text-sm text-muted">
      {t("removed")}
    </p>
  ) : copy === "removeFailed" ? (
    <p role="status" className="mt-2 text-sm text-warning-strong">
      {t("removeFailed")}
    </p>
  ) : null;
}
