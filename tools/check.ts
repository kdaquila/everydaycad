/**
 * `npm run check`: runs every check, one full check at a time on this computer, and ends with one line
 * that says how it went. Fails too when it takes longer than the limit in `test-budget.json`. Waiting
 * for a turn doesn't count.
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";

import { forgetReports, readReports, written } from "./test-times.ts";
import { git, takeTurn } from "./turns.ts";

const root = path.resolve(import.meta.dirname, "..");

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
const commit = git("rev-parse", "--short", "HEAD");
const isCommitted = !git("status", "--porcelain");
const contents = () =>
  git("rev-parse", "HEAD") + git("status", "--porcelain") + git("diff", "HEAD");
const before = contents();
const started = performance.now();
const checks = spawn("vp run --log grouped check:all", {
  cwd: root,
  shell: true,
  stdio: "inherit",
});
const [status] = await once(checks, "exit");
const took = (performance.now() - started) / 1000;

const { counts, slowest, areComplete } = readReports();
const isOver = took > limit;
const lines = ["", ...slowest];
if (took > target)
  lines.push(
    isOver
      ? `The tests take ${written(took)} and the limit is ${budget.limit}. This pull request has to bring them back to ${budget.target}, whoever wrote the slow ones.`
      : `The tests take ${written(took)} and the target is ${budget.target}. This pull request should bring them back to that, whoever wrote the slow ones. Over ${budget.limit} the check fails.`,
    "Make slow tests faster first. Then make dormant those that add the least. Delete none for being slow. CLAUDE.md has the rules.",
    "",
  );
const problems = [
  ...(status === 0 ? [] : ["the errors are above"]),
  ...(status === 0 && !areComplete ? ["tests are missing"] : []),
  ...(isOver ? [`it took longer than ${budget.limit}`] : []),
  ...(contents() === before ? [] : ["files changed while it ran"]),
];
const at = isCommitted ? `At ${commit}.` : `NOT COMMITTED: at ${commit} with other changes.`;
lines.push(
  `CHECK ${problems.length ? `FAILED (${problems.join(", ")})` : "PASSED"}: ${counts}. Took ${written(took)} of ${budget.target}. ${at}`,
);
console.log(lines.join("\n"));
process.exitCode = problems.length ? 1 : 0;
