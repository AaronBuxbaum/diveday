// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MIGRATION_GUIDE_SLUGS } from "@/lib/public-site/migration-guides";
import { drawn } from "@/test/server-tree";

/** **One term column on every switching guide**. */

vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn(async () => null) }));
vi.mock("@/i18n/request", () => ({ requestLocale: vi.fn(async () => "en-US") }));
vi.mock("@/app/actions/demo", () => ({ enterDemoAction: vi.fn() }));

const { default: SpreadsheetSwitchPage } = await import("./page");
const { default: AlongsideSwitchPage } = await import("../alongside/page");
const { default: MigrationGuidePage } = await import("../[competitor]/page");

afterEach(cleanup);

const TERM_COLUMN = /^sm:grid-cols-\[([^\]_]+)_1fr\]$/;

async function termColumns(page: unknown): Promise<string[]> {
  const { container } = render((await drawn(page)) as ReactNode);
  return [...container.querySelectorAll("[class]")].flatMap((element) =>
    [...element.classList].flatMap((name) => name.match(TERM_COLUMN)?.[1] ?? []),
  );
}

function guide(competitor: string) {
  return MigrationGuidePage({ params: Promise.resolve({ competitor }) });
}

describe("the switching guides' ruled term/detail tables", () => {
  it("finds the tables it is guarding", async () => {
    const spreadsheet = await termColumns(SpreadsheetSwitchPage());
    const scope = await termColumns(guide("eve"));
    expect(scope.length).toBeGreaterThan(0);
    expect(spreadsheet.length).toBeGreaterThan(scope.length);
    expect((await termColumns(guide("fareharbor"))).length).toBeGreaterThan(scope.length);
  });

  it("start their detail column at one x: a 15rem term column from sm up", async () => {
    const pages = [
      SpreadsheetSwitchPage(),
      AlongsideSwitchPage(),
      ...MIGRATION_GUIDE_SLUGS.map(guide),
    ];
    const widths = (await Promise.all(pages.map(termColumns))).flat();
    expect(widths.length).toBeGreaterThan(0);
    expect(widths.filter((width) => width !== "15rem")).toEqual([]);
  });
});
