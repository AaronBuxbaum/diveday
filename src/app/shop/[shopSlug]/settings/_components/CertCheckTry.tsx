// i18n-exempt-file: every visible label arrives as an already-translated prop; the session report is data for DiveDay, not copy.
"use client";

import { useState } from "react";
import { sendCertCheckTryReportAction } from "@/app/actions/agency-check-report";
import { callAction } from "@/components/call-action";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form";
import {
  requestDryRun,
  requestExtensionHello,
  requestPadiSession,
  useCertCheckExtensionPresence,
} from "@/components/useCertCheckExtension";
import { fill } from "@/i18n/fill";
import {
  dryRunPassed,
  type ExtensionDryRun,
  type ExtensionHello,
  MIN_EXTENSION_VERSION,
  type PadiSession,
} from "@/lib/certifications/cert-check-extension";
import { nowDate } from "@/lib/time/clock";

export type CertCheckTryCopy = {
  run: string;
  running: string;
  samples: string;
  padi: string;
  passed: string;
  failed: string;
  notListed: string;
  signedIn: string;
  signedOut: string;
  noTab: string;
  noAnswer: string;
  /** PADI's hosts are kept off the extension in this browser. */
  noAccess: string;
  /** A template: `{agency}`. The next step when Chrome keeps the extension off that agency's site. */
  allowSite: string;
  /** The next step beside any other failed sample: send what the steps came to. */
  failedNext: string;
  /** The shop's PADI switch is off. */
  padiOff: string;
  send: string;
  sending: string;
  sent: string;
  sendFailed: string;
};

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
 * What "Send to DiveDay" sends: versions, each step's outcome, the browser.
 * Never a diver, a staffer or the shop: the sample diver is made up, and
 * nothing was looked up with any agency.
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
  copy,
  padiOn,
}: {
  /** The agencies with a sample page, by key, with their names. PADI has none. */
  agencies: readonly { key: string; name: string }[];
  copy: CertCheckTryCopy;
  /** This shop's "PADI checks (beta)" switch (H-20261014-padi-divechek). */
  padiOn: boolean;
}) {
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
    signed_in: copy.signedIn,
    signed_out: copy.signedOut,
    no_tab: copy.noTab,
    no_access: copy.noAccess,
  };
  const next = (text: string) => <p className="basis-full text-muted">{text}</p>;

  return (
    <div>
      <button
        type="button"
        onClick={run}
        disabled={running || presence.state !== "current"}
        aria-busy={running}
        className={buttonClass({ variant: "secondary" })}
      >
        {running ? copy.running : copy.run}
      </button>
      <ul className="mt-4 divide-y divide-border">
        <Step heading={copy.samples}>
          <ul className="space-y-2" aria-label={copy.samples}>
            {agencies.map((agency) => {
              const outcome = session?.samples[agency.key];
              return (
                <li key={agency.key} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-16 font-medium">{agency.name}</span>
                  {!outcome ? null : "notListed" in outcome ? (
                    badge("neutral", copy.notListed)
                  ) : "noAnswer" in outcome ? (
                    badge("warning", copy.noAnswer)
                  ) : dryRunPassed(outcome.run) ? (
                    badge("success", copy.passed)
                  ) : (
                    <>
                      {badge("danger", copy.failed)}
                      {next(
                        outcome.run.ok && !outcome.run.hostAccess
                          ? fill(copy.allowSite, { agency: agency.name })
                          : copy.failedNext,
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </Step>
        <Step heading={copy.padi}>
          {padiOn ? null : <p className="mb-2 text-muted">{copy.padiOff}</p>}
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
                  ? next(fill(copy.allowSite, { agency: "PADI" }))
                  : null}
              </>
            ) : (
              badge("warning", copy.noAnswer)
            )
          ) : null}
        </Step>
      </ul>
      {session ? (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
          {sent === "sent" ? (
            <span className="text-success-strong">{copy.sent}</span>
          ) : (
            <button
              type="button"
              onClick={() => void send(session)}
              disabled={sent === "sending"}
              aria-busy={sent === "sending"}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {sent === "sending" ? copy.sending : copy.send}
            </button>
          )}
          {sent === "failed" ? <FormStatus tone="danger">{copy.sendFailed}</FormStatus> : null}
        </div>
      ) : null}
    </div>
  );
}
