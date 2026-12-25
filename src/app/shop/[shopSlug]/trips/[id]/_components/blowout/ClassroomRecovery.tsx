import { randomUUID } from "node:crypto";
import type { ReactNode } from "react";
import {
  ChoiceFieldset,
  ChoiceRow,
  controlClass,
  DateField,
  Field,
  FieldGrid,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { ITEM_TITLE_CLASS, SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { getBlowoutPage } from "@/db/trips/blowouts";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { mailtoHref, telHref } from "@/lib/messages/contact-links";
import { publicAppUrl } from "@/lib/messages/notifications";
import { publicRecoveryActivityRequestPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import { formatDateTimeTz } from "@/lib/time/format";
import {
  createClassroomActivityAction,
  transitionClassroomActivityAction,
} from "../../blowout-actions";
import { ClassroomActivityForm } from "./ClassroomActivityForm";

type Page = NonNullable<Awaited<ReturnType<typeof getBlowoutPage>>>;
type Activity = Page["classroomActivities"][number];
type Diver = NonNullable<Page["blowout"]>["divers"][number];
type Reader = {
  shopSlug: string;
  tripId: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
};
type ReplyContact = {
  dateRequestsEnabled: boolean;
  contactEmail: string | null;
  contactPhone: string | null;
};

export function ClassroomRecovery({
  page,
  shopSlug,
  tripId,
  locale,
  timezone,
  dateRequestsEnabled,
  contactEmail,
  contactPhone,
  t,
}: {
  page: Pick<Page, "classroomActivities" | "classroomCoordinators" | "blowout">;
} & Reader &
  ReplyContact) {
  const { classroomCoordinators: coordinators, blowout } = page;
  const reader = { shopSlug, tripId, locale, timezone, t };
  const contact = { dateRequestsEnabled, contactEmail, contactPhone };
  return (
    <section
      className="mt-6 rounded-panel border border-border p-4 sm:p-6"
      aria-labelledby="classroom-heading"
    >
      <h2 id="classroom-heading" className={SECTION_TITLE_CLASS}>
        {t("blowout.classroom.heading")}
      </h2>
      <p className="mt-2 text-base text-muted">{t("blowout.classroom.boundary")}</p>
      {page.classroomActivities.map((activity) => (
        <ClassroomActivity
          key={activity.id}
          activity={activity}
          divers={blowout?.divers ?? []}
          contact={contact}
          {...reader}
        />
      ))}
      <details className="mt-4">
        <summary className="flex min-h-11 cursor-pointer items-center text-primary">
          {t("blowout.classroom.add")}
        </summary>
        <NewClassroomActivity coordinators={coordinators} {...reader} />
      </details>
    </section>
  );
}

function ActivityStepForm({
  activity,
  kind,
  label,
  tripId,
  danger = false,
  t,
  children,
}: {
  activity: Activity;
  kind: "offer" | "confirm" | "cancel_place" | "cancel_activity" | "capacity";
  label: string;
  tripId: string;
  danger?: boolean;
  t: StaffTranslator;
  children?: ReactNode;
}) {
  return (
    <ClassroomActivityForm
      action={transitionClassroomActivityAction.bind(null, tripId)}
      attemptId={randomUUID()}
      label={label}
      pendingLabel={t("words.busy.saving")}
      retryLabel={t("blowout.classroom.uncertain")}
      danger={danger}
    >
      <input type="hidden" name="activityId" value={activity.id} />
      <input type="hidden" name="revision" value={activity.revision} />
      <input type="hidden" name="kind" value={kind} />
      {children}
    </ClassroomActivityForm>
  );
}

function ClassroomActivity({
  activity,
  divers,
  contact,
  ...reader
}: { activity: Activity; divers: readonly Diver[]; contact: ReplyContact } & Reader) {
  const { tripId, locale, timezone, t } = reader;
  return (
    <article className="mt-5 border-t border-border pt-4">
      <h3 className={`break-words ${ITEM_TITLE_CLASS}`}>{activity.title}</h3>
      <div className="mt-2 space-y-1 break-words text-base">
        <p>
          {formatDateTimeTz(activity.startsAt, locale, timezone)} –{" "}
          {formatDateTimeTz(activity.endsAt, locale, timezone)}
        </p>
        <p>{activity.location}</p>
        <p>{t("blowout.classroom.coordinatorNamed", { name: activity.coordinatorName ?? "—" })}</p>
        <p>
          {activity.status === "cancelled"
            ? t("blowout.classroom.cancelled")
            : t("blowout.classroom.places", {
                count: activity.confirmed,
                capacity: activity.capacity,
              })}
        </p>
      </div>
      {activity.conflicts.length > 0 && activity.status === "scheduled" ? (
        <p className="mt-2 text-base text-warning">{t("blowout.classroom.conflict")}</p>
      ) : null}
      {activity.status === "scheduled" ? (
        <details className="mt-3">
          <summary className="flex min-h-11 cursor-pointer items-center text-primary">
            {t("blowout.classroom.manage")}
          </summary>
          <ActivityStepForm
            activity={activity}
            kind="capacity"
            label={t("blowout.classroom.changeCapacity")}
            tripId={tripId}
            t={t}
          >
            <Field label={t("blowout.classroom.capacity")}>
              <input
                name="capacity"
                type="number"
                min={Math.max(1, activity.confirmed)}
                max={500}
                required
                defaultValue={activity.capacity}
                className={controlClass}
              />
            </Field>
          </ActivityStepForm>
          <details className="mt-4 border-t border-border pt-2">
            <summary className="flex min-h-11 cursor-pointer items-center text-danger">
              {t("blowout.classroom.cancel")}
            </summary>
            <p className="text-base text-muted">{t("blowout.classroom.cancelConsequence")}</p>
            <ActivityStepForm
              activity={activity}
              kind="cancel_activity"
              label={t("blowout.classroom.cancel")}
              tripId={tripId}
              danger
              t={t}
            />
          </details>
        </details>
      ) : null}
      <details className="mt-3">
        <summary className="flex min-h-11 cursor-pointer items-center text-primary">
          {t("blowout.classroom.divers")}
        </summary>
        <ul className="divide-y divide-border">
          {divers.map((diver) => (
            <ClassroomDiver
              key={diver.id}
              activity={activity}
              diver={diver}
              contact={contact}
              {...reader}
            />
          ))}
        </ul>
      </details>
    </article>
  );
}

function replyPathFor(
  activity: Activity,
  shopSlug: string,
  { dateRequestsEnabled, contactEmail, contactPhone }: ReplyContact,
): string | null {
  const publicOrigin = publicAppUrl();
  return publicOrigin &&
    dateRequestsEnabled &&
    activity.status === "scheduled" &&
    activity.startsAt > nowDate()
    ? `${publicOrigin}${publicRecoveryActivityRequestPath(shopSlug, activity.id)}`
    : contactEmail
      ? mailtoHref(contactEmail)
      : contactPhone
        ? telHref(contactPhone)
        : null;
}

function ClassroomDiver({
  activity,
  diver,
  contact,
  shopSlug,
  tripId,
  locale,
  timezone,
  t,
}: { activity: Activity; diver: Diver; contact: ReplyContact } & Reader) {
  const offer = activity.offers.find((row) => row.blowoutDiverId === diver.id);
  const allocation = activity.participants.find(
    (row) => row.participant.blowoutDiverId === diver.id,
  );
  const confirmed =
    activity.status === "scheduled" && allocation?.participant.status === "confirmed";
  const facts = offer?.snapshot;
  const replyPath = replyPathFor(activity, shopSlug, contact);
  return (
    <li className="py-4 text-base">
      <p className="break-words font-medium">{diver.fullName}</p>
      <p className="mt-1 text-muted">
        {confirmed
          ? allocation?.available
            ? t("blowout.classroom.confirmed")
            : t("blowout.classroom.anonymousHold")
          : allocation
            ? t("blowout.classroom.placeCancelled")
            : t("blowout.classroom.noPlace")}
      </p>
      {offer && facts ? (
        <>
          <p className="mt-2 font-medium">{t("blowout.classroom.prepared")}</p>
          <section
            className="mt-2 select-text break-words rounded-panel bg-surface-sunken p-3"
            aria-label={t("blowout.classroom.offerCopy")}
          >
            <p>
              {t("blowout.classroom.offer", {
                title: facts.title,
                start: formatDateTimeTz(new Date(facts.startsAt), locale, timezone),
                end: formatDateTimeTz(new Date(facts.endsAt), locale, timezone),
                location: facts.location,
              })}
            </p>
            {replyPath ? (
              <a
                href={replyPath}
                className="mt-2 inline-flex min-h-11 items-center break-all text-primary"
              >
                {replyPath}
              </a>
            ) : (
              <p className="mt-2">{t("blowout.classroom.manualContact")}</p>
            )}
          </section>
        </>
      ) : diver.canRecordRecovery && activity.status === "scheduled" ? (
        <ActivityStepForm
          activity={activity}
          kind="offer"
          label={t("blowout.classroom.prepare")}
          tripId={tripId}
          t={t}
        >
          <input type="hidden" name="blowoutDiverId" value={diver.id} />
        </ActivityStepForm>
      ) : null}
      {(diver.canRecordRecovery || confirmed) && activity.status === "scheduled" ? (
        <ActivityStepForm
          activity={activity}
          kind={confirmed ? "cancel_place" : "confirm"}
          label={t(confirmed ? "blowout.classroom.cancelPlace" : "blowout.classroom.confirm")}
          tripId={tripId}
          t={t}
        >
          <input type="hidden" name="blowoutDiverId" value={diver.id} />
          <input
            type="hidden"
            name="participantRevision"
            value={allocation?.participant.revision ?? 0}
          />
        </ActivityStepForm>
      ) : null}
    </li>
  );
}

function NewClassroomActivity({
  coordinators,
  tripId,
  timezone,
  t,
}: { coordinators: Page["classroomCoordinators"] } & Reader) {
  return (
    <ClassroomActivityForm
      action={createClassroomActivityAction.bind(null, tripId)}
      attemptId={randomUUID()}
      label={t("blowout.classroom.create")}
      pendingLabel={t("words.busy.saving")}
      retryLabel={t("blowout.classroom.uncertain")}
      resetOnSuccess
    >
      <Field label={t("blowout.classroom.title")}>
        <input name="title" required maxLength={120} className={controlClass} />
      </Field>
      <p className="text-base text-muted">{t("blowout.classroom.timezone", { timezone })}</p>
      <FieldGrid columns={2}>
        <Field label={t("blowout.classroom.date")}>
          <DateField name="date" type="date" required />
        </Field>
        <Field label={t("blowout.classroom.start")}>
          <DateField name="startTime" type="time" required />
        </Field>
        <Field label={t("blowout.classroom.endDate")}>
          <DateField name="endDate" type="date" required />
        </Field>
        <Field label={t("blowout.classroom.end")}>
          <DateField name="endTime" type="time" required />
        </Field>
      </FieldGrid>
      <Field label={t("blowout.classroom.location")}>
        <input name="location" required maxLength={300} className={controlClass} />
      </Field>
      <FieldGrid columns={2}>
        <Field label={t("blowout.classroom.capacity")} hint={t("blowout.classroom.capacityHint")}>
          <input
            name="capacity"
            type="number"
            min={1}
            max={500}
            required
            className={controlClass}
          />
        </Field>
        <Field label={t("blowout.classroom.coordinator")}>
          <Select name="coordinatorPersonId" required className={controlClass} defaultValue="">
            <option value="">{t("blowout.classroom.chooseCoordinator")}</option>
            {coordinators.map(({ person }) => (
              <option key={person.id} value={person.id}>
                {person.fullName}
              </option>
            ))}
          </Select>
        </Field>
      </FieldGrid>
      <ChoiceFieldset legend={t("blowout.classroom.arrangements")}>
        <ChoiceRow name="arrangementsConfirmed" type="checkbox" required>
          <span>{t("blowout.classroom.attest")}</span>
        </ChoiceRow>
      </ChoiceFieldset>
    </ClassroomActivityForm>
  );
}
