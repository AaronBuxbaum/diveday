import { and, or, type SQL } from "drizzle-orm";
import { mustExist } from "@/lib/platform/must-exist";

export function allOf(first: SQL, ...rest: (SQL | undefined)[]): SQL {
  return mustExist(and(first, ...rest), "a condition");
}

export function anyOf(first: SQL, ...rest: (SQL | undefined)[]): SQL {
  return mustExist(or(first, ...rest), "a condition");
}
