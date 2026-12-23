import { GEAR_ITEM_STATUSES } from "@/lib/gear/gear";
import { isOneOf } from "@/lib/platform/is-one-of";
import type { PaletteAct, PaletteAnswerView, SearchResults } from "@/lib/platform/search-results";
import { isRecord } from "@/lib/platform/unknown-value";

const ANSWER_KINDS = ["diver", "day", "departure"] as const;

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isDetail(value: unknown): value is string | null {
  return value === null || isText(value);
}

function isRows(value: unknown, holds: (row: Record<string, unknown>) => boolean): boolean {
  return (
    Array.isArray(value) && value.every((row) => isRecord(row) && isText(row.id) && holds(row))
  );
}

function isAct(value: unknown): value is PaletteAct {
  return isRecord(value) && isText(value.label) && isText(value.href);
}

function isAnswer(value: unknown): value is PaletteAnswerView {
  return (
    isRecord(value) &&
    isOneOf(ANSWER_KINDS, value.kind) &&
    isText(value.title) &&
    Array.isArray(value.lines) &&
    value.lines.every(isText) &&
    isAct(value.act) &&
    (value.more === null || isAct(value.more))
  );
}

export function isSearchResults(value: unknown): value is SearchResults {
  return (
    isRecord(value) &&
    (value.answer === undefined || value.answer === null || isAnswer(value.answer)) &&
    isRows(value.divers, (row) => isText(row.fullName) && isDetail(row.detail)) &&
    isRows(value.trips, (row) => isText(row.title) && isText(row.detail)) &&
    isRows(value.diveSites, (row) => isText(row.name)) &&
    isRows(value.courses, (row) => isText(row.slug) && isText(row.title)) &&
    isRows(value.orders, (row) => isText(row.personName) && isText(row.detail)) &&
    isRows(
      value.gear,
      (row) => isText(row.label) && isOneOf(GEAR_ITEM_STATUSES, row.status) && isDetail(row.detail),
    ) &&
    isRows(value.workOrders, (row) => isText(row.label) && isText(row.detail))
  );
}
