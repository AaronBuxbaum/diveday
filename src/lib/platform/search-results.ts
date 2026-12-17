export type PaletteAct = { label: string; href: string };

export type PaletteAnswerView = {
  kind: "diver" | "day" | "departure";
  title: string;
  lines: string[];
  act: PaletteAct;
  more: PaletteAct | null;
};

import type { GearItemStatus } from "@/db/schema";

/** The palette's index: every clause is pinned to one shop, and each group is capped. */

export type DiverHit = { id: string; fullName: string; detail: string | null };

export type TripHit = { id: string; title: string; detail: string };

export type DiveSiteHit = { id: string; name: string };

export type CourseHit = { id: string; slug: string; title: string };

export type OrderHit = { id: string; personName: string; detail: string };

/** A unit of the shop's gear by its tag, with the status code so "out for service" shows at a glance. */
export type GearHit = {
  id: string;
  label: string;
  status: GearItemStatus;
  detail: string | null;
};

export type WorkOrderHit = { id: string; label: string; detail: string };

export type SearchResults = {
  /** The palette's answer card (ADR 20260906-before-you-ask), worded by the route. */
  answer?: PaletteAnswerView | null;
  divers: DiverHit[];
  trips: TripHit[];
  diveSites: DiveSiteHit[];
  courses: CourseHit[];
  orders: OrderHit[];
  gear: GearHit[];
  workOrders: WorkOrderHit[];
};
