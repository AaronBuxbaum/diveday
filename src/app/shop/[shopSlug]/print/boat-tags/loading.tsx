import { COUNTER_CARD_PAPER } from "@/lib/platform/print-sheets";
import { SheetLoading } from "../_components/SheetLoading";

/** One tag sheet at its real size while the boats are read. */
export default function BoatTagsLoading() {
  return <SheetLoading paper={COUNTER_CARD_PAPER} />;
}
