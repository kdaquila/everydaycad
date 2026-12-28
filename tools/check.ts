/**
 * `npm run check`: runs every check. GitHub runs it in parts, each on its own machine, such as
 * `npm run check -- page`. On a computer it takes turns with other heavy runs, and nothing needs it.
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";

import { forgetReports, readReports } from "./test-times.ts";
import { endTree } from "./tree.ts";
import { takeTurn } from "./turns.ts";

const root = path.resolve(import.meta.dirname, "..");
/** Then it is stopped, as a test that never ends would keep all others waiting. */
const MOST_MINUTES = 12;

const [part = "all"] = process.argv.slice(2);
// That part takes seconds, and has no tests.
if (part !== "package" && !process.env.GITHUB_ACTIONS) await takeTurn();
forgetReports();
const checks = spawn(`vp run --log grouped part:${part}`, {
  cwd: root,
  shell: true,
  stdio: "inherit",
  detached: process.platform !== "win32", // in a group, for `endTree`
});
const { pid } = checks;
if (!pid) throw new Error("The checks didn't start.");
const guard = spawn(process.execPath, [path.join(import.meta.dirname, "tree.ts"), String(pid)], {
  stdio: ["pipe", "ignore", "ignore"],
  detached: true, // It has to outlive this process.
  windowsHide: true,
});
let isStuck = false;
const patience = setTimeout(
  () => {
    isStuck = true;
    endTree(pid);
  },
  MOST_MINUTES * 60 * 1000,
);
const [status] = await once(checks, "exit");
clearTimeout(patience);
guard.stdin.end("done");

const { counts, slowest, areComplete } = readReports(part);
const problems = [
  ...(isStuck ? ["stopped, as something never ended"] : []),
  ...(status === 0 || isStuck ? [] : ["the errors are above"]),
  ...(status === 0 && !areComplete ? ["tests are missing"] : []),
];
const result = problems.length ? `FAILED (${problems.join(", ")})` : "PASSED";
console.log(["", ...slowest, `${part.toUpperCase()} ${result}${counts}`].join("\n"));
process.exitCode = problems.length ? 1 : 0;
