import { z } from "zod";

/**
 * **Turns a queued payload's date strings back into dates, reading the kind's
 * own schema**. A retry is stored as JSON, where every `Date`
 * became an ISO string; the notification schema wants `z.date()`. A hand-kept
 * list of field names went stale each time a kind gained a date (a seat-moved
 * instant, a recap's fly-safe window, a cancellation time) and that kind's
 * retry could then never send. The schema already says which fields are
 * dates, so it is the only list.
 *
 * Only a string at a date position becomes a `Date`; an invalid one is left as
 * it is, so validation refuses the row exactly as it always did.
 */
export function reviveDates(schema: z.core.$ZodType, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (schema instanceof z.core.$ZodDate) {
    if (typeof value !== "string") return value;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date;
  }
  if (
    schema instanceof z.core.$ZodOptional ||
    schema instanceof z.core.$ZodNullable ||
    schema instanceof z.core.$ZodDefault ||
    schema instanceof z.core.$ZodPrefault ||
    schema instanceof z.core.$ZodReadonly ||
    schema instanceof z.core.$ZodNonOptional
  ) {
    return reviveDates(schema._zod.def.innerType, value);
  }
  if (schema instanceof z.core.$ZodPipe) return reviveDates(schema._zod.def.in, value);
  if (schema instanceof z.core.$ZodObject) {
    if (typeof value !== "object" || Array.isArray(value)) return value;
    const copy: Record<string, unknown> = { ...value };
    for (const [key, field] of Object.entries(schema._zod.def.shape)) {
      if (key in copy) copy[key] = reviveDates(field, copy[key]);
    }
    return copy;
  }
  if (schema instanceof z.core.$ZodArray) {
    const element = schema._zod.def.element;
    return Array.isArray(value) ? value.map((item) => reviveDates(element, item)) : value;
  }
  if (schema instanceof z.core.$ZodIntersection) {
    const { left, right } = schema._zod.def;
    return reviveDates(right, reviveDates(left, value));
  }
  if (schema instanceof z.core.$ZodUnion) {
    const { options } = schema._zod.def;
    const key =
      schema instanceof z.core.$ZodDiscriminatedUnion ? schema._zod.def.discriminator : null;
    const tag = key && typeof value === "object" ? tagOf(value, key) : null;
    // A tagged union names its branch; read that branch, valid payload or not,
    // so a date is revived whatever else is wrong with the row.
    const branch = key ? options.find((option) => carriesTag(option, key, tag)) : undefined;
    if (branch) return reviveDates(branch, value);
    for (const option of options) {
      const revived = reviveDates(option, value);
      if (z.safeParse(option, revived).success) return revived;
    }
    return value;
  }
  return value;
}

function tagOf(value: object, key: string): unknown {
  return Object.entries(value).find(([field]) => field === key)?.[1];
}

/** Whether a union branch (or a branch of a nested union) is the one tagged `tag` under `key`. */
function carriesTag(option: z.core.$ZodType, key: string, tag: unknown): boolean {
  if (option instanceof z.core.$ZodUnion) {
    return option._zod.def.options.some((inner) => carriesTag(inner, key, tag));
  }
  if (!(option instanceof z.core.$ZodObject)) return false;
  const field = option._zod.def.shape[key];
  return (
    field instanceof z.core.$ZodLiteral && field._zod.def.values.some((value) => value === tag)
  );
}
