import { SectionCard } from "@/components/ui/card";
import type { AppDb } from "@/db/client";
import { getDiverPhotoState } from "@/features/people/person-photo";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import type { DiverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { saveOwnPhotoAction } from "../person-photo-actions";
import { OwnPhotoControl } from "./OwnPhotoControl";

/** Only delivered, confirmed links get a control for this person's photo. */
export async function OwnPhoto({
  db,
  token,
  delivered,
  identityHeld,
  locale,
  timezone,
  t,
}: {
  db: AppDb;
  token: string;
  delivered: boolean;
  identityHeld: boolean;
  locale: DiverLocale;
  timezone: string;
  t: DiverTranslator;
}) {
  if (!delivered || identityHeld) return null;
  const state = await getDiverPhotoState(db, { token });
  if (!state) return null;
  const photoUrl = state.privatePhoto
    ? `/ready/${encodeURIComponent(token)}/photo/${state.privatePhoto.assetId}`
    : null;
  return (
    <SectionCard className="mt-10" padding="lg" title={t("ready.ownPhoto.heading")}>
      <DiverIntlProvider locale={locale} timeZone={timezone} namespaces={["ready.ownPhoto"]}>
        <OwnPhotoControl
          photoUrl={photoUrl}
          hasPhoto={state.hasPhoto}
          action={saveOwnPhotoAction.bind(null, token)}
          rateLimited={t("ready.rateLimited")}
        />
      </DiverIntlProvider>
    </SectionCard>
  );
}
