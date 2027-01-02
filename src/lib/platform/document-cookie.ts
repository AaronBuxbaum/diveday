/** One cookie a script may read, from `document.cookie`'s own text. */
export function cookieValue(cookies: string, name: string): string | null {
  for (const pair of cookies.split("; ")) {
    if (pair.startsWith(`${name}=`)) return pair.slice(name.length + 1);
  }
  return null;
}
