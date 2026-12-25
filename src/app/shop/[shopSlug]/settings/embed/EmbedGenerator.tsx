"use client";

import { useId, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { RawImage } from "@/components/ui/RawImage";
import { Select } from "@/components/ui/Select";
import { segmentClass, segmentedTrackClass } from "@/components/ui/segmented";
import { useFrameLoaded } from "@/components/use-frame-loaded";
import { useQrDataUrl } from "@/components/use-qr-data-url";
import { localeEndonym } from "@/i18n/language-labels";
import type { DiverLocale } from "@/i18n/settings";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { isOneOf } from "@/lib/platform/is-one-of";
import {
  DEFAULT_EMBED_OPTIONS,
  EMBED_KINDS,
  type EmbedKind,
  type EmbedLook,
  embedFrameUrl,
  embedSnippet,
  embedTargetUrl,
  PLATFORMS,
  type Platform,
  partnerLinkUrl,
} from "@/lib/public-site/embed-snippets";
import { EmbedKindChoices } from "./EmbedKindChoices";
import { type EmbedSubject, withKind } from "./embed-subject";
import { SnippetField } from "./SnippetField";

const FRAMED = ["calendar", "grid", "departure", "courses", "reviews"] as const;

/**
 * **The embed generator** (Harbor — ADR 20260901-diveday-reimagined, decision 2): the one place a
 * shop chooses what goes on its own website. The QR code is drawn here in the browser from the same
 * target URL, so nothing is stored for it.
 */
function sameOriginPath(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
}

export function EmbedGenerator({
  origin,
  shopSlug,
  kinds = EMBED_KINDS,
  trips,
  courses,
  locales,
  previewHost,
}: {
  origin: string;
  shopSlug: string;
  /**
   * The kinds this shop can use. Every kind but one is always on offer; the
   * reviews widget is offered only while the shop has reviews switched on, as
   * it would frame nothing otherwise (ADR 20261005-optional-shop-features).
   */
  kinds?: readonly EmbedKind[];
  trips: readonly { id: string; label: string }[];
  /** The shop's active courses, by slug, for the courses widget. */
  courses: readonly { id: string; label: string }[];
  locales: readonly DiverLocale[];
  /**
   * What the preview frame is told about "the host page" when the look is the
   * site's: the shop's own storefront colour and face, since the generator has
   * no host page to read, so the default look is the one shown.
   */
  previewHost: { brand: string | null; font: string | null };
}) {
  const t = useStaffTranslations();
  const [subject, setSubject] = useState<EmbedSubject>({ kind: "calendar", show: "" });
  const { kind, show } = subject;
  const [look, setLook] = useState<EmbedLook>("site");
  const [lang, setLang] = useState<string>("auto");
  const [partner, setPartner] = useState("");
  const kindName = useId();

  const options = { look, lang, show: show || null };
  // The QR code can point at one boat too — the counter's code for tonight's
  // night dive — so it takes the same choice as a button.
  const needsShow =
    kind === "departure" ||
    kind === "lightbox" ||
    kind === "button" ||
    kind === "qr" ||
    kind === "courses";
  // A departure card with no departure chosen renders a not-found body, so the snippet waits for
  // the choice rather than being pasted broken.
  const showMissing = kind === "departure" && !show;
  // Departures are chosen by id, courses by slug, and one select does both —
  // so the list has to change with the kind, and a choice made for one kind
  // must not survive into the other as an id the widget will 404 on.
  const choices = kind === "courses" ? courses : trips;
  const target = embedTargetUrl(origin, shopSlug, options);
  const snippet =
    kind === "qr" || kind === "partner" || showMissing
      ? null
      : embedSnippet(origin, shopSlug, kind, options, {
          button: t("settings.embed.bookButton.buttonText"),
        });
  const partnerUrl = partnerLinkUrl(origin, shopSlug, partner || "partner");
  // The preview frames this app on the host the staffer is on (`www.`), while `origin` is the
  // canonical apex the snippet must carry; an absolute apex URL is a frame-src violation.
  const frameUrl = isOneOf(FRAMED, kind)
    ? sameOriginPath(
        embedFrameUrl(
          origin,
          shopSlug,
          kind,
          { ...DEFAULT_EMBED_OPTIONS, lang, show: show || null, look },
          look === "site" ? previewHost : {},
        ),
      )
    : null;
  return (
    <div className="space-y-10">
      <SectionCard padding="lg" title={t("settings.embed.what")}>
        <div className="@container">
          <div className="grid gap-6 @4xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
            <div className="space-y-5">
              <EmbedKindChoices
                kind={kind}
                kinds={kinds}
                name={kindName}
                onChange={(next) => setSubject(withKind(subject, next))}
              />

              {needsShow ? (
                <ShowField
                  subject={subject}
                  setSubject={setSubject}
                  missing={showMissing}
                  choices={choices}
                />
              ) : null}

              {kind === "partner" ? (
                <Field
                  label={t("settings.embed.partnerName")}
                  hint={t("settings.main.optionalHint")}
                >
                  <input
                    type="text"
                    value={partner}
                    onChange={(event) => setPartner(event.target.value)}
                    placeholder={t("settings.embed.partnerPlaceholder")}
                    maxLength={60}
                    className={controlClass}
                  />
                </Field>
              ) : null}

              {kind !== "qr" && kind !== "partner" ? (
                // **One column.** Side by side in this 26rem column each field had 200px, and the
                // select cut "Follow the visitor's browser" at "br"; the 54px Look track also stood
                // beside the 44px select.
                <LookAndLanguage
                  look={look}
                  setLook={setLook}
                  lang={lang}
                  setLang={setLang}
                  locales={locales}
                />
              ) : null}
            </div>

            {!showMissing ? (
              <EmbedPreview
                kind={kind}
                frameUrl={frameUrl}
                frameKey={`${kind}-${show}-${lang}-${look}`}
                target={target}
                partnerUrl={partnerUrl}
                shopSlug={shopSlug}
              />
            ) : null}
          </div>
        </div>
      </SectionCard>

      <SnippetCards partnerUrl={kind === "partner" ? partnerUrl : null} snippet={snippet} />
    </div>
  );
}

function QrPreview({ target, shopSlug }: { target: string; shopSlug: string }) {
  const t = useStaffTranslations();
  const qr = useQrDataUrl(target);
  return (
    <div className="flex flex-col items-center gap-3 py-4">
      {qr ? (
        <>
          <RawImage src={qr} alt={t("settings.embed.qrAlt")} width={240} height={240} />
          <a
            href={qr}
            download={`diveday-${shopSlug}.png`}
            className={buttonClass({ variant: "secondary" })}
          >
            {t("settings.embed.qrDownload")}
          </a>
        </>
      ) : null}
      <p className="break-all text-center text-xs text-muted">{target}</p>
    </div>
  );
}

function SnippetCards({
  partnerUrl,
  snippet,
}: {
  partnerUrl: string | null;
  snippet: string | null;
}) {
  const t = useStaffTranslations();
  const [platform, setPlatform] = useState<Platform>("html");
  const groupName = useId();
  if (partnerUrl !== null) {
    return (
      <SectionCard padding="lg" title={t("settings.embed.partnerLink")}>
        <SnippetField
          label={t("settings.embed.partnerLinkField")}
          rows={2}
          snippet={partnerUrl}
          copyLabel={t("settings.embed.snippetField.copy")}
          copiedLabel={t("words.did.copied")}
          failedLabel={t("settings.embed.snippetField.failed")}
        />
      </SectionCard>
    );
  }
  if (!snippet) return null;
  return (
    <SectionCard padding="lg" title={t("settings.embed.snippet")}>
      <div className="mb-4 flex flex-wrap gap-2">
        {PLATFORMS.map((p) => (
          <label
            key={p}
            className={`inline-flex min-h-11 cursor-pointer items-center rounded-full border px-3 text-sm font-medium has-[:focus-visible]:focus-ring ${
              platform === p ? "border-primary bg-primary-tint" : "border-border bg-surface"
            }`}
          >
            <input
              type="radio"
              name={`${groupName}-platform`}
              value={p}
              checked={platform === p}
              onChange={() => setPlatform(p)}
              className="sr-only"
            />
            {t(`settings.embed.platforms.${p}.name`)}
          </label>
        ))}
      </div>
      <p className="mb-4 text-sm text-muted">{t(`settings.embed.platforms.${platform}.note`)}</p>
      <SnippetField
        label={t("settings.embed.code")}
        rows={3}
        snippet={snippet}
        copyLabel={t("settings.embed.snippetField.copy")}
        copiedLabel={t("words.did.copied")}
        failedLabel={t("settings.embed.snippetField.failed")}
      />
    </SectionCard>
  );
}

function LookAndLanguage({
  look,
  setLook,
  lang,
  setLang,
  locales,
}: {
  look: EmbedLook;
  setLook: (look: EmbedLook) => void;
  lang: string;
  setLang: (lang: string) => void;
  locales: readonly DiverLocale[];
}) {
  const t = useStaffTranslations();
  const ids = { look: useId(), language: useId() };
  return (
    <FieldGrid columns={1}>
      <Field
        label={t("settings.embed.look")}
        hint={look === "site" ? t("settings.embed.lookNote") : undefined}
        group
      >
        <div className={`${segmentedTrackClass}`}>
          {(["site", "light"] as const).map((value) => (
            <label
              key={value}
              className={`flex min-h-11 flex-1 cursor-pointer items-center justify-center px-3 text-sm has-[:focus-visible]:focus-ring ${segmentClass(
                { selected: look === value },
              )}`}
            >
              <input
                type="radio"
                name={`${ids.look}-look`}
                value={value}
                checked={look === value}
                onChange={() => setLook(value)}
                className="sr-only"
              />
              {value === "site" ? t("settings.embed.lookSite") : t("settings.embed.lookLight")}
            </label>
          ))}
        </div>
      </Field>
      <Field label={t("settings.embed.language")} htmlFor={ids.language}>
        <Select
          id={ids.language}
          value={lang}
          onChange={(event) => setLang(event.target.value)}
          className={`${controlClass}`}
        >
          <option value="auto">{t("settings.embed.languageAuto")}</option>
          {locales.map((locale) => (
            <option key={locale} value={locale}>
              {localeEndonym(locale)}
            </option>
          ))}
        </Select>
      </Field>
    </FieldGrid>
  );
}

function ShowField({
  subject,
  setSubject,
  missing,
  choices,
}: {
  subject: EmbedSubject;
  setSubject: (subject: EmbedSubject) => void;
  missing: boolean;
  choices: readonly { id: string; label: string }[];
}) {
  const t = useStaffTranslations();
  const { kind, show } = subject;
  return (
    <Field
      label={t("settings.embed.shows")}
      description={missing ? t("settings.embed.showRequired") : undefined}
    >
      <Select
        value={show}
        onChange={(event) => setSubject({ kind, show: event.target.value })}
        className={controlClass}
        required={kind === "departure"}
      >
        <option value="">
          {kind === "departure"
            ? t("settings.embed.showDeparture")
            : kind === "courses"
              ? t("settings.embed.showAllCourses")
              : t("settings.embed.showEverything")}
        </option>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function EmbedPreview({
  kind,
  frameUrl,
  frameKey,
  target,
  partnerUrl,
  shopSlug,
}: {
  kind: EmbedKind;
  frameUrl: string | null;
  frameKey: string;
  target: string;
  partnerUrl: string;
  shopSlug: string;
}) {
  const t = useStaffTranslations();
  const { frameRef, loaded: frameLoaded, onLoad } = useFrameLoaded(frameKey, frameUrl);
  // Every other preview is drawn at once; a framed widget waits for its load.
  const previewDrawn = !isOneOf(FRAMED, kind) || frameLoaded;

  return (
    <div className="@container">
      <p className={`mb-2 text-sm font-medium ${previewDrawn ? "" : "sr-only"}`}>
        {t("settings.embed.preview")}
      </p>
      <div
        className={previewDrawn ? "rounded-panel border border-border bg-surface-sunken p-3" : ""}
      >
        {isOneOf(FRAMED, kind) ? (
          // Under 28rem (a phone) the widget is not drawn small: it
          // opens at full size in a tab of its own instead.
          <>
            <iframe
              ref={frameRef}
              key={frameKey}
              title={t("settings.embed.preview")}
              src={frameUrl ?? undefined}
              onLoad={onLoad}
              className={`hidden w-full rounded-lg border-0 bg-surface @md:block ${
                frameLoaded ? "h-[480px]" : "pointer-events-none h-0 opacity-0"
              }`}
            />
            <div className="flex items-center justify-center py-8 @md:hidden">
              <a
                href={frameUrl ?? undefined}
                target="_blank"
                rel="noopener"
                className={buttonClass({ variant: "secondary" })}
              >
                {t("settings.embed.openPreview")}
              </a>
            </div>
          </>
        ) : kind === "qr" ? (
          <QrPreview target={target} shopSlug={shopSlug} />
        ) : kind === "partner" ? (
          <p className="break-all py-4 text-sm">{partnerUrl}</p>
        ) : (
          <div className="flex items-center justify-center py-8">
            <a href={target} target="_blank" rel="noopener" className={buttonClass()}>
              {t("settings.embed.bookButton.buttonText")}
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
