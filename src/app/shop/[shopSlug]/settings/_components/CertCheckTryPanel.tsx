import { AGENCY_KEYS } from "@/app/shop/[shopSlug]/divers/[personId]/_components/shared";
import { agencyVerificationPage } from "@/features/certifications/agency-verification";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { AGENCY_CHECKS } from "@/lib/certifications/agency-check";
import { keysOf } from "@/lib/platform/typed-record";
import { CertCheckReadinessProvider } from "./CertCheckReadiness";
import { CertCheckTry } from "./CertCheckTry";

/** Every agency the extension checks on its own, by key and name: PADI, behind a member sign-in, aside. */
function publicAgencies(t: StaffTranslator) {
  return keysOf(AGENCY_CHECKS)
    .filter((agency) => agencyVerificationPage(agency)?.kind !== "member_sign_in")
    .map((agency) => ({ key: agency, name: t(AGENCY_KEYS[agency]) }));
}

export function CertCheckReadinessFrame({
  t,
  locale,
  timeZone,
  padiOn,
  children,
}: {
  t: StaffTranslator;
  locale: string;
  timeZone: string;
  padiOn: boolean;
  children: React.ReactNode;
}) {
  return (
    <StaffIntlProvider
      locale={locale}
      timeZone={timeZone}
      namespaces={[
        "settings.main.certCheck",
        "settings.certChecks",
        "shared.padiChecksOff",
        "words.busy.sending",
      ]}
    >
      <CertCheckReadinessProvider agencies={publicAgencies(t)} padiOn={padiOn}>
        {children}
      </CertCheckReadinessProvider>
    </StaffIntlProvider>
  );
}

/**
 * The steps behind the line, inside the row's Details: sample lookups only,
 * run in this browser, and one tap to send what they came to.
 */
export function CertCheckTryPanel({ t, padiOn }: { t: StaffTranslator; padiOn: boolean }) {
  return <CertCheckTry agencies={publicAgencies(t)} padiOn={padiOn} />;
}
