/**
 * How the full checks of each commit went. `npm run check` writes it and `npm run finish` reads it, so
 * nobody has to be believed. It is in the folder that all worktrees share, and is never pushed.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { git } from "./turns.ts";

function fileOf(commit: string) {
  const shared = git("rev-parse", "--path-format=absolute", "--git-common-dir");
  return path.join(shared, "everydaycad-checks", commit);
}

/** Adds the last line of a check. `commit` is the full name. */
export function keepResult(commit: string, line: string) {
  const file = fileOf(commit);
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, `${line}\n`);
}

/** The last lines of all checks of a commit, oldest first. */
export function resultsOf(commit: string) {
  const file = fileOf(commit);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
}
