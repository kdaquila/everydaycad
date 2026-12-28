/** The last job of the check on GitHub: one line that says how it went, after the times of all machines. */

import { machinesOf, written } from "./machines.ts";

const run = process.env.GITHUB_RUN_ID;
if (!run) throw new Error("This only works on GitHub. On a computer, it is `npm run check`.");
const { machines, slowest, isOverTarget, isOverLimit, target, limit } = machinesOf(run);

for (const { name, passed, time } of machines)
  console.log(`${written(time).padStart(6)}  ${passed ? "passed" : "FAILED"}  ${name}`);
if (isOverTarget)
  console.log(
    `\nThe target is ${target}${isOverLimit ? `, and over ${limit} it fails` : ""}. This pull request has to bring the time back to it, whoever wrote the slow tests. Each machine lists its slowest ones at the end. CLAUDE.md has the rules.`,
  );
const failed = machines.filter(({ passed }) => !passed).map(({ name }) => name);
const problems = [...failed, ...(isOverLimit ? [`it took longer than ${limit}`] : [])];
console.log(
  `\nCHECK ${problems.length ? `FAILED (${problems.join(", ")})` : "PASSED"}: ${slowest}.`,
);
process.exitCode = problems.length ? 1 : 0;
