export type MessagePathsIn<T> = {
  [K in keyof T & string]: T[K] extends string ? K : K | `${K}.${MessagePathsIn<T[K]>}`;
}[keyof T & string];

export type MessageSectionsIn<T> = {
  [K in keyof T & string]: T[K] extends string ? never : K | `${K}.${MessageSectionsIn<T[K]>}`;
}[keyof T & string];

export type MessageSection = { [key: string]: string | MessageSection };

/** Only the named parts of a message bundle, each at its own path. */
export function pickMessages(
  bundle: MessageSection,
  bundleName: string,
  paths: readonly string[],
): MessageSection {
  const picked: MessageSection = {};
  for (const path of paths) {
    const names = path.split(".");
    const last = names.pop();
    let from = bundle;
    let to = picked;
    let whole = false;
    for (const name of names) {
      const source = from[name];
      if (typeof source !== "object") throw new Error(`${bundleName} has no "${path}"`);
      if (to[name] === source) {
        whole = true;
        break;
      }
      const target = to[name];
      const next: MessageSection = typeof target === "object" ? target : {};
      to[name] = next;
      from = source;
      to = next;
    }
    if (whole || last === undefined) continue;
    const value = from[last];
    if (value === undefined) throw new Error(`${bundleName} has no "${path}"`);
    to[last] = value;
  }
  return picked;
}
