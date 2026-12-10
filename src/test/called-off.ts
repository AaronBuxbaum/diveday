import { nowDate } from "@/lib/time/clock";

export function calledOffColumns(at: Date = nowDate()) {
  return { status: "cancelled" as const, cancelledAt: at };
}
