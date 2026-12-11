import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/**
 * The CI definitions under `.github`, read once for the guards that hold them: every workflow
 * and composite action as `[repo-relative path, text]`, sorted by path. Dependabot's file
 * configures updates, not jobs, and is left out.
 */
export async function ciFiles(root) {
  const entries = await readdir(path.join(root, ".github"), {
    recursive: true,
    withFileTypes: true,
  });
  const files = entries
    .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
    )
    .filter((file) => file !== ".github/dependabot.yml")
    .sort();
  return Promise.all(
    files.map(async (file) => [file, await readFile(path.join(root, file), "utf8")]),
  );
}

export const isWorkflow = ([file]) => /^\.github\/workflows\/[^/]+$/.test(file);
