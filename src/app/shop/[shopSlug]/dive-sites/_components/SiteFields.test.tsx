// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { TideStationEcho } from "@/features/sites/tide-stations";
import { staffTranslator } from "@/i18n/staff-messages";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { instance } from "@/test/narrow";
import { renderStaff } from "@/test/staff-intl";
import { SiteFields, type SiteFieldValues } from "./SiteFields";
import { FAR } from "./site-fields-test-fixtures";

afterEach(cleanup);

const t = staffTranslator("en-US");

function renderFields(
  tideStation?: TideStationEcho | null,
  depthUnit: DepthUnit = "meters",
  locale: "en-US" | "es-ES" = "en-US",
  values?: SiteFieldValues,
  /** The edit page's caption over the specialty boxes; the new-site form passes none. */
  requiredSpecialtiesLabel?: string,
) {
  const translator = locale === "en-US" ? t : staffTranslator(locale);
  renderStaff(
    <form>
      <SiteFields
        t={translator}
        depthUnit={depthUnit}
        tideStation={tideStation}
        values={values}
        certificationDescription="Who can dive this site."
        requiredSpecialtiesLabel={requiredSpecialtiesLabel}
        marineLifeCatalog={[]}
        locale={locale}
        timezone="America/New_York"
      />
    </form>,
    locale,
  );
}

/** **A helper sentence is a description under its control, never a hint on its caption**. */
describe("SiteFields — help under the control (K-418)", () => {
  const describedBy = (control: Element | null) =>
    document.getElementById(control?.getAttribute("aria-describedby") ?? "");

  it("puts the NOAA station's help under the box, with its link", () => {
    renderFields(null);
    const input = instance(document.querySelector('input[name="tideStationId"]'), HTMLInputElement);
    const caption = input.labels?.[0];
    expect(caption?.textContent).toBe(`NOAA tide station ${t("diveSites.form.optionalHint")}`);
    expect(caption?.querySelector("a")).toBeNull();
    const help = describedBy(input);
    expect(help?.textContent).toContain("The list covers US waters only.");
    expect(help?.querySelector("a")).toHaveAttribute(
      "href",
      "https://tidesandcurrents.noaa.gov/tide_predictions.html",
    );
  });

  it("keeps the station NOAA answered for under the help, in the same description", () => {
    renderFields(FAR);
    const help = describedBy(document.querySelector('input[name="tideStationId"]'));
    expect(help?.textContent).toContain("The list covers US waters only.");
    expect(help?.textContent).toContain("8723970 · Vaca Key, FL");
  });

  it("puts the conservation note's sentence under its box", () => {
    renderFields(null);
    const box = instance(
      document.querySelector('textarea[name="conservationNote"]'),
      HTMLTextAreaElement,
    );
    expect(box.labels?.[0]?.textContent).toBe(
      `Conservation note ${t("diveSites.form.optionalHint")}`,
    );
    expect(describedBy(box)?.textContent).toBe(t("diveSites.form.conservationNoteHint"));
  });

  it("keeps only (optional) on a caption, and its sentence under the box", () => {
    renderFields(null);
    const fields = [
      ["maxDepth", "diveSites.form.maxDepthMetersLabel", "diveSites.form.maxDepthHint"],
      [
        "expectedBottomTime",
        "diveSites.form.expectedBottomTimeLabel",
        "diveSites.form.expectedBottomTimeHint",
      ],
      [
        "fieldGuideTipsHeading",
        "diveSites.form.tipsHeadingLabel",
        "diveSites.form.tipsHeadingHint",
      ],
    ] as const;
    for (const [name, label, sentence] of fields) {
      const box = instance(document.querySelector(`input[name="${name}"]`), HTMLInputElement);
      expect(box.labels?.[0]?.textContent).toBe(`${t(label)} ${t("diveSites.form.optionalHint")}`);
      expect(describedBy(box)?.textContent).toBe(t(sentence));
      expect(t(sentence)).not.toMatch(/^\(|\)$/);
    }
  });
});

/** The field guide is a Features switch: off, its section and its fields are not drawn. */
describe("SiteFields with the field guide off", () => {
  it("draws no field-guide section, so the form posts no species and no tips heading", () => {
    renderStaff(
      <form>
        <SiteFields
          t={t}
          depthUnit="meters"
          certificationDescription="Who can dive this site."
          marineLifeCatalog={[]}
          locale="en-US"
          timezone="America/New_York"
          fieldGuideOn={false}
        />
      </form>,
    );
    const form = document.querySelector("form");
    expect(form?.querySelector('[name="creatures"]')).toBeNull();
    expect(form?.querySelector('[name="fieldGuideTipsHeading"]')).toBeNull();
    expect(form?.querySelector('[name="name"]')).not.toBeNull();
  });

  it("draws both while on", () => {
    renderFields();
    const form = document.querySelector("form");
    expect(form?.querySelector('[name="creatures"]')).not.toBeNull();
    expect(form?.querySelector('[name="fieldGuideTipsHeading"]')).not.toBeNull();
  });
});
