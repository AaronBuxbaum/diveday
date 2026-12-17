// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it } from "vitest";
import PublicSiteLoading from "./s/[shopSlug]/sites/[siteSlug]/loading";
import CoursesLoading from "./shop/[shopSlug]/courses/loading";
import DiveSiteLoading from "./shop/[shopSlug]/dive-sites/[id]/loading";
import DiveSitesLoading from "./shop/[shopSlug]/dive-sites/loading";
import GearLoading from "./shop/[shopSlug]/gear/loading";
import OrdersLoading from "./shop/[shopSlug]/orders/loading";
import ScheduleBoardLoading from "./shop/[shopSlug]/schedule/board/loading";
import ExportLoading from "./shop/[shopSlug]/settings/export/loading";

afterEach(cleanup);

/** **A page whose header has doors stands them in on a phone**. */
const HEADERS_WITH_DOORS: [name: string, rows: number, Skeleton: ComponentType][] = [
  ["public dive site", 1, PublicSiteLoading],
  ["courses", 1, CoursesLoading],
  ["dive-site library", 1, DiveSitesLoading],
  ["dive-site editor", 1, DiveSiteLoading],
  ["orders", 1, OrdersLoading],
  ["data export", 1, ExportLoading],
  ["gear register", 1, GearLoading],
  ["schedule board", 2, ScheduleBoardLoading],
];

describe("a skeleton standing in for a header with actions", () => {
  it.each(HEADERS_WITH_DOORS)(
    "draws the %s header's doors below sm, %i row(s) of them",
    (_name, rows, Skeleton) => {
      const { container } = render(<Skeleton />);
      const doors = [...container.querySelectorAll(".sm\\:hidden")].filter(
        (band) =>
          band.children.length > 0 &&
          [...band.children].every((row) => row.classList.contains("h-12")),
      );
      expect(doors).toHaveLength(1);
      expect(doors[0].children).toHaveLength(rows);
    },
  );
});
