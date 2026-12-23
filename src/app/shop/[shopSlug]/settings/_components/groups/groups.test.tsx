import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { ChoiceRow } from "@/components/ui/form";
import type { AppDb } from "@/db/client";
import { listShopStaff } from "@/features/accounts/staff-accounts";
import { staffTranslator } from "@/i18n/staff-messages";
import { fileScopedShopContext } from "@/test/db";
import { findElements, hrefsIn } from "@/test/jsx-inspect";
import { SETTINGS_GROUPS } from "../../settings-groups";
import { SettingsRow } from "../SettingsRows";
import {
  BasicsGroup,
  BookingsGroup,
  DataGroup,
  FeaturesGroup,
  MessagesGroup,
  MoneyGroup,
  ShopGroup,
  TeamGroup,
  WebsiteGroup,
} from "./groups";
import { SettingsGroup, type SettingsView } from "./kit";
import { searchListingRow } from "./shop-rows";

const ctx = fileScopedShopContext();

async function viewFor(): Promise<{ db: AppDb; view: SettingsView; personId: string }> {
  const { db, shop } = ctx;
  const owner = (await listShopStaff(db, shop.id)).find((staff) => staff.roles.includes("owner"));
  if (!owner) throw new Error("the seed has no owner");
  const t = staffTranslator("en-US");
  return {
    db,
    personId: owner.personId,
    view: {
      shop,
      shopSlug: shop.slug,
      t,
      locale: "en-US",
      banner: undefined,
      activeSection: null,
      notSet: t("settings.main.summary.notSet"),
    },
  };
}

/** The group's id and the section ids of the rows it drew. */
function shape(element: ReactElement) {
  const [group] = findElements<{ group: { id: string } }>(element, SettingsGroup);
  const rows = findElements<{ sectionId?: string }>(element, SettingsRow).flatMap((row) =>
    row.props.sectionId ? [row.props.sectionId] : [],
  );
  return { id: group?.props.group.id, rows };
}

const basicsGroup = (
  view: SettingsView,
  { hasBoatDiving = true, all = true }: { hasBoatDiving?: boolean; all?: boolean } = {},
) =>
  BasicsGroup({
    view: { ...view, shop: { ...view.shop, hasBoatDiving } },
    canPayments: all,
    canManageTeam: all,
    canManageWaivers: all,
    hasPricedRecords: false,
    currencyMismatch: null,
    boatsWithoutRadioIdentity: 0,
    account: null,
    connectConfigured: false,
  });

const shopGroup = (view: SettingsView) => ShopGroup({ view, addressLookupEnabled: false });

describe("each settings group renders as its own component", () => {
  it("draws every group under its registered id, with its own rows", async () => {
    const { db, view, personId } = await viewFor();
    const rendered = [
      basicsGroup(view),
      shopGroup(view),
      TeamGroup({ view, canManageTeam: true }),
      BookingsGroup({ view, canPayments: true }),
      MoneyGroup({
        view,
        canPayments: true,
        canViewBilling: true,
      }),
      MessagesGroup({ view, canManageMessaging: true }),
      WebsiteGroup({ view }),
      FeaturesGroup({ view }),
      await DataGroup({ view, db, personId, canExport: true, canImport: true }),
    ].map(shape);

    // Basics, seven groups and Features, in the registry's order.
    expect(rendered.map((group) => group.id)).toEqual(SETTINGS_GROUPS.map((group) => group.id));
    expect(SETTINGS_GROUPS).toHaveLength(9);
    // The set-once rows (season, listing) live with the shop.
    expect(rendered[1]?.rows).toEqual(["juniorBuddy", "address", "season", "searchListing"]);
    expect(rendered[0]?.rows).toEqual(["contact", "timezone", "units", "stripe"]);
    expect(rendered[2]?.rows).toEqual(["crewSchedule"]);
    // No on/off switch is a row any more: they are all on the Features page.
    expect(rendered[3]?.rows).toEqual(["certCheck", "packing"]);
    expect(rendered[4]?.rows).toEqual(["passThrough", "buddyCredit"]);
    expect(rendered[5]?.rows).toEqual(["deskHours", "reviewLink"]);
    expect(rendered[6]?.rows).toEqual(["shopPhotos"]);
    expect(rendered[7]?.rows).toEqual([]);
    expect(hrefsIn(FeaturesGroup({ view }))).toEqual([`/shop/${view.shopSlug}/settings/features`]);
    expect(rendered[8]?.rows).toEqual([]);
  });

  it("keeps the registers beside the shop, and the shop's own mail out of Messages", async () => {
    const { view } = await viewFor();
    const base = `/shop/${view.shopSlug}`;
    expect(hrefsIn(shopGroup(view))).toEqual([
      `${base}/settings/emergency-reference`,
      `${base}/trip-tags`,
      `${base}/safety-checklist`,
    ]);
    // A shop that does not dive from a boat has no fleet page, so no door.
    expect(hrefsIn(basicsGroup(view))).toContain(`${base}/boats`);
    expect(hrefsIn(basicsGroup(view, { hasBoatDiving: false }))).not.toContain(`${base}/boats`);
    // `/me/email` is the reader's own (My account), not a shop setting.
    expect(hrefsIn(MessagesGroup({ view, canManageMessaging: true }))).toEqual([
      `${base}/settings/whatsapp`,
    ]);
  });

  it("shows only the Your data doors this reader may use", async () => {
    const { db, view, personId } = await viewFor();
    const base = `/shop/${view.shopSlug}/settings`;
    expect(
      hrefsIn(await DataGroup({ view, db, personId, canExport: true, canImport: true })),
    ).toEqual([`${base}/export`, `${base}/backups`, `${base}/import`, `${base}/integrations`]);
    expect(
      hrefsIn(await DataGroup({ view, db, personId, canExport: false, canImport: true })),
    ).toEqual([`${base}/import`, `${base}/integrations`]);
    expect(
      hrefsIn(await DataGroup({ view, db, personId, canExport: false, canImport: false })),
    ).toEqual([`${base}/integrations`]);
  });

  it("hides what its gates hide", async () => {
    const { view } = await viewFor();
    const base = `/shop/${view.shopSlug}`;
    const basics = basicsGroup(view, { all: false });
    expect(shape(basics).rows).toEqual(["contact", "timezone", "units"]);
    expect(hrefsIn(basics)).not.toContain(`${base}/settings/team`);
    expect(hrefsIn(basics)).not.toContain(`${base}/settings/waivers`);
    const money = MoneyGroup({
      view,
      canPayments: false,
      canViewBilling: false,
    });
    expect(shape(money).rows).toEqual([]);
    expect(hrefsIn(money)).not.toContain(`${base}/settings/billing`);
    expect(
      hrefsIn(
        MoneyGroup({
          view,
          canPayments: true,
          canViewBilling: true,
        }),
      ),
    ).toContain(`${base}/settings/billing`);

    // The activity log needs no gate of its own here: the hub is already owner and manager reading,
    // the log's own set, and the page re-checks.
    const team = TeamGroup({ view, canManageTeam: false });
    expect(shape(team).rows).toEqual([]);
    expect(hrefsIn(team)).toEqual([`${base}/settings/activity`]);

    // The Rentals door is payment-settings work.
    const noPayments = BookingsGroup({ view, canPayments: false });
    expect(hrefsIn(noPayments)).not.toContain(`${base}/settings/rentals`);

    // Card checks is one row with its try-it inside: no page to link to.
    expect(hrefsIn(noPayments).some((href) => href.includes("cert-checks"))).toBe(false);

    const messages = MessagesGroup({ view, canManageMessaging: false });
    expect(hrefsIn(messages)).not.toContain(`${base}/settings/whatsapp`);
  });
});

it("shows the enforced demo search policy without an ineffective control", async () => {
  const { view } = await viewFor();
  const demo = searchListingRow({
    ...view,
    shop: { ...view.shop, isDemo: true, searchListingOptOutAt: null },
  });
  expect(demo.props.value).toBe("Hidden");
  expect(findElements(demo, ChoiceRow)).toHaveLength(0);
  const real = searchListingRow({
    ...view,
    shop: { ...view.shop, isDemo: false, searchListingOptOutAt: null },
  });
  expect(real.props.value).toBe("Listed");
  expect(findElements<{ defaultChecked: boolean }>(real, ChoiceRow)[0]?.props.defaultChecked).toBe(
    true,
  );
});
