/**
 * Runs the dormant tests, which `npm run check` leaves out: `npm run dormant` for all of them, or
 * `npm run dormant -- saving sketch` for those in files with one of these words in their path.
 * It takes turns with the full checks, as it is heavy too.
 */

import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { takeTurn } from "./turns.ts";

const root = path.resolve(import.meta.dirname, "..");
const areas = process.argv.slice(2);

interface Tests {
  folder: string;
  pattern: string;
  command: string;
}

const both: Tests[] = [
  {
    folder: "engine",
    pattern: "tests/**/test_*.py",
    command: "uv run --locked pytest -m dormant",
  },
  {
    folder: "web",
    pattern: "{src,launcher}/**/*.test.{ts,tsx}",
    command: "npx vp test run --tagsFilter=dormant",
  },
];

function filesOf({ folder, pattern }: Tests) {
  return globSync(pattern, { cwd: path.join(root, folder) })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !areas.length || areas.some((area) => file.includes(area)));
}

/** Runs the files that have dormant tests, and says whether those passed. */
function run(tests: Tests) {
  const cwd = path.join(root, tests.folder);
  const files = filesOf(tests).filter((file) =>
    /\bdormant\b/.test(readFileSync(path.join(cwd, file), "utf8")),
  );
  console.log(`\n${tests.folder}: ${files.length ? files.join(", ") : "nothing dormant here"}\n`);
  if (!files.length) return true;
  const command = `${tests.command} ${files.join(" ")}`;
  return spawnSync(command, { cwd, shell: true, stdio: "inherit" }).status === 0;
}

if (!both.some((tests) => filesOf(tests).length)) {
  console.error(`No file with tests has ${areas.join(" or ")} in its path.`);
  process.exit(2);
}
if (!process.env.GITHUB_ACTIONS) await takeTurn();
const passed = both.map(run);
console.log(`\nDORMANT TESTS ${passed.every(Boolean) ? "PASSED" : "FAILED"}`);
process.exitCode = passed.every(Boolean) ? 0 : 1;
