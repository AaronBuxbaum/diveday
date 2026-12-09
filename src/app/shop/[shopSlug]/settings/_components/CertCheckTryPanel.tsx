import { AGENCY_KEYS } from "@/app/shop/[shopSlug]/divers/[personId]/_components/shared";
import { agencyVerificationPage } from "@/features/certifications/agency-verification";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { AGENCY_CHECKS, type CheckableAgency } from "@/lib/certifications/agency-check";
import { CertCheckReadinessProvider } from "./CertCheckReadiness";
import { CertCheckTry } from "./CertCheckTry";

/** Every agency the extension checks on its own, by key and name: PADI, behind a member sign-in, aside. */
function publicAgencies(t: StaffTranslator) {
  return (Object.keys(AGENCY_CHECKS) as CheckableAgency[])
    .filter((agency) => agencyVerificationPage(agency)?.kind !== "member_sign_in")
    .map((agency) => ({ key: agency, name: t(AGENCY_KEYS[agency]) }));
}

/**
 * **The Card checks row's words** (H-20261008-cert-check-extension), resolved
 * here on the server for the Client Components that ask the extension: the
 * line the row states at rest and the step it asks for, around the row.
 */
export function CertCheckReadinessFrame({
  t,
  padiOn,
  children,
}: {
  t: StaffTranslator;
  padiOn: boolean;
  children: React.ReactNode;
}) {
  return (
    <CertCheckReadinessProvider
      agencies={publicAgencies(t)}
      padiOn={padiOn}
      copy={{
        added: t.raw("settings.main.certCheck.added"),
        notAdded: t("settings.main.certCheck.notAdded"),
        outdated: t.raw("settings.main.certCheck.outdated"),
        readyFor: t.raw("settings.main.certCheck.readyFor"),
        notReady: t("settings.main.certCheck.notReady"),
        padiLine: t.raw("settings.main.certCheck.padiLine"),
        padiStates: {
          signed_in: t("settings.main.certCheck.padiStates.signedIn"),
          signed_out: t("settings.main.certCheck.padiStates.signedOut"),
          no_tab: t("settings.main.certCheck.padiStates.noTab"),
          no_access: t("settings.main.certCheck.padiStates.noAccess"),
          off: t("settings.main.certCheck.padiStates.off"),
        },
        silent: t("settings.main.certCheck.silent"),
        allowSite: t.raw("settings.certChecks.allowSite"),
        padiSignIn: t("settings.main.certCheck.padiSignIn"),
        padiOpen: t("settings.main.certCheck.padiOpen"),
        updateSteps: t("settings.main.certCheck.updateSteps"),
        install: t("settings.main.certCheck.install"),
      }}
    >
      {children}
    </CertCheckReadinessProvider>
  );
}

/**
 * The steps behind the line, inside the row's Details: sample lookups only,
 * run in this browser, and one tap to send what they came to.
 */
export function CertCheckTryPanel({ t, padiOn }: { t: StaffTranslator; padiOn: boolean }) {
  return (
    <CertCheckTry
      agencies={publicAgencies(t)}
      padiOn={padiOn}
      copy={{
        run: t("settings.certChecks.run"),
        running: t("settings.certChecks.running"),
        samples: t("settings.certChecks.samples"),
        padi: t("settings.certChecks.padi"),
        passed: t("settings.certChecks.passed"),
        failed: t("settings.certChecks.failed"),
        notListed: t("settings.certChecks.notListed"),
        signedIn: t("settings.certChecks.signedIn"),
        signedOut: t("settings.certChecks.signedOut"),
        noTab: t("settings.certChecks.noTab"),
        noAnswer: t("settings.certChecks.noAnswer"),
        noAccess: t("settings.certChecks.noAccess"),
        allowSite: t.raw("settings.certChecks.allowSite"),
        failedNext: t("settings.certChecks.failedNext"),
        padiOff: t("shared.padiChecksOff"),
        send: t("settings.certChecks.send"),
        sending: t("words.busy.sending"),
        sent: t("settings.certChecks.sent"),
        sendFailed: t("settings.certChecks.sendFailed"),
      }}
    />
  );
}
