import { customType } from "drizzle-orm/pg-core";
import { z } from "zod";

export function jsonOf<Value>(name: string, shape: z.ZodType<Value, Value>) {
  return customType<{ data: Value; driverData: unknown }>({
    dataType: () => "jsonb",
    codec: "jsonb",
    toDriver(value) {
      const checked = shape.safeParse(value);
      if (checked.success) return value;
      throw new TypeError(
        `${name} was given a value its shape refuses: ${z.prettifyError(checked.error)}`,
      );
    },
  })(name);
}

export const textList = z.array(z.string());
