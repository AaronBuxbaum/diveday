import type { StaffPageBodyProps } from "../../../_components/declare-staff-page";
import { DepartureLogPage } from "./DepartureLogPage";

export function DepartureLogPageBody({
  surface,
  params,
}: StaffPageBodyProps<{ shopSlug: string; id: string }>) {
  return DepartureLogPage({ params: Promise.resolve(params), context: surface });
}
