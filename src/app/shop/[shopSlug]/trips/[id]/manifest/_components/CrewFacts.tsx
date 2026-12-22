import type { StaffTranslator } from "@/i18n/staff-messages";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { EmergencyTextLink } from "./EmergencyTextLink";
import type { EmergencyTextFacts } from "./emergency-text";

/** Who to call for one crew member: the same fact, in the same words, as a diver's emergency contact. */
export function CrewFacts({
  member,
  textDraft,
  t,
}: {
  member: TripManifest["crew"][number];
  /** "Draft a text" under the contact, on the screen only. */
  textDraft?: EmergencyTextFacts;
  t: StaffTranslator;
}) {
  const { emergencyContactName: name, emergencyContactPhone: phone } = member;
  return (
    <p className="text-base">
      <span className="font-bold">{t("manifest.emergencyContactLabel")}</span>
      <span className="mt-0.5 block text-muted">
        {name && phone ? (
          <>
            {name} ·{" "}
            {/* Never broken across lines — a number a crew member reads aloud
                in an emergency is the last string on this page that should be
                reassembled by eye. Same rule, same reason, as a diver's. */}
            <span className="whitespace-nowrap">{phone}</span>
            {textDraft ? (
              <span className="block">
                <EmergencyTextLink
                  facts={textDraft}
                  personName={member.fullName}
                  phone={phone}
                  t={t}
                />
              </span>
            ) : null}
          </>
        ) : (
          // Said in words rather than left blank.
          t("manifest.notOnFile")
        )}
      </span>
    </p>
  );
}
