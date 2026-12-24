import { customType } from "drizzle-orm/pg-core";
import { z } from "zod";

export function jsonOf<Value>(name: string, shape: z.ZodType<Value, Value>) {
  return customType<{ data: Value; driverData: unknown }>({
    dataType: () => "jsonb",
    codec: "jsonb",
    toDriver(value) {
      const stored: unknown = JSON.parse(JSON.stringify(value));
      const checked = shape.safeParse(stored);
      if (checked.success) return value;
      throw new TypeError(
        `${name} was given a value its shape refuses: ${z.prettifyError(checked.error)}`,
      );
    },
  })(name);
}

export const textList = z.array(z.string());
export const textRecord = z.record(z.string(), z.string());
export const scalarRecord = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);
export const jsonObject = z.record(z.string(), z.unknown());
