import { ZodType } from "zod";
import { type Notification, notificationSchema } from "@/lib/messages/notifications/kinds";
import { instance, record } from "@/test/narrow";
import { flatBranches, unwrapType } from "@/test/notification-branches";

export function unwrap(type: ZodType): { type?: string; format?: string } {
  const inner = unwrapType(type);
  return { type: inner.def.type, format: "format" in inner ? String(inner.format) : undefined };
}

function firstOf(values: unknown): unknown {
  if (!Array.isArray(values)) throw new Error("expected a list of options");
  return values[0];
}

function firstAccepted(type: unknown, candidates: unknown[]): unknown {
  const schema = instance(type, ZodType);
  return candidates.find((candidate) => schema.safeParse(candidate).success) ?? candidates[0];
}

function sampleOf(type: unknown, field: string, next: () => number): unknown {
  const def = record(record(type).def);
  switch (def.type) {
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "readonly":
    case "catch":
    case "nonoptional":
      return sampleOf(def.innerType, field, next);
    case "pipe":
      return sampleOf(def.in, field, next);
    case "object":
      return Object.fromEntries(
        Object.entries(record(def.shape)).map(([name, inner]) => [
          name,
          sampleOf(inner, name, next),
        ]),
      );
    case "array":
      return [sampleOf(def.element, field, next)];
    case "union":
      return sampleOf(firstOf(def.options), field, next);
    case "intersection":
      return {
        ...record(sampleOf(def.left, field, next)),
        ...record(sampleOf(def.right, field, next)),
      };
    case "literal":
      return firstOf(def.values);
    case "enum":
      return Object.values(record(def.entries))[0];
    case "boolean":
      return true;
    case "number":
      return firstAccepted(type, [next(), 1, 24]);
    case "date":
      return new Date(`2026-11-${String((next() % 28) + 1).padStart(2, "0")}T12:00:00.000Z`);
    case "record":
      return {};
    case "string": {
      const n = next();
      if (def.format === "email") return `person${n}@example.invalid`;
      if (def.format === "uuid") return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
      if (def.format === "url") return `https://diveday.invalid/p/${n}`;
      if (/phone/i.test(field)) return `+1 305 555 ${String(1000 + n)}`;
      const day = `2026-11-${String((n % 28) + 1).padStart(2, "0")}`;
      return firstAccepted(type, [
        `${field}-${n}`,
        day,
        `${day}T12:00:00.000Z`,
        `https://diveday.invalid/p/${n}`,
        "2026-11",
        `${field}-${n}.csv`,
        "usd",
        "en-US",
        "eve",
      ]);
    }
    default:
      return `${field}-${next()}`;
  }
}

export type NotificationSample = {
  name: string;
  notification: Notification;
  reach: string[];
};

export function sampleNotifications(): NotificationSample[] {
  let counter = 0;
  const next = () => {
    counter += 1;
    return counter;
  };
  return flatBranches().map((option) => {
    const shape: Record<string, ZodType> = option.def.shape;
    const sample = record(sampleOf(option, "", next));
    const reach = Object.entries(shape)
      .filter(
        ([name, type]) =>
          unwrap(type).format === "email" ||
          (/phone/i.test(name) && unwrap(type).type === "string"),
      )
      .map(([name]) => sample[name])
      .filter((value) => typeof value === "string");
    const variant = sample.event ?? sample.purpose;
    const name = variant ? `${sample.kind}_${variant}` : String(sample.kind);
    return { name, notification: notificationSchema.parse(sample), reach };
  });
}

export function sampleNotification(kind: Notification["kind"]): Notification {
  const sample = sampleNotifications().find(({ notification }) => notification.kind === kind);
  if (!sample) throw new Error(`no notification kind ${kind}`);
  return sample.notification;
}
