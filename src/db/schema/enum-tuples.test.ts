import { describe, expect, it } from "vitest";
import { CERTIFICATION_LEVELS } from "@/lib/certifications/certification-levels";
import { GEAR_ITEM_KINDS, GEAR_ITEM_STATUSES, GEAR_SERVICE_KINDS } from "@/lib/gear/gear";
import { PROMO_SCOPES } from "@/lib/money/promo-codes";
import { IMPORT_LEVELS } from "@/lib/records/import/fields";
import { DEPTH_UNITS } from "@/lib/sites/depth-units";
import { TEMPERATURE_UNITS } from "@/lib/sites/temperature-units";
import {
  certificationLevel,
  depthUnit,
  gearItemKind,
  gearItemStatus,
  gearServiceKind,
  shopPromoScope,
  temperatureUnit,
} from "./index";

describe("a pg enum holds exactly its src/lib tuple, in order", () => {
  it.each([
    ["certification_level", certificationLevel.enumValues, CERTIFICATION_LEVELS],
    ["depth_unit", depthUnit.enumValues, DEPTH_UNITS],
    ["temperature_unit", temperatureUnit.enumValues, TEMPERATURE_UNITS],
    ["shop_promo_scope", shopPromoScope.enumValues, PROMO_SCOPES],
    ["gear_item_kind", gearItemKind.enumValues, GEAR_ITEM_KINDS],
    ["gear_item_status", gearItemStatus.enumValues, GEAR_ITEM_STATUSES],
    ["gear_service_kind", gearServiceKind.enumValues, GEAR_SERVICE_KINDS],
  ])("%s", (_name, enumValues, tuple) => {
    expect(enumValues).toEqual(tuple);
  });
});

it("an import reads its levels off the certification ladder itself", () => {
  expect(IMPORT_LEVELS).toBe(CERTIFICATION_LEVELS);
});
