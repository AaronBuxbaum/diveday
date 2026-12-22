import type { ReactNode } from "react";
import { FlashParams } from "@/components/FlashParams";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { proseLinkClass } from "@/components/ui/button";
import { cardSummaryClass, SectionCard } from "@/components/ui/card";
import { SummaryCaret } from "@/components/ui/disclosure";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { type StaffMessageKey, type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { getMigrationGuide } from "@/lib/public-site/migration-guides";
import { IMPORT_HONESTY_TABLE, type ImportScopeRowId } from "@/lib/records/import";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { settingsPaneClass } from "../_components/settings-pane";
import { DiveSiteImportPanel } from "./DiveSiteImportPanel";
import { GearImportPanel } from "./GearImportPanel";
import { ImportKindTabs } from "./ImportKindTabs";
import { ImportWizard, type ImportWizardAssist } from "./ImportWizard";
import { importAssists } from "./import-assists";
import { WebsiteSetupTab } from "./WebsiteSetupTab";

/**
 * **One Import page, a tab per kind of file**: divers, gear history, dive sites and the website.
 */
const IMPORT_TABS = ["divers", "gear", "dive-sites", "website"] as const;

const EXISTING_IMPORT_MESSAGES = ["gear.import.existing", "words.busy.importing"] as const;

type ImportTab = (typeof IMPORT_TABS)[number];

function importTab(what: string | undefined): ImportTab {
  return IMPORT_TABS.find((tab) => tab === what) ?? "divers";
}

/**
 * This surface's words for {@link IMPORT_HONESTY_TABLE}'s rows — the staff bundle's map, mirroring
 * the diver-bundle `IMPORT_SCOPE_ROW_KEYS` the /switching pages use (one bundle per surface; the
 * table's rows and buckets stay the single source in src/lib/records/import/).
 */
const SCOPE_ROW_KEYS: Record<ImportScopeRowId, { what: StaffMessageKey; detail: StaffMessageKey }> =
  {
    contact: {
      what: "settings.import.scopeTable.contact.what",
      detail: "settings.import.scopeTable.contact.detail",
    },
    emergencyContact: {
      what: "settings.import.scopeTable.emergencyContact.what",
      detail: "settings.import.scopeTable.emergencyContact.detail",
    },
    diveInsurance: {
      what: "settings.import.scopeTable.diveInsurance.what",
      detail: "settings.import.scopeTable.diveInsurance.detail",
    },
    rentalSizes: {
      what: "settings.import.scopeTable.rentalSizes.what",
      detail: "settings.import.scopeTable.rentalSizes.detail",
    },
    certificationCard: {
      what: "settings.import.scopeTable.certificationCard.what",
      detail: "settings.import.scopeTable.certificationCard.detail",
    },
    specialtyCards: {
      what: "settings.import.scopeTable.specialtyCards.what",
      detail: "settings.import.scopeTable.specialtyCards.detail",
    },
    nitrox: {
      what: "settings.import.scopeTable.nitrox.what",
      detail: "settings.import.scopeTable.nitrox.detail",
    },
    signedWaivers: {
      what: "settings.import.scopeTable.signedWaivers.what",
      detail: "settings.import.scopeTable.signedWaivers.detail",
    },
    waiverDocuments: {
      what: "settings.import.scopeTable.waiverDocuments.what",
      detail: "settings.import.scopeTable.waiverDocuments.detail",
    },
    role: {
      what: "settings.import.scopeTable.role.what",
      detail: "settings.import.scopeTable.role.detail",
    },
    cardOnFile: {
      what: "settings.import.scopeTable.cardOnFile.what",
      detail: "settings.import.scopeTable.cardOnFile.detail",
    },
    pastVisits: {
      what: "settings.import.scopeTable.pastVisits.what",
      detail: "settings.import.scopeTable.pastVisits.detail",
    },
    paymentHistory: {
      what: "settings.import.scopeTable.paymentHistory.what",
      detail: "settings.import.scopeTable.paymentHistory.detail",
    },
    serviceHistory: {
      what: "settings.import.scopeTable.serviceHistory.what",
      detail: "settings.import.scopeTable.serviceHistory.detail",
    },
    diverNotes: {
      what: "settings.import.scopeTable.diverNotes.what",
      detail: "settings.import.scopeTable.diverNotes.detail",
    },
  };

/**
 * **Only the exception wears a chip.** The card is headed "What comes across" and fourteen of its
 * fifteen rows do, so a green "Comes across" pill on each would reprint the group's own fact
 * fifteen times (principle 9).
 */
function staysBehindChip(t: StaffTranslator): { label: string; className: string } {
  return {
    label: t("settings.import.scopeChip.staysBehind"),
    // `bg-surface`, not the `bg-surface-sunken` the /switching guides use for this same chip: the
    // rows here are themselves sunken, so a sunken chip was drawn in the exact colour of the row
    // behind it and read as bare grey text.
    className: "bg-surface text-muted",
  };
}

/** A link to one of the /switching guides, opened beside the import. */
function switchingGuide(guide: string) {
  return (chunks: ReactNode) => (
    <a href={`/switching/${guide}`} target="_blank" rel="noreferrer" className={proseLinkClass}>
      {chunks}
    </a>
  );
}

/** The Divers tab: import first, then the complete source/provenance reference. */
function diversTab({
  t,
  shopSlug,
  locale,
  staysBehind,
  timeZone,
  guide,
  assist,
}: {
  t: StaffTranslator;
  shopSlug: string;
  locale: string;
  staysBehind: { label: string; className: string };
  timeZone: string;
  /** The switching guide the shop arrived from (a guide's button, or the first-run step). */
  guide: { slug: string; competitor: string } | null;
  assist: ImportWizardAssist | undefined;
}) {
  return (
    <>
      <p className="mb-6 text-sm text-muted">
        {guide
          ? t.rich("settings.import.comingFromGuide", {
              system: guide.competitor,
              guide: switchingGuide(guide.slug),
            })
          : t.rich("settings.import.comingFrom", {
              eve: switchingGuide("eve"),
              diveshop360: switchingGuide("diveshop360"),
              spreadsheet: switchingGuide("spreadsheet"),
            })}
      </p>

      <div className="space-y-10">
        <p className="text-sm text-muted">{t("settings.import.importantExclusions")}</p>
        <StaffIntlProvider
          locale={locale}
          timeZone={timeZone}
          namespaces={[
            "settings.import.wizard",
            "settings.import.issues",
            "settings.import.errors",
            "assistsFront.import",
            "words.busy.importing",
          ]}
        >
          <ImportWizard
            diversHref={`/shop/${shopSlug}/divers`}
            intro={t.rich("settings.import.wizard.intro", {
              mono: (chunks) => <span className="font-mono">{chunks}</span>,
            })}
            sourceSystem={guide?.competitor}
            locale={locale}
            timeZone={timeZone}
            assist={assist}
          />
        </StaffIntlProvider>
        <SectionCard as="details" padding="none" className="group/reference">
          <summary
            className={cardSummaryClass({ className: "min-h-11 justify-between p-5 sm:p-6" })}
          >
            {t("settings.import.comesAcross.heading")}
            <SummaryCaret className="size-4 text-muted group-open/reference:rotate-90" />
          </summary>
          <div className="border-t border-border p-5 sm:p-6">
            <ul className="space-y-2">
              {IMPORT_HONESTY_TABLE.map((row) => (
                <li
                  key={row.id}
                  className="grid gap-1 rounded-inset bg-surface-sunken px-4 py-3 sm:grid-cols-[10rem_7rem_1fr] sm:items-baseline sm:gap-3"
                >
                  <span className="font-medium text-foreground">
                    {t(SCOPE_ROW_KEYS[row.id].what)}
                  </span>
                  {row.scope === "stays-behind" ? (
                    <span>
                      <span
                        className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${staysBehind.className}`}
                      >
                        {staysBehind.label}
                      </span>
                    </span>
                  ) : null}
                  <span className="text-sm text-muted sm:col-start-3">
                    {t(SCOPE_ROW_KEYS[row.id].detail)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </SectionCard>
      </div>
    </>
  );
}

/**
 * The intake side of the portability wedge (ADR 20260723-contact-importer): bring a shop's people,
 * cards, and sizes in from a CSV — and say plainly, up front, what does and doesn't come across.
 */
export async function ImportPageBody({
  surface: { shop, db, session },
  params: { shopSlug },
  searchParams: { what, notice, from },
}: StaffPageBodyProps<{ shopSlug: string }, { what?: string; notice?: string; from?: string }>) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const staysBehind = staysBehindChip(t);
  const base = `/shop/${shopSlug}/settings/import`;
  const assists = await importAssists(db, shop.id, session.user.personId);
  const tab = assists.tab(importTab(what));
  const timeZone = shop.timezone ?? "UTC";

  return (
    <main className={settingsPaneClass()}>
      <FlashParams params={["notice"]} />
      <ShopPageHeader eyebrow={t("settings.main.eyebrow")} title={t("settings.data.import")} />

      <ImportKindTabs t={t} base={base} current={tab} website={assists.website} />

      {tab === "gear" ? (
        <div className="space-y-6">
          <StaffIntlProvider
            locale={locale}
            timeZone={timeZone}
            namespaces={EXISTING_IMPORT_MESSAGES}
          >
            <GearImportPanel t={t} />
          </StaffIntlProvider>
        </div>
      ) : tab === "website" ? (
        <WebsiteSetupTab db={db} shop={shop} t={t} locale={locale} notice={notice} />
      ) : tab === "dive-sites" ? (
        <div className="space-y-6">
          <StaffIntlProvider
            locale={locale}
            timeZone={timeZone}
            namespaces={EXISTING_IMPORT_MESSAGES}
          >
            <DiveSiteImportPanel t={t} />
          </StaffIntlProvider>
        </div>
      ) : (
        diversTab({
          t,
          shopSlug,
          locale,
          staysBehind,
          timeZone,
          assist: assists.wizard,
          guide: from ? getMigrationGuide(from) : null,
        })
      )}
    </main>
  );
}
