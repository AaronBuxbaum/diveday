"use client";

import { useState } from "react";
import { sendCertCheckTryReportAction } from "@/app/actions/agency-check-report";
import { callAction } from "@/components/call-action";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import {
  requestDryRun,
  requestExtensionHello,
  requestPadiSession,
  useCertCheckExtensionPresence,
} from "@/components/useCertCheckExtension";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import {
  dryRunPassed,
  type ExtensionDryRun,
  type ExtensionHello,
  MIN_EXTENSION_VERSION,
  type PadiSession,
} from "@/lib/certifications/cert-check-extension";
import { nowDate } from "@/lib/time/clock";

/** What one sample lookup came to: run, not in this copy, or not sent because the extension did not answer. */
type SampleOutcome = { run: ExtensionDryRun } | { notListed: true } | { noAnswer: true };

type Session = {
  hello: ExtensionHello | null;
  samples: Record<string, SampleOutcome>;
  padi: PadiSession | null;
  /** When it ran, and in what browser: the report's own facts, fixed when it ran. */
  at: Date;
  browser: string;
};

/**
 * What "Send to DiveDay" sends: versions, each step's outcome, the browser. Never a diver, a
 * staffer or the shop: the sample diver is made up, and nothing was looked up with any agency.
 */
function certCheckTryReport(session: Session, installed: string | null): string {
  const samples = Object.fromEntries(
    Object.entries(session.samples).map(([agency, outcome]) => [
      agency,
      "notListed" in outcome
        ? { result: "not_listed" }
        : "noAnswer" in outcome
          ? { result: "no_answer" }
          : outcome.run.ok
            ? {
                result: dryRunPassed(outcome.run) ? "passed" : "failed",
                filled: outcome.run.filled,
                typed: outcome.run.typed,
                submitted: outcome.run.submitted,
                hostAccess: outcome.run.hostAccess,
                missing: outcome.run.missing,
              }
            : { result: "failed", reason: outcome.run.reason },
    ]),
  );
  return JSON.stringify({
    report: "diveday-cert-check-try",
    at: session.at.toISOString(),
    extension: session.hello?.version ?? installed,
    minimum: MIN_EXTENSION_VERSION,
    agencies: session.hello?.agencies ?? null,
    elearning: session.hello?.elearning ?? null,
    samples,
    padi: session.padi ?? "no_answer",
    browser: session.browser,
  });
}

function Step({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <li className="py-4">
      <h2 className="text-base font-semibold">{heading}</h2>
      <div className="mt-2 text-sm">{children}</div>
    </li>
  );
}

/**
 * **The steps behind the Card checks line**, under its Details: the
 * extension's own steps, run in this browser against nothing real. Each
 * agency's sample page (which the extension carries) is found, typed into and
 * sent by the real filler, with a made-up diver, and goes nowhere; an open
 * PADI Pros' Site tab is read only for whether it is signed in. Each sample
 * also says whether Chrome lets the extension on that agency's own site. A
 * failed step says what to do next, and one tap sends what the steps came to
 * to DiveDay.
 */
export function CertCheckTry({
  agencies,
  padiOn,
}: {
  /** The agencies with a sample page, by key, with their names. PADI has none. */
  agencies: readonly { key: string; name: string }[];
  /** This shop's "PADI checks (beta)" switch (H-20261014-padi-divechek). */
  padiOn: boolean;
}) {
  const t = useStaffTranslations();
  const presence = useCertCheckExtensionPresence();
  const [running, setRunning] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [sent, setSent] = useState<"sending" | "sent" | "failed" | null>(null);
  const installed = presence.state === "absent" ? null : presence.version;

  async function run() {
    setRunning(true);
    setSession(null);
    setSent(null);
    const hello = await requestExtensionHello();
    const samples: Record<string, SampleOutcome> = {};
    // No answer to hello: nothing else would be answered either, so nothing more is sent.
    for (const agency of agencies) {
      samples[agency.key] = !hello
        ? { noAnswer: true }
        : !hello.agencies.includes(agency.key)
          ? { notListed: true }
          : { run: await requestDryRun(agency.key) };
    }
    const padi = hello ? await requestPadiSession() : null;
    setSession({ hello, samples, padi, at: nowDate(), browser: navigator.userAgent });
    setRunning(false);
  }

  async function send(current: Session) {
    setSent("sending");
    const call = await callAction(() =>
      sendCertCheckTryReportAction(certCheckTryReport(current, installed)),
    );
    setSent(call.ok && call.value.ok ? "sent" : "failed");
  }

  const badge = (tone: BadgeTone, text: string) => <Badge tone={tone}>{text}</Badge>;
  const padiText: Record<PadiSession, string> = {
    signed_in: t("settings.certChecks.signedIn"),
    signed_out: t("settings.certChecks.signedOut"),
    no_tab: t("settings.certChecks.noTab"),
    no_access: t("settings.certChecks.noAccess"),
  };
  const next = (text: string) => <p className="basis-full text-muted">{text}</p>;

  return (
    <div>
      <TapButton
        onClick={run}
        disabled={running || presence.state !== "current"}
        aria-busy={running}
        className={buttonClass({ variant: "secondary" })}
      >
        {running ? t("settings.certChecks.running") : t("settings.certChecks.run")}
      </TapButton>
      <ul className="mt-4 divide-y divide-border">
        <Step heading={t("settings.certChecks.samples")}>
          <ul className="space-y-2" aria-label={t("settings.certChecks.samples")}>
            {agencies.map((agency) => {
              const outcome = session?.samples[agency.key];
              return (
                <li key={agency.key} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-16 font-medium">{agency.name}</span>
                  {!outcome ? null : "notListed" in outcome ? (
                    badge("neutral", t("settings.certChecks.notListed"))
                  ) : "noAnswer" in outcome ? (
                    badge("warning", t("settings.certChecks.noAnswer"))
                  ) : dryRunPassed(outcome.run) ? (
                    badge("success", t("settings.certChecks.passed"))
                  ) : (
                    <>
                      {badge("danger", t("settings.certChecks.failed"))}
                      {next(
                        outcome.run.ok && !outcome.run.hostAccess
                          ? t("settings.certChecks.allowSite", { agency: agency.name })
                          : t("settings.certChecks.failedNext"),
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </Step>
        <Step heading={t("settings.certChecks.padi")}>
          {padiOn ? null : <p className="mb-2 text-muted">{t("shared.padiChecksOff")}</p>}
          {session ? (
            session.padi ? (
              <>
                {badge(
                  session.padi === "signed_in"
                    ? "success"
                    : session.padi === "no_access"
                      ? "danger"
                      : "neutral",
                  padiText[session.padi],
                )}
                {session.padi === "no_access"
                  ? next(t("settings.certChecks.allowSite", { agency: "PADI" }))
                  : null}
              </>
            ) : (
              badge("warning", t("settings.certChecks.noAnswer"))
            )
          ) : null}
        </Step>
      </ul>
      {session ? (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
          {sent === "sent" ? (
            <span className="text-success-strong">{t("settings.certChecks.sent")}</span>
          ) : (
            <TapButton
              onClick={() => void send(session)}
              disabled={sent === "sending"}
              aria-busy={sent === "sending"}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {sent === "sending" ? t("words.busy.sending") : t("settings.certChecks.send")}
            </TapButton>
          )}
          {sent === "failed" ? (
            <FormStatus tone="danger">{t("settings.certChecks.sendFailed")}</FormStatus>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
