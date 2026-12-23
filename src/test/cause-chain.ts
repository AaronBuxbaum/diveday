export type CauseLink = { code?: unknown; constraint?: unknown; cause?: unknown };

export function causeChain(error: unknown): CauseLink[] {
  const links: CauseLink[] = [];
  let link = error;
  while (typeof link === "object" && link !== null) {
    const next: CauseLink = link;
    links.push(next);
    link = next.cause;
  }
  return links;
}
