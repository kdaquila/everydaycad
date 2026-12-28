/**
 * `npm run check`: runs every check, one full check at a time on this computer, and ends with one line
 * that says how it went. Fails too when it takes longer than the limit in `test-budget.json`. Waiting
 * for a turn doesn't count.
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import path from "node:path";

import { keepResult } from "./results.ts";
import { forgetReports, readReports, written } from "./test-times.ts";
import { endTree } from "./tree.ts";
import { git, takeTurn } from "./turns.ts";

const root = path.resolve(import.meta.dirname, "..");

/** After this many times the limit, it is stopped. */
const MOST_LIMITS = 2;
/** Percent. Over this, other work may have slowed the check down. The ones within 4:00 had 54 to 66. */
const BUSY = 70;

interface Budget {
  target: string;
  limit: string;
}

function seconds(time: string) {
  const [, minutes, rest] = /^(\d+):(\d\d)$/.exec(time) ?? [];
  if (!minutes || !rest) throw new Error(`"${time}" in test-budget.json isn't a time like 4:00.`);
  return Number(minutes) * 60 + Number(rest);
}

const budget: Budget = JSON.parse(readFileSync(path.join(root, "test-budget.json"), "utf8"));
const [target, limit] = [seconds(budget.target), seconds(budget.limit)];

await takeTurn();
forgetReports();
const head = git("rev-parse", "HEAD");
const commit = git("rev-parse", "--short", "HEAD");
const isCommitted = !git("status", "--porcelain");
const contents = () =>
  git("rev-parse", "HEAD") + git("status", "--porcelain") + git("diff", "HEAD");
const before = contents();
/** Seconds that all processors have worked, for any program, and that they could have. */
function work() {
  const times = cpus().map((processor) => processor.times);
  const busy = times.reduce((sum, { user, nice, sys }) => sum + user + nice + sys, 0) / 1000;
  return { busy, all: busy + times.reduce((sum, { idle }) => sum + idle, 0) / 1000 };
}
const workBefore = work();
const started = performance.now();
const checks = spawn("vp run --log grouped check:all", {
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
// Or a test that never ends would keep all other checks waiting.
const patience = setTimeout(
  () => {
    isStuck = true;
    endTree(pid);
  },
  MOST_LIMITS * limit * 1000,
);
const [status] = await once(checks, "exit");
clearTimeout(patience);
guard.stdin.end("done");
const took = (performance.now() - started) / 1000;
const workAfter = work();
const worked = workAfter.busy - workBefore.busy;
const share = Math.round((100 * worked) / (workAfter.all - workBefore.all));

const { counts, slowest, areComplete } = readReports();
// GitHub's machines are slower, and only checked by hand.
const isOver = took > limit && !process.env.GITHUB_ACTIONS;
const lines = ["", ...slowest];
if (took > target)
  lines.push(
    isOver
      ? `The tests take ${written(took)} and the limit is ${budget.limit}. This pull request has to bring them back to ${budget.target}, whoever wrote the slow ones.`
      : `The tests take ${written(took)} and the target is ${budget.target}. This pull request should bring them back to that, whoever wrote the slow ones. Over ${budget.limit} the check fails.`,
    `The processors did ${written(worked)} minutes of work meanwhile, for the check and all else that ran.`,
    ...(share > BUSY
      ? [
          "Other work may have slowed it down. If this is the first try, run it once more before you change tests.",
        ]
      : []),
    "Make slow tests faster first. Then make dormant those that add the least. Delete none for being slow. CLAUDE.md has the rules.",
    "",
  );
const problems = [
  ...(isStuck ? ["stopped, as something never ended"] : []),
  ...(status === 0 || isStuck ? [] : ["the errors are above"]),
  ...(status === 0 && !areComplete ? ["tests are missing"] : []),
  ...(isOver ? [`it took longer than ${budget.limit}`] : []),
  ...(contents() === before ? [] : ["files changed while it ran"]),
];
const at = isCommitted ? `At ${commit}.` : `NOT COMMITTED: at ${commit} with other changes.`;
const result = `CHECK ${problems.length ? `FAILED (${problems.join(", ")})` : "PASSED"}: ${counts}. Took ${written(took)} of ${budget.target}, with the computer ${share}% busy. ${at}`;
lines.push(result);
if (isCommitted) keepResult(head, result);
console.log(lines.join("\n"));
process.exitCode = problems.length ? 1 : 0;
