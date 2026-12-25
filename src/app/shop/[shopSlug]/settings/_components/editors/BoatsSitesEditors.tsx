import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { DisclosureRow, DisclosureRowList } from "@/components/ui/disclosure";
import {
  ChoiceRow,
  controlClass,
  Field,
  FieldActions,
  FieldGrid,
  textareaClassFor,
} from "@/components/ui/form";
import type { listSiteBottomTimeOverrides } from "@/db/sites/dive-sites";
import { MIN_TURNAROUND_LIMITS } from "@/features/bookings/move-preflight";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { CREW_LEAD_LIMITS } from "@/lib/boarding/dock-call";
import { EMERGENCY_LINE_SLOTS } from "@/lib/safety/emergency-reference";
import {
  DOCK_DAY_FIELDS,
  DOCK_DAY_LIMITS,
  type DockDayStep,
  dockDayOffsets,
} from "@/lib/sites/diver-planning";
import { formatDateTimeTz } from "@/lib/time/format";
import {
  resendShoreAlertConfirmationAction,
  saveEmergencyReferenceAction,
} from "../../boat-actions";
import type { SettingsShop } from "../groups/kit";
import { ShoreAlertTickReset } from "../ShoreAlertTickReset";

/*
 * **The emergency reference and the dock-day rhythm**, the two Boats & sites editors on pages of
 * their own (`/settings/emergency-reference`, `/settings/dock-day`).
 */

/** Staff words for the beats of the dock day these fields produce. */
const DOCK_DAY_STEP_KEYS: Record<DockDayStep, StaffMessageKey> = {
  arrive: "settings.main.dockCall.stepArrive",
  gearSetup: "settings.main.dockCall.stepGearSetup",
  briefing: "settings.main.dockCall.stepBriefing",
  departure: "settings.main.dockCall.stepDeparture",
  boatRide: "settings.main.dockCall.stepBoatRide",
  dive: "settings.main.dockCall.stepDive",
  surfaceInterval: "settings.main.dockCall.stepSurfaceInterval",
  return: "settings.main.dockCall.stepReturn",
};

/**
 * The rhythm's six fields, in the order they are read and edited: what a shop does at the dock,
 * then what the day looks like once the lines are off.
 */
const DOCK_DAY_FIELD_KEYS: Record<
  (typeof DOCK_DAY_FIELDS)[number],
  { label: StaffMessageKey; description: StaffMessageKey }
> = {
  dockCallMinutes: {
    label: "settings.main.dockCall.dockCallLabel",
    description: "settings.main.dockCall.dockCallDescription",
  },
  gearSetupMinutes: {
    label: "settings.main.dockCall.gearSetupLabel",
    description: "settings.main.dockCall.gearSetupDescription",
  },
  briefingMinutes: {
    label: "settings.main.dockCall.briefingLabel",
    description: "settings.main.dockCall.briefingDescription",
  },
  boatRideMinutes: {
    label: "settings.main.dockCall.boatRideLabel",
    description: "settings.main.dockCall.boatRideDescription",
  },
  bottomTimeMinutes: {
    label: "settings.main.dockCall.bottomTimeLabel",
    description: "settings.main.dockCall.bottomTimeDescription",
  },
  surfaceIntervalMinutes: {
    label: "settings.main.dockCall.surfaceIntervalLabel",
    description: "settings.main.dockCall.surfaceIntervalDescription",
  },
};

/**
 * The numbers a crew dials during, and the plan, with the shore
 * contact's alert address beside the free-text shore contact (H-20261014-stale-roll-call-recipients): the
 * consent box, drawn for the address on file (`shoreAlertConsentFor`), who
 * recorded it and when, and whether the address has confirmed itself yet.
 */
export function EmergencyReferenceForm({
  shop,
  t,
  locale,
  consentByName = null,
  alertOpen = false,
}: {
  shop: SettingsShop;
  t: StaffTranslator;
  /** The request's locale, for the dates the consent and confirmation were recorded. */
  locale: string;
  /** Who recorded the consent on file, as the people row names them today. */
  consentByName?: string | null;
  /** A refused alert-address save must reveal the editor that needs attention. */
  alertOpen?: boolean;
}) {
  const consent = shoreAlertConsent(shop);
  const reference = shop.emergencyReference;
  return (
    <>
      <form action={saveEmergencyReferenceAction} className="space-y-6">
        {/* Every existing editor remains in this one form even when closed:
            saving one contact must not erase the others or their alert consent. */}
        <DisclosureRowList>
          {reference.lines.length === 0 ? (
            <p className="px-4 py-4 text-sm text-muted sm:px-5">
              {t("settings.main.emergency.noContacts")}
            </p>
          ) : null}
          {reference.lines.map((line, index) => (
            <DisclosureRow
              key={EMERGENCY_LINE_SLOTS[index]}
              id={`emergency-contact-${index}`}
              heading={line.label || t("settings.main.emergency.lineLabel", { n: index + 1 })}
              value={line.phone}
            >
              <ContactFields line={line} index={index} t={t} />
            </DisclosureRow>
          ))}
          {reference.lines.length < EMERGENCY_LINE_SLOTS.length ? (
            <DisclosureRow
              id="emergency-contact-new"
              heading={t("settings.main.emergency.addContact")}
            >
              <ContactFields line={undefined} index={reference.lines.length} examples t={t} />
            </DisclosureRow>
          ) : null}
        </DisclosureRowList>
        <DisclosureRowList>
          <EmergencyResponseRow reference={reference} t={t} />
          <ShoreAlertRow
            shop={shop}
            consent={consent}
            consentByName={consentByName}
            open={alertOpen}
            locale={locale}
            t={t}
          />
        </DisclosureRowList>
        <FieldActions>
          <SubmitButton
            pendingLabel={t("words.busy.saving")}
            className={buttonClass({ variant: "secondary" })}
          >
            {t("settings.main.emergency.submit")}
          </SubmitButton>
        </FieldActions>
      </form>
      {consent.waiting ? (
        <form action={resendShoreAlertConfirmationAction} className="mt-3">
          <SubmitButton
            pendingLabel={t("words.busy.sending")}
            className={buttonClass({ variant: "ghost" })}
          >
            {t("settings.main.emergency.shoreAlertResend")}
          </SubmitButton>
        </form>
      ) : null}
    </>
  );
}

/**
 * The six numbers of the dock day and the beats they produce beneath, with the sites that override
 * the shop-wide bottom time.
 */
export function DockDayFields({
  shop,
  shopSlug,
  t,
  siteBottomTimeOverrides,
}: {
  shop: SettingsShop;
  shopSlug: string;
  t: StaffTranslator;
  siteBottomTimeOverrides: Awaited<ReturnType<typeof listSiteBottomTimeOverrides>>;
}) {
  return (
    <>
      <FieldGrid columns={2}>
        {DOCK_DAY_FIELDS.map((field) => (
          <Field
            key={field}
            label={t(DOCK_DAY_FIELD_KEYS[field].label)}
            description={t(DOCK_DAY_FIELD_KEYS[field].description)}
          >
            <input
              name={field}
              type="number"
              inputMode="numeric"
              required
              min={DOCK_DAY_LIMITS[field].min}
              max={DOCK_DAY_LIMITS[field].max}
              step={5}
              defaultValue={shop[field]}
              className={`${controlClass} tabular-nums`}
            />
          </Field>
        ))}
      </FieldGrid>
      <dl className="mt-5 grid gap-y-1 text-sm text-muted sm:flex sm:flex-wrap sm:gap-x-6">
        {dockDayOffsets(shop).map(({ step, number, minutesFromDeparture }) => (
          <div key={`${step}-${number ?? 0}`} className="flex items-baseline gap-2">
            <dt>{t(DOCK_DAY_STEP_KEYS[step], { number: number ?? 1 })}</dt>
            <dd className="font-medium text-foreground tabular-nums">
              {minutesFromDeparture === 0
                ? t("settings.main.dockCall.atDeparture")
                : minutesFromDeparture < 0
                  ? t("settings.main.dockCall.minutesBefore", {
                      count: -minutesFromDeparture,
                    })
                  : t("settings.main.dockCall.minutesAfter", {
                      count: minutesFromDeparture,
                    })}
            </dd>
          </div>
        ))}
      </dl>
      {/* The preview above describes every departure except the ones it
        doesn't. A site with its own `expected_bottom_time_minutes`
        overrides "Time in the water per dive" for any dive that visits
        it, and until this line the number could be read nowhere but the
        box that wrote it — a shop that overrode five of its eight sites
        read a preview silently wrong for five of them
        (FU-20260812-site-bottom-time-is-write-only). Each site is a
        link, because the answer to "why does that one differ?" is the
        site's own page. A shop that has overridden nothing sees
        nothing. */}
      {siteBottomTimeOverrides.length > 0 ? (
        <div className="mt-3">
          <p className="text-sm text-muted">
            {t("settings.main.dockCall.siteOverrides", {
              count: siteBottomTimeOverrides.length,
            })}
          </p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {siteBottomTimeOverrides.map((site) => (
              <li key={site.id}>
                <a
                  href={`/shop/${shopSlug}/dive-sites/${site.id}`}
                  className="font-medium text-primary hover:underline"
                >
                  {t("settings.main.dockCall.siteOverride", {
                    name: site.name,
                    count: site.minutes,
                  })}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

/** **The turnaround between departures**: one number, saved with the rest of the dock day. */
export function TurnaroundFields({ shop, t }: { shop: SettingsShop; t: StaffTranslator }) {
  return (
    <FieldGrid columns={2}>
      <Field
        label={t("settings.main.turnaround.label")}
        description={t("settings.main.turnaround.description")}
      >
        <input
          name="minTurnaroundMinutes"
          type="number"
          inputMode="numeric"
          required
          min={MIN_TURNAROUND_LIMITS.min}
          max={MIN_TURNAROUND_LIMITS.max}
          step={5}
          defaultValue={shop.minTurnaroundMinutes}
          className={`${controlClass} tabular-nums`}
        />
      </Field>
    </FieldGrid>
  );
}

/**
 * **"Crew arrive N minutes before divers"** (H-20261022-crew-arrive-before-divers): one number,
 * saved with the dock day, empty for "crew come with the divers".
 */
export function CrewLeadFields({ shop, t }: { shop: SettingsShop; t: StaffTranslator }) {
  return (
    <FieldGrid columns={2}>
      <Field
        label={t("settings.main.crewLead.label")}
        description={t("settings.main.crewLead.description")}
        hint={t("settings.main.optionalHint")}
      >
        <input
          name="crewLeadMinutes"
          type="number"
          inputMode="numeric"
          min={CREW_LEAD_LIMITS.min}
          max={CREW_LEAD_LIMITS.max}
          step={5}
          defaultValue={shop.crewLeadMinutes ?? ""}
          className={`${controlClass} tabular-nums`}
        />
      </Field>
    </FieldGrid>
  );
}

function ContactFields({
  line,
  index,
  examples = false,
  t,
}: {
  line: SettingsShop["emergencyReference"]["lines"][number] | undefined;
  index: number;
  examples?: boolean;
  t: StaffTranslator;
}) {
  return (
    <FieldGrid columns={2}>
      <Field
        label={t("settings.main.emergency.lineLabel", { n: index + 1 })}
        description={examples ? t("settings.main.emergency.lineExamples") : undefined}
        hint={t("settings.main.optionalHint")}
      >
        <input
          name={`emergencyLabel-${index}`}
          type="text"
          maxLength={80}
          defaultValue={line?.label ?? ""}
          className={controlClass}
        />
      </Field>
      <Field
        label={t("settings.main.emergency.phoneLabel", { n: index + 1 })}
        hint={t("settings.main.optionalHint")}
      >
        <input
          name={`emergencyPhone-${index}`}
          type="tel"
          maxLength={40}
          defaultValue={line?.phone ?? ""}
          className={controlClass}
        />
      </Field>
    </FieldGrid>
  );
}

function EmergencyResponseRow({
  reference,
  t,
}: {
  reference: SettingsShop["emergencyReference"];
  t: StaffTranslator;
}) {
  return (
    <DisclosureRow
      id="emergency-response"
      heading={t("settings.main.emergency.responseHeading")}
      value={
        reference.vessel || reference.shoreContact || reference.plan ? (
          <div className="space-y-2">
            {reference.vessel ? (
              <p>
                {t("settings.main.emergency.vesselLabel")}: {reference.vessel}
              </p>
            ) : null}
            {reference.shoreContact ? (
              <p>
                {t("settings.main.emergency.shoreContactLabel")}: {reference.shoreContact}
              </p>
            ) : null}
            {reference.plan ? <p className="whitespace-pre-wrap">{reference.plan}</p> : null}
          </div>
        ) : undefined
      }
    >
      <FieldGrid columns={2}>
        <Field
          label={t("settings.main.emergency.vesselLabel")}
          description={t("settings.main.emergency.vesselHint")}
          hint={t("settings.main.optionalHint")}
        >
          <input
            name="emergencyVessel"
            type="text"
            maxLength={120}
            defaultValue={reference.vessel}
            className={controlClass}
          />
        </Field>
        {/* Free text for a person to read; nothing is ever sent to it
              (owner review #4 on H-20261014-stale-roll-call-recipients). */}
        <Field
          label={t("settings.main.emergency.shoreContactLabel")}
          description={t("settings.main.emergency.shoreContactDescription")}
          hint={t("settings.main.optionalHint")}
        >
          <input
            name="emergencyShoreContact"
            type="text"
            maxLength={160}
            defaultValue={reference.shoreContact}
            className={controlClass}
          />
        </Field>
        <Field
          label={t("settings.main.emergency.planLabel")}
          className="sm:col-span-2"
          hint={t("settings.main.optionalHint")}
        >
          <textarea
            name="emergencyPlan"
            rows={4}
            maxLength={2000}
            defaultValue={reference.plan}
            className={textareaClassFor(4)}
          />
        </Field>
      </FieldGrid>
    </DisclosureRow>
  );
}

function ShoreAlertRow({
  shop,
  consent,
  consentByName,
  open,
  locale,
  t,
}: {
  shop: SettingsShop;
  consent: ShoreAlertConsent;
  consentByName: string | null;
  open: boolean;
  locale: string;
  t: StaffTranslator;
}) {
  const { consentAt, confirmedAt, onFile, waiting } = consent;
  const when = (at: Date) => formatDateTimeTz(at, locale, shop.timezone);
  // The number an alert tells the shore contact to call is the shop's own
  // phone (dive-domain re-review #2), so the shop sees which one it is.
  const phone = shop.contactPhone?.trim();
  const shoreAlertDescription = [
    t("settings.main.emergency.shoreAlertEmailDescription"),
    phone
      ? t("settings.main.emergency.shoreAlertPhone", { phone })
      : t("settings.main.emergency.shoreAlertNoPhone"),
    shop.isDemo ? t("settings.main.emergency.shoreAlertDemo") : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <DisclosureRow
      id="emergency-alerts"
      heading={t("settings.main.emergency.alertHeading")}
      open={open}
      value={
        shop.shoreAlertEmail ? (
          <div className="space-y-1">
            <p>{shop.shoreAlertEmail}</p>
            {onFile && confirmedAt ? (
              <p>
                {t("settings.main.emergency.shoreAlertConfirmed", {
                  when: when(confirmedAt),
                })}
              </p>
            ) : waiting ? (
              <p>{t("settings.main.emergency.shoreAlertWaiting")}</p>
            ) : null}
          </div>
        ) : undefined
      }
    >
      <FieldGrid columns={1}>
        <Field
          label={t("settings.main.emergency.shoreAlertEmailLabel")}
          description={shoreAlertDescription}
          hint={t("settings.main.optionalHint")}
        >
          <input
            name="shoreAlertEmail"
            type="email"
            autoComplete="off"
            maxLength={320}
            defaultValue={shop.shoreAlertEmail ?? ""}
            className={controlClass}
          />
        </Field>
        <input
          type="hidden"
          name="shoreAlertConsentFor"
          value={onFile ? (shop.shoreAlertEmail ?? "") : ""}
        />
        <ChoiceRow
          name="shoreAlertConsent"
          type="checkbox"
          defaultChecked={onFile}
          className="text-sm"
        >
          <span className="block">{t("settings.main.emergency.shoreAlertConsent")}</span>
          {onFile && consentAt ? (
            <span className="block text-xs text-muted">
              {consentByName
                ? t("settings.main.emergency.shoreAlertConsentRecorded", {
                    when: when(consentAt),
                    name: consentByName,
                  })
                : t("settings.main.emergency.shoreAlertConsentRecordedNoName", {
                    when: when(consentAt),
                  })}
            </span>
          ) : null}
        </ChoiceRow>
        {onFile && confirmedAt ? (
          <p className="text-sm text-muted">
            {t("settings.main.emergency.shoreAlertConfirmed", { when: when(confirmedAt) })}
          </p>
        ) : null}
        {waiting ? (
          <p className="text-sm text-muted">{t("settings.main.emergency.shoreAlertWaiting")}</p>
        ) : null}
        <ShoreAlertTickReset />
      </FieldGrid>
    </DisclosureRow>
  );
}

function shoreAlertConsent(shop: SettingsShop) {
  const consentAt = shop.shoreAlertConsentAt;
  const confirmedAt = shop.shoreAlertConfirmedAt;
  const onFile = shop.shoreAlertEmail !== null && consentAt !== null;
  const waiting = onFile && confirmedAt === null && !shop.isDemo;
  return { consentAt, confirmedAt, onFile, waiting };
}

type ShoreAlertConsent = ReturnType<typeof shoreAlertConsent>;
