import type { StaffMessages } from "./staff-messages";

type PathsIn<T> = {
  [K in keyof T & string]: T[K] extends string ? K : K | `${K}.${PathsIn<T[K]>}`;
}[keyof T & string];

/** A place in the staff bundle: a file (`calendar`), a section (`schedule.builder`), or one message. */
export type StaffMessagePath = PathsIn<StaffMessages>;

type Section = { [key: string]: string | Section };

/** Only the named parts of the staff bundle, each at its own path. */
export function pickStaffMessages(
  bundle: StaffMessages,
  paths: readonly StaffMessagePath[],
): Section {
  const picked: Section = {};
  for (const path of paths) {
    const names = path.split(".");
    const last = names.pop();
    let from: Section = bundle;
    let to = picked;
    let whole = false;
    for (const name of names) {
      const source = section(from, name, path);
      if (to[name] === source) {
        whole = true;
        break;
      }
      const target = to[name];
      const next: Section = typeof target === "object" ? target : {};
      to[name] = next;
      from = source;
      to = next;
    }
    if (whole || last === undefined) continue;
    const value = from[last];
    if (value === undefined) throw new Error(`staff bundle has no "${path}"`);
    to[last] = value;
  }
  return picked;
}

function section(from: Section, name: string, path: string): Section {
  const value = from[name];
  if (typeof value !== "object") throw new Error(`staff bundle has no "${path}"`);
  return value;
}
