/**
 * Runs the dormant tests, which `npm run check` leaves out: `npm run dormant` for all of them, or
 * `npm run dormant -- saving sketch` for those in files with one of these words in their path.
 */

import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const areas = process.argv.slice(2);

/** Runs the files that have dormant tests, and says whether those passed. */
function run(folder: string, pattern: string, command: string) {
  const cwd = path.join(root, folder);
  const files = globSync(pattern, { cwd })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !areas.length || areas.some((area) => file.includes(area)))
    .filter((file) => /\bdormant\b/.test(readFileSync(path.join(cwd, file), "utf8")));
  console.log(`\n${folder}: ${files.length ? files.join(", ") : "nothing dormant here"}\n`);
  if (!files.length) return true;
  const { status } = spawnSync(`${command} ${files.join(" ")}`, {
    cwd,
    shell: true,
    stdio: "inherit",
  });
  return status === 0;
}

const engine = run("engine", "tests/**/test_*.py", "uv run --locked pytest -m dormant");
const page = run(
  "web",
  "{src,launcher}/**/*.test.{ts,tsx}",
  "npx vp test run --tagsFilter=dormant",
);
process.exitCode = engine && page ? 0 : 1;
