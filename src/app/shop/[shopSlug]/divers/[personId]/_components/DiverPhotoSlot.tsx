import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { savePersonPhotoAction } from "../photo-actions";
import { DiverPhotoControl } from "./DiverPhotoControl";

const PHOTO_WORDS = [
  "divers.header.photoAdd",
  "divers.header.photoChange",
  "divers.header.photoSaved",
  "divers.header.photoError",
  "shared.imageInput.wrongTypeSuffix",
  "shared.imageInput.tooBigSuffix",
] as const;

/** The diver page's photo control, wired to its action. */
export function DiverPhotoSlot({
  personId,
  name,
  photoPath,
  locale,
  timeZone,
}: {
  personId: string;
  name: string;
  photoPath: string | null;
  locale: string;
  timeZone: string;
}) {
  return (
    <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={PHOTO_WORDS}>
      <DiverPhotoControl
        name={name}
        photoPath={photoPath}
        action={savePersonPhotoAction.bind(null, personId)}
      />
    </StaffIntlProvider>
  );
}
