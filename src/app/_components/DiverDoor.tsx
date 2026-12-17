import Link from "next/link";
import { ARROW_LINK_CLASS } from "@/components/ui/button";
import { homeDiverDoorEnabled } from "@/features/public-site/home-diver-door";
import type { DiverTranslator } from "@/i18n/messages";
import { FIND_YOUR_BOOKING_PATH } from "@/lib/public-site/public-routes";

/** **The one line for a diver** under the home hero. */
export function DiverDoor({ t }: { t: DiverTranslator }) {
  if (!homeDiverDoorEnabled()) return null;
  return (
    <p className="mt-6 text-sm text-muted">
      {t("marketing.home.diverDoor")}{" "}
      <Link
        href={FIND_YOUR_BOOKING_PATH}
        className={`font-medium text-primary underline-offset-4 hover:underline ${ARROW_LINK_CLASS}`}
      >
        {t("marketing.home.diverDoorLink")}
      </Link>
    </p>
  );
}
