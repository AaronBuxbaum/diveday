"use server";

import { notFound } from "next/navigation";
import { z } from "zod";
import {
  addIncidentAddendum,
  addIncidentPerson,
  discardIncidentDraft,
  fileIncidentReport,
  type IncidentSubject,
  type IncidentWriteRefusal,
  type MissingSubject,
  markMissingDiverFound,
  markMissingSubjectFound,
  raiseMissingDiverAlert,
  recordIncidentDraft,
  removeIncidentPerson,
  setIncidentLegalHold,
  startIncidentReport,
  startMissingDiverReport,
} from "@/db/safety/incident-reports";
import { formValue } from "@/features/platform/form-parse";
import {
  type ActionContext,
  arrive,
  defineAction,
  defineAnswer,
  land,
} from "@/features/platform/server-action";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { uuidParam } from "@/lib/platform/uuid";
import {
  type IncidentFieldRefusal,
  isIncidentInvolvement,
  parseIncidentDraft,
} from "@/lib/safety/incident-reports";
import { parseWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import { manifestCheckpointParam } from "./[reportId]/_components/manifest-return";

/**
 * The incident report's writes (ADR 20261012-incident-reports). Each reads the
 * session's shop, never the page's, and the database decides who may write:
 * a refusal for a report the actor may not read is `not_found`, the same as a
 * report that does not exist.
 */

/** The report a page binds: ids that are not uuids name nothing, a 404. */
const reportBound = z.object({ tripId: z.uuid(), reportId: z.uuid() });

/** A departure a page binds, its id checked by each action, which answers a bad one its own way. */
const tripBound = z.object({ tripId: z.string() });

function reportPath({ path }: ActionContext, tripId: string, reportId: string): string {
  return path("trips", tripId, "incidents", reportId);
}

/** Every write refusal's code, as the report page's notice map spells it. */
const REFUSAL_NOTICE = {
  filed: "already-filed",
  draft: "not-yet-filed",
  incomplete: "incomplete",
  site_not_found: "site-not-found",
  subject_not_found: "subject-not-found",
  already_listed: "already-listed",
  blank: "blank-note",
  held: "held",
  alerted: "alerted",
} as const satisfies Record<
  Exclude<IncidentWriteRefusal, "not_found" | "not_allowed" | "too_long">,
  string
>;

const FIELD_NOTICE = {
  occurred_at_invalid: "occurred-at-invalid",
  handed_over_at_invalid: "handed-over-at-invalid",
  handed_over_before_incident: "handed-over-before-incident",
  oxygen_minutes_invalid: "oxygen-minutes-invalid",
  text_too_long: "text-too-long",
} as const satisfies Record<IncidentFieldRefusal, string>;

/** Which of the report page's forms a notice stands under (`noticeForForm`). */
type ReportForm = "page" | "draft" | "people" | "file" | "discard" | "addenda" | "hold";

/** Back to the report with a notice, or a 404 for a report this actor cannot see. */
function settle(
  back: string,
  result: { ok: true } | { ok: false; reason: IncidentWriteRefusal },
  done:
    | "found"
    | "saved"
    | "filed"
    | "addendum-added"
    | "person-added"
    | "person-removed"
    | "hold-set"
    | "hold-released",
  form: ReportForm,
) {
  if (result.ok) return land(back, done, { extra: { form } });
  if (result.reason === "not_found" || result.reason === "not_allowed") notFound();
  const notice =
    result.reason === "too_long"
      ? form === "addenda"
        ? "note-too-long"
        : "name-too-long"
      : REFUSAL_NOTICE[result.reason];
  return land(back, notice, { extra: { form } });
}

/** A field read as typed text: `""` when it is absent or a file. */
function typed() {
  return formValue().transform((value) => (typeof value === "string" ? value : ""));
}

const missingDiverForm = z.object({ bookingId: typed(), personId: typed(), checkpoint: typed() });

const incidentDraftForm = z.object({
  occurredOn: typed(),
  occurredTime: typed(),
  diveSiteId: typed(),
  locationText: typed(),
  whatHappened: typed(),
  kind: typed(),
  severity: typed(),
  firstAidGiven: typed(),
  oxygenGiven: typed(),
  oxygenMinutes: typed(),
  emergencyServicesCalled: typed(),
  handoverKind: typed(),
  handoverDetail: typed(),
  handedOverOn: typed(),
  handedOverTime: typed(),
  followUp: typed(),
});

const addendumForm = z.object({ body: typed() });

const incidentPersonForm = z.object({ who: typed(), involvement: typed(), outsiderName: typed() });

/** Start a draft on a departure and open it. */
export const startIncidentReportAction = defineAction({
  gate: "staff",
  bound: tripBound,
  async run(ctx, _input, { tripId }) {
    const tripPage = `${ctx.path("trips", tripId)}?phase=wrapped`;
    if (!uuidParam(tripId)) return land(tripPage, "not-authorized");
    const result = await startIncidentReport(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      actorPersonId: ctx.personId,
    });
    if (!result.ok) return land(tripPage, "not-authorized");
    return land(reportPath(ctx, tripId, result.reportId), undefined, {
      also: [ctx.path("trips", tripId)],
    });
  },
});

/** What "Start a missing diver report" answers in place when it opens nothing. */
export type MissingReportState = { message: string; tone?: "success" } | null;

/** The translator for an answer beside a manifest button, in the shop's language. */
async function missingDiverWords(ctx: ActionContext) {
  return staffTranslator(await requestLocale((await ctx.shop()).defaultLocale));
}

/** A row's posted subject: a diver's seat or a crew member, or null when neither is a uuid. */
function postedSubject({
  bookingId,
  personId,
}: z.infer<typeof missingDiverForm>): MissingSubject | null {
  if (uuidParam(bookingId)) return { kind: "diver", bookingId };
  if (uuidParam(personId)) return { kind: "crew", personId };
  return null;
}

/**
 * **"Start a missing diver report"** on a manifest row marked not back aboard,
 * a diver's (`bookingId`) or a crew member's (`personId`): the one report for
 * that missing person (`startMissingDiverReport`), opened with the way back
 * to the manifest it came from.
 *
 * Under `useActionState`, so every way it can fail is a sentence beside the
 * button, never the error page in the minutes the crew most needs the
 * manifest. Only the success navigates.
 */
export const startMissingDiverReportAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  takes: "state",
  input: missingDiverForm,
  async run(ctx, form, { tripId }): Promise<MissingReportState> {
    const t = await missingDiverWords(ctx);
    const subject = postedSubject(form);
    if (!uuidParam(tripId) || !subject) return { message: t("incidents.missingDiver.notMissing") };
    let result: Awaited<ReturnType<typeof startMissingDiverReport>>;
    try {
      result = await startMissingDiverReport(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        subject,
        actorPersonId: ctx.personId,
      });
    } catch {
      return { message: t("incidents.missingDiver.failed") };
    }
    if (!result.ok) {
      if (result.reason === "already_started") {
        return {
          message: t("incidents.missingDiver.alreadyStarted", { name: result.startedByName }),
        };
      }
      if (result.reason === "already_filed") {
        return { message: t("incidents.missingDiver.alreadyFiled", { name: result.filedByName }) };
      }
      if (result.reason === "not_missing") {
        return { message: t("incidents.missingDiver.notMissing") };
      }
      return { message: t("incidents.missingDiver.notAllowed") };
    }
    const checkpoint = manifestCheckpointParam(form.checkpoint);
    const back = new URLSearchParams({ from: "manifest" });
    if (checkpoint) back.set("checkpoint", checkpoint);
    // The one success that navigates out of an answering action: into the report it opened.
    return arrive(
      land(`${reportPath(ctx, tripId, result.reportId)}?${back}`, undefined, {
        also: [ctx.path("trips", tripId)],
      }),
    );
  },
});

/**
 * **"Missing diver, alert owners now"** on a manifest row marked not back
 * aboard: tells the owners at once, apart from the report, and answers beside
 * the button. It stays on the manifest, since the roll call is still going.
 * It says the owners were alerted only when every owner's email went;
 * otherwise it says to call them, and the next tap sends again.
 */
export const raiseMissingDiverAlertAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  takes: "state",
  input: missingDiverForm,
  async run(ctx, form, { tripId }): Promise<MissingReportState> {
    const t = await missingDiverWords(ctx);
    const subject = postedSubject(form);
    if (!uuidParam(tripId) || !subject) return { message: t("incidents.missingDiver.notMissing") };
    let result: Awaited<ReturnType<typeof raiseMissingDiverAlert>>;
    try {
      result = await raiseMissingDiverAlert(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        subject,
        actorPersonId: ctx.personId,
      });
    } catch {
      return { message: t("incidents.missingDiver.alertFailed") };
    }
    if (!result.ok) {
      if (result.reason === "not_missing")
        return { message: t("incidents.missingDiver.notMissing") };
      return { message: t("incidents.missingDiver.notAllowed") };
    }
    ctx.revalidate(ctx.path("trips", tripId), "layout");
    if (!result.told) return { message: t("incidents.missingDiver.notReached") };
    return {
      tone: "success",
      message: result.alreadyRaised
        ? t("incidents.missingDiver.alreadyAlerted")
        : t("incidents.missingDiver.alerted"),
    };
  },
});

const FOUND_DONE = {
  sent: "incidents.missingDiver.foundDone",
  partial: "incidents.missingDiver.foundPartial",
  skipped: "incidents.missingDiver.foundNoAllClear",
} as const;

/**
 * **Found from the roll-call row**: for a diver or crew member marked back
 * aboard whose owners were alerted, the same Found as the report's, beside the
 * row's roll-call control. Any of the departure's crew.
 */
export const markMissingSubjectFoundAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  takes: "state",
  input: missingDiverForm,
  async run(ctx, form, { tripId }): Promise<MissingReportState> {
    const t = await missingDiverWords(ctx);
    const subject = postedSubject(form);
    if (!uuidParam(tripId) || !subject) return { message: t("incidents.missingDiver.notAlerted") };
    let result: Awaited<ReturnType<typeof markMissingSubjectFound>>;
    try {
      result = await markMissingSubjectFound(ctx.db, {
        shopId: ctx.shopId,
        tripId,
        subject,
        actorPersonId: ctx.personId,
      });
    } catch {
      return { message: t("incidents.missingDiver.foundFailed") };
    }
    if (!result.ok) {
      if (result.reason === "still_missing") {
        return { message: t("incidents.missingDiver.stillMissing") };
      }
      if (result.reason === "not_alerted") {
        return { message: t("incidents.missingDiver.notAlerted") };
      }
      return { message: t("incidents.missingDiver.notAllowed") };
    }
    ctx.revalidate(ctx.path("trips", tripId), "layout");
    if (result.allClear === null) {
      return { tone: "success", message: t("incidents.missingDiver.foundAlready") };
    }
    return {
      tone: result.allClear === "sent" ? "success" : undefined,
      message: t(FOUND_DONE[result.allClear]),
    };
  },
});

/**
 * **Found**: on a missing-diver report whose owners were alerted, one quiet
 * all-clear to the same owners. Refused while the roll call still has the
 * person not back aboard. A second tap changes nothing.
 */
export const markMissingDiverFoundAction = defineAction({
  gate: "staff",
  bound: reportBound,
  async run(ctx, _input, { tripId, reportId }) {
    const back = reportPath(ctx, tripId, reportId);
    const result = await markMissingDiverFound(ctx.db, {
      shopId: ctx.shopId,
      reportId,
      tripId,
      actorPersonId: ctx.personId,
    });
    if (result.ok) return settle(back, { ok: true }, "found", "page");
    // A report never alerted has no "Found" to press: as for one this actor cannot see.
    if (result.reason === "not_alerted") notFound();
    if (result.reason === "still_missing") {
      return land(back, "still-missing", { extra: { form: "page" } });
    }
    return settle(back, { ok: false, reason: result.reason }, "found", "page");
  },
});

/** Save the draft's fields, read as wall-clock times in the shop's zone. */
export const saveIncidentDraftAction = defineAction({
  gate: "staff",
  bound: reportBound,
  input: incidentDraftForm,
  async run(ctx, form, { tripId, reportId }) {
    const back = reportPath(ctx, tripId, reportId);
    const { timezone } = await ctx.shop();
    const parsed = parseIncidentDraft(form, (date, time) => {
      const wall = parseWallTime(date, time);
      return wall ? wallTimeToUtc(wall, timezone) : null;
    });
    // A refused field leaves the draft as it was; the staffer's typing is lost
    // with the redirect, so the notice names exactly which answer to fix.
    if (!parsed.ok) return land(back, FIELD_NOTICE[parsed.reason], { extra: { form: "draft" } });
    if (parsed.fields.diveSiteId !== null && !uuidParam(parsed.fields.diveSiteId)) {
      return land(back, "site-not-found", { extra: { form: "draft" } });
    }
    const result = await recordIncidentDraft(ctx.db, {
      shopId: ctx.shopId,
      reportId,
      tripId,
      actorPersonId: ctx.personId,
      fields: parsed.fields,
    });
    return settle(back, result, "saved", "draft");
  },
});

/** File the draft: it stops changing from here. */
export const fileIncidentReportAction = defineAction({
  gate: "staff",
  bound: reportBound,
  async run(ctx, _input, { tripId, reportId }) {
    const result = await fileIncidentReport(ctx.db, {
      shopId: ctx.shopId,
      reportId,
      tripId,
      actorPersonId: ctx.personId,
    });
    return settle(reportPath(ctx, tripId, reportId), result, "filed", "file");
  },
});

/** A dated note on a filed report. */
export const addIncidentAddendumAction = defineAction({
  gate: "staff",
  bound: reportBound,
  input: addendumForm,
  async run(ctx, { body }, { tripId, reportId }) {
    const result = await addIncidentAddendum(ctx.db, {
      shopId: ctx.shopId,
      reportId,
      tripId,
      actorPersonId: ctx.personId,
      body,
    });
    return settle(reportPath(ctx, tripId, reportId), result, "addendum-added", "addenda");
  },
});

/**
 * Name somebody on the draft. `who` is `booking:<id>`, `staff:<id>`, or
 * `outsider`, which takes the typed name.
 */
export const addIncidentPersonAction = defineAction({
  gate: "staff",
  bound: reportBound,
  input: incidentPersonForm,
  async run(ctx, { who, involvement, outsiderName }, { tripId, reportId }) {
    const back = reportPath(ctx, tripId, reportId);
    const [kind, id = ""] = who.split(":");
    let subject: IncidentSubject | null = null;
    if (kind === "booking" && uuidParam(id)) subject = { kind: "booking", bookingId: id };
    else if (kind === "staff" && uuidParam(id)) subject = { kind: "staff", personId: id };
    else if (kind === "outsider" && outsiderName.trim()) {
      subject = { kind: "outsider", name: outsiderName };
    }
    if (!subject || !isIncidentInvolvement(involvement)) {
      return land(back, "nobody-chosen", { extra: { form: "people" } });
    }
    const result = await addIncidentPerson(ctx.db, {
      shopId: ctx.shopId,
      reportId,
      tripId,
      actorPersonId: ctx.personId,
      subject,
      involvement,
    });
    return settle(back, result, "person-added", "people");
  },
});

/** Take somebody off the draft. */
export const removeIncidentPersonAction = defineAction({
  gate: "staff",
  bound: reportBound.extend({ rowId: z.uuid() }),
  async run(ctx, _input, { tripId, reportId, rowId }) {
    const result = await removeIncidentPerson(ctx.db, {
      shopId: ctx.shopId,
      reportId,
      tripId,
      actorPersonId: ctx.personId,
      rowId,
    });
    return settle(reportPath(ctx, tripId, reportId), result, "person-removed", "people");
  },
});

/**
 * Delete an unfiled draft (an owner only; a filed report has no such door).
 * Lands on the departure's incident list, where the draft is no longer.
 */
export const discardIncidentDraftAction = defineAction({
  gate: "staff",
  bound: reportBound,
  async run(ctx, _input, { tripId, reportId }) {
    const result = await discardIncidentDraft(ctx.db, {
      shopId: ctx.shopId,
      reportId,
      tripId,
      actorPersonId: ctx.personId,
    });
    if (result.ok) return land(`${ctx.path("trips", tripId)}?phase=wrapped#incidents`);
    return settle(reportPath(ctx, tripId, reportId), result, "saved", "discard");
  },
});

/** Put a legal hold on a report, or release it (an owner only). */
export const setIncidentLegalHoldAction = defineAction({
  gate: "staff",
  bound: reportBound.extend({ held: z.boolean() }),
  async run(ctx, _input, { tripId, reportId, held }) {
    const result = await setIncidentLegalHold(ctx.db, {
      shopId: ctx.shopId,
      reportId,
      tripId,
      actorPersonId: ctx.personId,
      held,
    });
    return settle(
      reportPath(ctx, tripId, reportId),
      result,
      held ? "hold-set" : "hold-released",
      "hold",
    );
  },
});
