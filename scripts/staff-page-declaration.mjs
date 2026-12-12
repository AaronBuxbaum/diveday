import { readFile } from "node:fs/promises";
import path from "node:path";

const DECLARATION = /^export\s+default\s+staffPage\(\s*([A-Za-z_$][\w$]*)/m;
const UUIDS = /\buuids\s*:\s*\[([^\]]*)\]/;

export function declaredBody(pageSource) {
  return DECLARATION.exec(pageSource)?.[1] ?? null;
}

export function declaredUuids(pageSource) {
  if (!declaredBody(pageSource)) return [];
  const list = UUIDS.exec(pageSource)?.[1] ?? "";
  return [...list.matchAll(/["']([\w$]+)["']/g)].map(([, name]) => name);
}

export function bodySpecifier(pageSource) {
  const body = declaredBody(pageSource);
  if (!body) return null;
  for (const [, names, specifier] of pageSource.matchAll(
    /^import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm,
  )) {
    const locals = names.split(",").map((name) =>
      name
        .trim()
        .split(/\s+as\s+/)
        .pop(),
    );
    if (locals.includes(body)) return specifier;
  }
  return null;
}

export async function declaredBodyFile(root, pageFile, pageSource) {
  const specifier = bodySpecifier(pageSource);
  if (!specifier?.startsWith(".")) return null;
  const base = path.join(path.dirname(pageFile), specifier);
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`]) {
    try {
      await readFile(path.join(root, candidate), "utf8");
      return candidate.replaceAll(path.sep, "/");
    } catch {}
  }
  return null;
}

export async function renderedPageSource(root, pageFile) {
  const pageSource = await readFile(path.join(root, pageFile), "utf8");
  const body = await declaredBodyFile(root, pageFile, pageSource);
  if (!body) return pageSource;
  return `${pageSource}\n${await readFile(path.join(root, body), "utf8")}`;
}
