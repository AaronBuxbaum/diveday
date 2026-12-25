import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ERROR_BOUNDARIES_WITH_COPY,
  providedNamespaces,
  providedStaffPaths,
  providerProblems,
  requiredNamespaces,
  requiredStaffPaths,
} from "./check-intl-providers.mjs";

async function fixture(files) {
  const root = await mkdtemp(path.join(tmpdir(), "intl-composition-"));
  const baseline = {
    "src/features/day/DayCard.tsx": "export function DayCard() { return <p />; }",
    "src/components/BookingPartyFields.tsx": '"use client"; const t = useTranslations("party");',
    "src/app/booking/page.tsx":
      'import { BookingPartyFields } from "@/components/BookingPartyFields"; export default function Page() { return <DiverIntlProvider namespaces={["party"]}><BookingPartyFields /></DiverIntlProvider>; }',
    ...Object.fromEntries(
      ERROR_BOUNDARIES_WITH_COPY.map((file) => [
        `src/app/${file}`,
        '"use client"; const t = useBoundaryTranslations("errorBoundary"); <ErrorBoundaryIntlProvider />;',
      ]),
    ),
  };
  for (const [file, source] of Object.entries({ ...baseline, ...files })) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), source);
  }
  return root;
}

const COMPOSED_TRIP = {
  "src/app/trip/page.tsx":
    'import { TripDetail } from "./TripDetail"; export default function Page() { return <TripDetail />; }',
  "src/app/trip/TripDetail.tsx":
    'import { TripPrices } from "./TripPrices"; export function TripDetail() { return <DiverIntlProvider namespaces={["trip"]}><TripPrices /></DiverIntlProvider>; }',
  "src/app/trip/TripPrices.tsx":
    '"use client"; export function TripPrices() { const t = useTranslations("trip"); return <span>{t("price")}</span>; }',
};

describe("providedNamespaces", () => {
  it("reads an inline list, a module-scope list, and the error boundary's one", () => {
    expect([...providedNamespaces('<DiverIntlProvider namespaces={["party", "trip"]}>')]).toEqual([
      "words",
      "party",
      "trip",
    ]);
    expect([
      ...providedNamespaces('const PAGE = ["ready"];\n<DiverIntlProvider namespaces={PAGE}>'),
    ]).toEqual(["words", "ready"]);
    expect([...providedNamespaces("<ErrorBoundaryIntlProvider>")]).toEqual(["errorBoundary"]);
    expect(providedNamespaces("<div />")).toBeNull();
  });
});

describe("requiredNamespaces", () => {
  it("reads a named namespace, and a bare call's key heads", () => {
    expect([...requiredNamespaces('useTranslations("party")')]).toEqual(["party"]);
    expect([...requiredNamespaces('useBoundaryTranslations("errorBoundary")')]).toEqual([
      "errorBoundary",
    ]);
    expect([...requiredNamespaces('const t = useTranslations();\nt("trip.title")')]).toEqual([
      "trip",
    ]);
  });
});

describe("shared server provider composition", () => {
  it("follows a rendered server composition instead of requiring the provider in page.tsx", async () => {
    const root = await fixture(COMPOSED_TRIP);
    expect((await providerProblems(root)).problems).toEqual([]);
  });

  it("still requires every namespace on that composition", async () => {
    const root = await fixture({
      ...COMPOSED_TRIP,
      "src/app/trip/TripDetail.tsx": COMPOSED_TRIP["src/app/trip/TripDetail.tsx"].replace(
        '["trip"]',
        '["booking"]',
      ),
    });
    expect((await providerProblems(root)).problems).toContainEqual(
      expect.stringContaining("provider is missing namespace(s) trip"),
    );
  });

  it("does not borrow a provider from an unrelated component in the directory", async () => {
    const root = await fixture({
      ...COMPOSED_TRIP,
      "src/app/trip/TripDetail.tsx":
        'export function TripDetail() { return <DiverIntlProvider namespaces={["trip"]}><span /></DiverIntlProvider>; }',
      "src/app/trip/page.tsx":
        'import { TripPrices } from "./TripPrices"; export default function Page() { return <TripPrices />; }',
    });
    expect((await providerProblems(root)).problems).toContainEqual(
      expect.stringContaining("no diver copy provider"),
    );
  });

  it("checks a second route that renders the same consumer without the composition", async () => {
    const root = await fixture({
      ...COMPOSED_TRIP,
      "src/app/embed/page.tsx":
        'import { TripPrices } from "../trip/TripPrices"; export default function Page() { return <TripPrices />; }',
    });
    expect((await providerProblems(root)).problems).toContainEqual(
      expect.stringContaining("no diver copy provider"),
    );
  });

  it("does not count a provider when the imported consumer renders outside it", async () => {
    const root = await fixture({
      ...COMPOSED_TRIP,
      "src/app/trip/TripDetail.tsx":
        'import { TripPrices } from "./TripPrices"; export function TripDetail() { return <><DiverIntlProvider namespaces={["trip"]}><span /></DiverIntlProvider><TripPrices /></>; }',
    });
    expect((await providerProblems(root)).problems).toContainEqual(
      expect.stringContaining("no diver copy provider"),
    );
  });

  it("recognizes a rendered server shell whose provider wraps children", async () => {
    const root = await fixture({
      ...COMPOSED_TRIP,
      "src/app/trip/page.tsx":
        'import { TripPrices } from "./TripPrices"; import { TripShell } from "./TripShell"; export default function Page() { return <TripShell><TripPrices /></TripShell>; }',
      "src/app/trip/TripShell.tsx":
        'export function TripShell({ children }) { return <DiverIntlProvider namespaces={["trip"]}>{children}</DiverIntlProvider>; }',
      "src/app/trip/TripDetail.tsx": "export const unused = true;",
    });
    expect((await providerProblems(root)).problems).toEqual([]);
  });
});

const STAFF_BOARD = {
  "src/i18n/locales/en-US/diver.json": "{}",
  "src/i18n/locales/en-US/content/sites.json": "{}",
  "src/i18n/locales/es-ES/content/sites.json": "{}",
  "src/i18n/locales/en-US/words.json": '{"busy":{"adding":"Adding"}}',
  "src/i18n/locales/en-US/staff/schedule.json":
    '{"builder":{"add":"Add","cancel":"Cancel"},"week":{"quiet":"Quiet"}}',
  "src/i18n/locales/es-ES/diver.json": "{}",
  "src/i18n/locales/es-ES/words.json": "{}",
  "src/i18n/locales/es-ES/staff/schedule.json": "{}",
  "src/app/board/page.tsx":
    'import { Board } from "./Board"; const WORDS = ["schedule.builder", "words.busy.adding"] as const; export default function Page() { return <StaffIntlProvider locale={locale} namespaces={WORDS}><Board /></StaffIntlProvider>; }',
  "src/app/board/Board.tsx":
    '"use client"; import { Row } from "./Row"; function Rows() { return <Row />; } export function Board() { const t = useStaffTranslations(); return <p>{t("schedule.builder.add")}{t("words.busy.adding")}<Rows /></p>; }',
  "src/app/board/Row.tsx":
    'import { label } from "./label"; export function Row() { const t = useStaffTranslations(); return <b>{label(t)}</b>; }',
  "src/app/board/label.ts":
    'export const label = (t: StaffTranslator) => t("schedule.builder.cancel");',
};

describe("staff copy", () => {
  it("reads the paths a provider lists and the keys a component names", () => {
    expect([
      ...providedStaffPaths('<StaffIntlProvider locale={l} namespaces={["words.busy.adding"]}>'),
    ]).toEqual(["words.busy.adding"]);
    expect(providedStaffPaths("<div />")).toBeNull();
    const keys = new Set(["schedule.builder.add", "boats.mode.shore"]);
    expect([
      ...requiredStaffPaths(
        't("schedule.builder.add"); t(`boats.mode.${mode}`); track("schedule.opened")',
        keys,
      ),
    ]).toEqual(["schedule.builder.add", "boats.mode"]);
  });

  it("accepts a section or a single message above every component that reads it", async () => {
    const root = await fixture(STAFF_BOARD);
    expect(await providerProblems(root)).toMatchObject({ problems: [], staffConsumers: 2 });
  });

  it("names a key the provider leaves out", async () => {
    const root = await fixture({
      ...STAFF_BOARD,
      "src/app/board/Board.tsx": STAFF_BOARD["src/app/board/Board.tsx"].replace(
        "schedule.builder.add",
        "schedule.week.quiet",
      ),
    });
    expect((await providerProblems(root)).problems).toEqual([
      expect.stringContaining("missing namespace(s) schedule.week.quiet"),
    ]);
  });

  it("follows a helper handed the component's translator, through an unexported child", async () => {
    const root = await fixture({
      ...STAFF_BOARD,
      "src/app/board/label.ts": STAFF_BOARD["src/app/board/label.ts"].replace(
        "schedule.builder.cancel",
        "schedule.week.quiet",
      ),
    });
    expect((await providerProblems(root)).problems).toEqual([
      expect.stringContaining("Row.tsx): provider is missing namespace(s) schedule.week.quiet"),
    ]);
  });

  it("refuses a route that renders the component with no provider", async () => {
    const root = await fixture({
      ...STAFF_BOARD,
      "src/app/other/page.tsx":
        'import { Row } from "../board/Row"; export default function Page() { return <Row />; }',
    });
    expect((await providerProblems(root)).problems).toEqual([
      expect.stringContaining("no StaffIntlProvider"),
    ]);
  });
});

it("holds a staff component under src/features to the page that renders it", async () => {
  const card = {
    "src/features/day/DayCard.tsx":
      'export function DayCard() { const t = useStaffTranslations(); return <p>{t("schedule.week.quiet")}</p>; }',
  };
  const page = (path) => ({
    "src/app/day/page.tsx": `import { DayCard } from "@/features/day/DayCard"; export default function Page() { return <StaffIntlProvider locale={locale} namespaces={["${path}"]}><DayCard /></StaffIntlProvider>; }`,
  });
  const short = await fixture({ ...STAFF_BOARD, ...card, ...page("schedule.builder") });
  expect((await providerProblems(short)).problems).toEqual([
    expect.stringContaining("missing namespace(s) schedule.week.quiet"),
  ]);
  const whole = await fixture({ ...STAFF_BOARD, ...card, ...page("schedule.week") });
  expect((await providerProblems(whole)).problems).toEqual([]);
});

describe("the app as it stands", () => {
  it("gives every client consumer of diver and staff copy a provider carrying its words", async () => {
    const { problems, consumers, staffConsumers } = await providerProblems();
    expect(problems).toEqual([]);
    expect(consumers).toBeGreaterThan(5);
    expect(staffConsumers).toBeGreaterThan(5);
  });
});
