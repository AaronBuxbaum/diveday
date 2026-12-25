import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { BoatSafetyNotices } from "@/components/BoatSafetyNotices";
import { EmergencyReferenceCard } from "@/components/EmergencyReferenceCard";
import { AutoPrint } from "@/components/paper/AutoPrint";
import { PaperSheet, SheetMark } from "@/components/paper/PaperSheet";
import { buttonClass } from "@/components/ui/button";
import { ITEM_TITLE_CLASS } from "@/components/ui/typography";
import type { OfflineTripView } from "@/features/boarding/manifest-deck";
import {
  buddyNamesList,
  COPY_CAVEAT_KEY,
  type OfflineTripControls,
  offlineDiverFactLines,
  offlineDiverRowFacts,
} from "@/features/boarding/manifest-deck";
import { rollCallCheckpointText, rollCallLabelText } from "@/i18n/manifest-labels";
import { staffSoulsOnBoardLine } from "@/i18n/staff-participant-labels";
import {
  rollCallCheckpointOrdinal,
  rollCallLabel,
  rollCallRowState,
} from "@/lib/boarding/manifests";
import type { OfflineRollCallResult } from "@/lib/boarding/offline-manifest-latest-records";
import { isOfflineManifestExpired } from "@/lib/boarding/offline-manifests";
import { PACKET_PAPER, storefrontAddress } from "@/lib/platform/print-sheets";
import { nowDate } from "@/lib/time/clock";
import { formatDateTimeTz } from "@/lib/time/format";

/** The copy carries no brand colour, so the sheet wears DiveDay's own. */

// mutation-ok: a millisecond either way is the same cadence
export const SHEET_EXPIRY_CHECK_MS = 15_000;

function CheckpointBoxes({ labels }: { labels: readonly string[] }) {
  return (
    <p data-sheet-boxes="" className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
      {labels.map((label) => (
        <span key={label} className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="inline-block size-4 border border-border-strong" />
          {label}
        </span>
      ))}
    </p>
  );
}

/**
 * The saved copy's paper face, a state of the offline page drawn from the same decrypted view, with
 * the row words of `offlineDiverRowFacts`. Expiry holds at print time: every print asks the clock first.
 * It never prints a medical alert's words; that is the recorded medical-alerts packet's job.
 */
// length-ok: over the limit when the rule was set
export function OfflineManifestSheet({
  view,
  controls,
  origin,
  onBack,
}: {
  view: OfflineTripView;
  controls: Pick<OfflineTripControls, "t" | "locale" | "copyCaveat">;
  origin: string | null;
  onBack: () => void;
}) {
  const { t, locale } = controls;
  const { envelope, manifest, checkpoint } = view;
  const { shop } = envelope.snapshot;
  const [printedAt, setPrintedAt] = useState(() => nowDate());
  // A tap queued on this device has no name to print.
  const recordedLine = (state: OfflineRollCallResult | undefined) =>
    state?.recordedByName && !state.implied ? (
      <p data-sheet-recorded="">
        {t("manifest.rollCallRecordedByPlain", {
          label: rollCallLabelText(t, rollCallLabel(checkpoint, state)),
          date: formatDateTimeTz(new Date(state.occurredAt), locale, shop.timezone),
          name: state.recordedByName,
        })}
      </p>
    ) : null;

  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    const expired = () => isOfflineManifestExpired(envelope.snapshot, nowDate());
    // `flushSync`: the browser photographs the page as soon as this returns.
    const beforePrint = () => {
      if (expired()) flushSync(onBack);
      else flushSync(() => setPrintedAt(nowDate()));
    };
    window.addEventListener("beforeprint", beforePrint);
    // effect-ok: over the limit when the rule was set
    const timer = window.setInterval(() => {
      if (expired()) onBack();
    }, SHEET_EXPIRY_CHECK_MS);
    return () => {
      window.removeEventListener("beforeprint", beforePrint);
      window.clearInterval(timer);
    };
  }, [envelope.snapshot, onBack]);

  const rows = manifest.divers.map((diver, index) => {
    const facts = offlineDiverRowFacts(diver, index, view, controls);
    return {
      diver,
      facts,
      lines: offlineDiverFactLines(diver, facts, controls),
      critical: facts.missing || facts.blockedAtDock,
    };
  });
  const anyMedicalAlert = rows.some(({ diver, facts }) => diver.medicalAlert && !facts.withheld);
  const boxLabels = envelope.snapshot.manifests
    .map((entry) => entry.checkpoint)
    .sort((a, b) => rollCallCheckpointOrdinal(a) - rollCallCheckpointOrdinal(b))
    .map((entry) => rollCallCheckpointText(t, entry));

  return (
    <main className="w-full flex-1 bg-background">
      <AutoPrint />
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <button
          type="button"
          onClick={onBack}
          className={buttonClass({ variant: "ghost", size: "sm" })}
        >
          {t("shared.offlineManifest.sheet.back")}
        </button>
        <button
          type="button"
          onClick={() => {
            if (isOfflineManifestExpired(envelope.snapshot, nowDate())) {
              onBack();
              return;
            }
            window.print();
          }}
          className={buttonClass({ variant: "secondary" })}
        >
          {t("shared.offlineManifest.sheet.print")}
        </button>
      </div>
      <div className="paper-sheet-frame">
        <div>
          <PaperSheet
            paper={PACKET_PAPER}
            lang={locale}
            band={
              <>
                <SheetMark name={shop.name} size="sm" />
                <span className="font-brand-display text-sm font-bold">{shop.name}</span>
                <span className="ms-auto text-sm font-semibold">
                  {t("shared.offlineManifest.sheet.name")}
                </span>
              </>
            }
            foldLeft={t("shared.offlineManifest.sheet.printed", {
              date: formatDateTimeTz(printedAt, locale, shop.timezone),
            })}
            foldRight={storefrontAddress(shop.slug, origin)}
          >
            <div data-offline-manifest-sheet="" className="grid gap-4 text-sm">
              <header>
                <h1 className={ITEM_TITLE_CLASS}>{manifest.trip.title}</h1>
                <p className="font-semibold">
                  {formatDateTimeTz(new Date(manifest.trip.startsAt), locale, shop.timezone)}
                  {" · "}
                  {t("shared.offlineManifest.single.checkpointRollCallHeading", {
                    checkpoint: rollCallCheckpointText(t, checkpoint),
                  })}
                </p>
                <p className="mt-1 font-semibold">
                  {t(COPY_CAVEAT_KEY[controls.copyCaveat], { when: view.savedAtZoned })}
                </p>
                <p data-sheet-expires="" className="mt-1 font-bold">
                  {t("shared.offlineManifest.sheet.expires", {
                    when: formatDateTimeTz(
                      new Date(envelope.snapshot.expiresAt),
                      locale,
                      shop.timezone,
                    ),
                  })}
                </p>
                <p data-sheet-souls="" className="mt-1 font-semibold tabular-nums">
                  {staffSoulsOnBoardLine(
                    t,
                    { totalDivers: view.totalDivers },
                    view.crewAssigned,
                    view.physicalTotal,
                  )}
                </p>
                <p className="tabular-nums">
                  {[
                    `${t("shared.offlineManifest.single.statsBoarded")} ${view.boarded}`,
                    `${t("shared.offlineManifest.single.statsAwaiting")} ${view.awaiting}`,
                  ].join(" · ")}
                </p>
                {view.overTotalPersons ? (
                  <p data-sheet-over-capacity="" className="mt-1 font-bold text-danger">
                    {t("manifest.headCountOverTotalPersonsAboard", view.overTotalPersons)}
                  </p>
                ) : null}
              </header>

              <EmergencyReferenceCard
                reference={shop.emergencyReference}
                copy={{
                  heading: t("manifest.emergency.heading"),
                  empty: t("manifest.emergency.empty"),
                  vesselLabel: t("manifest.emergency.vesselLabel"),
                  callSignLabel: t("manifest.emergency.callSignLabel"),
                  mmsiLabel: t("manifest.emergency.mmsiLabel"),
                  workingChannelLabel: t("manifest.emergency.workingChannelLabel"),
                  distressChannel: t("manifest.emergency.distressChannel"),
                  shoreContactLabel: t("manifest.emergency.shoreContactLabel"),
                  planLabel: t("manifest.emergency.planLabel"),
                }}
              />

              {envelope.snapshot.boatSafety ? (
                <BoatSafetyNotices {...envelope.snapshot.boatSafety} />
              ) : null}

              {anyMedicalAlert ? (
                <p className="font-semibold">
                  {t("shared.offlineManifest.sheet.medicalAlertWords")}
                </p>
              ) : null}

              <ol data-sheet-roster="" className="divide-y divide-border border-y border-border">
                {rows.map(({ diver, facts, lines, critical }, index) => (
                  <li
                    key={diver.bookingId}
                    data-sheet-row={diver.bookingId}
                    data-print-critical={critical ? "" : undefined}
                    className="break-inside-avoid py-2"
                  >
                    <p className="text-base font-bold">
                      <span className="me-2 tabular-nums">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      {diver.fullName}
                    </p>
                    <p
                      // mutation-ok: ink only; data-print-critical on the row carries the meaning
                      className={`font-semibold ${critical ? "text-danger" : ""}`}
                    >
                      {facts.statusLine}
                    </p>
                    {!facts.withheld && diver.safetyAdvisoryText ? (
                      <p className="text-warning-strong">{diver.safetyAdvisoryText}</p>
                    ) : null}
                    {lines.medical.map((line) => (
                      <p key={line} className="font-medium text-warning-strong">
                        {line}
                      </p>
                    ))}
                    {recordedLine(facts.state)}
                    {facts.state?.note ? <p className="break-words">{facts.state.note}</p> : null}
                    {diver.buddyTeamNames && diver.buddyTeamNames.length > 0 ? (
                      <p>
                        {t("shared.buddyTeam.with", {
                          names: buddyNamesList(locale, diver.buddyTeamNames),
                        })}
                      </p>
                    ) : null}
                    {lines.gear.map((line) => (
                      <p key={line} className="font-semibold">
                        {line}
                      </p>
                    ))}
                    {facts.withheld ? (
                      <>
                        <p className="paper-sheet-muted">{t("manifest.identityWithheldDetails")}</p>
                        {diver.identityWithheld && diver.heldEmergencyContact ? (
                          <p>
                            {`${t("manifest.heldEmergencyContactLabel")}: ${diver.heldEmergencyContact.name} · ${diver.heldEmergencyContact.phone}`}
                          </p>
                        ) : null}
                      </>
                    ) : (
                      <p>
                        {`${t("shared.offlineManifest.single.emergencyContact")}: ${
                          diver.emergencyContactName && diver.emergencyContactPhone
                            ? `${diver.emergencyContactName} · ${diver.emergencyContactPhone}`
                            : t("shared.offlineManifest.single.notOnFile")
                        }`}
                      </p>
                    )}
                    {lines.other.map((line) => (
                      <p key={line} className="break-words">
                        {line}
                      </p>
                    ))}
                    <CheckpointBoxes labels={boxLabels} />
                  </li>
                ))}
              </ol>

              <section>
                <h2 className="text-base font-bold">
                  {t("shared.offlineManifest.single.crewHeading")}
                </h2>
                {view.crewWithKeys.length > 0 ? (
                  <ul data-sheet-crew="" className="mt-1 grid gap-2">
                    {view.crewWithKeys.map((member) => (
                      <li
                        key={member.key}
                        data-print-critical={
                          rollCallRowState(checkpoint, member.state).notBackAboard ? "" : undefined
                        }
                        className="break-inside-avoid"
                      >
                        <span className="font-bold">{member.fullName}</span>
                        {" · "}
                        {rollCallLabelText(t, rollCallLabel(checkpoint, member.state))}
                        {member.state?.pending
                          ? ` ${t("shared.offlineManifest.single.statePendingSuffix")}`
                          : ""}
                        {recordedLine(member.state)}
                        <CheckpointBoxes labels={boxLabels} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{t("shared.offlineManifest.single.crewNoneAssigned")}</p>
                )}
              </section>
            </div>
          </PaperSheet>
        </div>
      </div>
    </main>
  );
}
