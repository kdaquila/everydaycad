/**
 * The last job of a run on GitHub: one line that says how it went, after the times of all machines.
 * `node tools/check-result.ts tests` also holds it to the time in `test-budget.json`.
 */

import { budget, machinesOf, written } from "./machines.ts";

const [what = "check"] = process.argv.slice(2);
const run = process.env.GITHUB_RUN_ID;
if (!run) throw new Error("This only works on GitHub. On a computer, it is `npm run check`.");
const { machines, slowest, time } = machinesOf(run);

for (const machine of machines)
  console.log(
    `${written(machine.time).padStart(6)}  ${machine.passed ? "passed" : "FAILED"}  ${machine.name}`,
  );
if (!machines.length) throw new Error("GitHub names no machines.");
const problems = machines.filter(({ passed }) => !passed).map(({ name }) => name);
if (what === "tests") {
  const { target, targetTime, limit, limitTime } = budget();
  if (time > limitTime) problems.push(`it took longer than ${limit}`);
  if (time > targetTime)
    console.log(
      `\nThe target is ${target}, and over ${limit} it fails. Each machine lists its slowest tests at the end. CLAUDE.md has the rules.`,
    );
}
const result = problems.length ? `FAILED (${problems.join(", ")})` : "PASSED";
console.log(`\n${what.toUpperCase()} ${result}: ${slowest}.`);
process.exitCode = problems.length ? 1 : 0;
