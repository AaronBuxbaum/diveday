"use client";

import { useEffect, useId, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { segmentClass, segmentedTrackClass } from "@/components/ui/segmented";
import { localeEndonym } from "@/i18n/language-labels";
import type { DiverLocale } from "@/i18n/settings";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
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
import { SnippetField } from "./SnippetField";

const FRAMED = new Set<EmbedKind>(["calendar", "grid", "departure", "courses", "reviews"]);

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
  const [kind, setKind] = useState<EmbedKind>("calendar");
  const [show, setShow] = useState<string>("");
  const [look, setLook] = useState<EmbedLook>("site");
  const [lang, setLang] = useState<string>("auto");
  const [platform, setPlatform] = useState<Platform>("html");
  const [partner, setPartner] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  // Which frame has finished loading.
  const [loadedFrame, setLoadedFrame] = useState<string | null>(null);
  const previewFrameRef = useRef<HTMLIFrameElement>(null);
  const ids = { kind: useId(), look: useId(), language: useId() };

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
  const frameUrl = FRAMED.has(kind)
    ? sameOriginPath(
        embedFrameUrl(
          origin,
          shopSlug,
          kind as "calendar" | "grid" | "departure" | "courses" | "reviews",
          { ...DEFAULT_EMBED_OPTIONS, lang, show: show || null, look },
          look === "site" ? previewHost : {},
        ),
      )
    : null;
  const frameKey = `${kind}-${show}-${lang}-${look}`;
  const frameLoaded = loadedFrame === frameKey;
  // Every other preview is drawn at once; a framed widget waits for its load.
  const previewDrawn = !FRAMED.has(kind) || frameLoaded;

  // A same-origin frame can finish before this Client Component hydrates,
  // before React has attached its onLoad handler. Check once after hydration
  // and listen natively for loads that finish after the effect runs.
  useEffect(() => {
    const frame = previewFrameRef.current;
    if (!frame || !frameUrl) return;
    const expectedPath = new URL(frameUrl, window.location.href).pathname;
    const markLoaded = () => {
      try {
        const document = frame.contentDocument;
        if (
          document?.readyState === "complete" &&
          new URL(document.URL).pathname === expectedPath
        ) {
          setLoadedFrame(frameKey);
        }
      } catch {
        // Cross-origin frames keep using the onLoad event below.
      }
    };
    markLoaded();
    frame.addEventListener("load", markLoaded);
    return () => frame.removeEventListener("load", markLoaded);
  }, [frameKey, frameUrl]);

  useEffect(() => {
    if (kind !== "qr") return;
    let cancelled = false;
    void import("qrcode").then(async (QRCode) => {
      const url = await QRCode.toDataURL(target, { margin: 1, width: 240 });
      if (!cancelled) setQr(url);
    });
    return () => {
      cancelled = true;
    };
  }, [kind, target]);

  return (
    <div className="space-y-10">
      <SectionCard padding="lg" title={t("settings.embed.what")}>
        <div className="@container">
          <div className="grid gap-6 @4xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
            <div className="space-y-5">
              <EmbedKindChoices
                kind={kind}
                kinds={kinds}
                name={ids.kind}
                onChange={(next) => {
                  // Trip ids and course slugs share a selector; crossing the boundary clears it.
                  if ((next === "courses") !== (kind === "courses")) setShow("");
                  setKind(next);
                }}
              />

              {needsShow ? (
                <Field
                  label={t("settings.embed.shows")}
                  description={showMissing ? t("settings.embed.showRequired") : undefined}
                >
                  <select
                    value={show}
                    onChange={(event) => setShow(event.target.value)}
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
                  </select>
                </Field>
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
                          {value === "site"
                            ? t("settings.embed.lookSite")
                            : t("settings.embed.lookLight")}
                        </label>
                      ))}
                    </div>
                  </Field>
                  <Field label={t("settings.embed.language")} htmlFor={ids.language}>
                    <select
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
                    </select>
                  </Field>
                </FieldGrid>
              ) : null}
            </div>

            {!showMissing ? (
              <div className="@container">
                <p className={`mb-2 text-sm font-medium ${previewDrawn ? "" : "sr-only"}`}>
                  {t("settings.embed.preview")}
                </p>
                <div
                  className={
                    previewDrawn ? "rounded-panel border border-border bg-surface-sunken p-3" : ""
                  }
                >
                  {FRAMED.has(kind) ? (
                    // Under 28rem (a phone) the widget is not drawn small: it
                    // opens at full size in a tab of its own instead.
                    <>
                      <iframe
                        ref={previewFrameRef}
                        key={frameKey}
                        title={t("settings.embed.preview")}
                        src={frameUrl ?? undefined}
                        onLoad={() => setLoadedFrame(frameKey)}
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
                    <div className="flex flex-col items-center gap-3 py-4">
                      {qr ? (
                        <>
                          {/* biome-ignore lint/performance/noImgElement: a data URL drawn in the browser */}
                          <img src={qr} alt={t("settings.embed.qrAlt")} width={240} height={240} />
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
            ) : null}
          </div>
        </div>
      </SectionCard>

      <SnippetCards
        partnerUrl={kind === "partner" ? partnerUrl : null}
        snippet={snippet}
        platform={platform}
        onPlatformChange={setPlatform}
      />
    </div>
  );
}

function SnippetCards({
  partnerUrl,
  snippet,
  platform,
  onPlatformChange,
}: {
  partnerUrl: string | null;
  snippet: string | null;
  platform: Platform;
  onPlatformChange: (platform: Platform) => void;
}) {
  const t = useStaffTranslations();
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
              onChange={() => onPlatformChange(p)}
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
