/** How a run on GitHub went, and how long its machines took. */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

interface Job {
  name: string;
  conclusion: string | null;
  started_at: string;
  completed_at: string | null;
}

export function gh(...args: string[]) {
  const options = { cwd: root, encoding: "utf8", stdio: "pipe", maxBuffer: Infinity } as const;
  return execFileSync("gh", args, options); // Quiet, as it gives hints.
}

function seconds(time: string) {
  const [, minutes, rest] = /^(\d+):(\d\d)$/.exec(time) ?? [];
  if (!minutes || !rest) throw new Error(`"${time}" in test-budget.json isn't a time like 4:00.`);
  return Number(minutes) * 60 + Number(rest);
}

export function written(time: number) {
  const whole = Math.round(time);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** What the tests on `main` may take, as text and in seconds. */
export function budget() {
  const text = readFileSync(path.join(root, "test-budget.json"), "utf8");
  const { target, limit }: { target: string; limit: string } = JSON.parse(text);
  return { target, limit, targetTime: seconds(target), limitTime: seconds(limit) };
}

/** Of each machine from start to end, with setting it up. Waiting for a machine doesn't count. */
export function machinesOf(run: string) {
  const place = `repos/{owner}/{repo}/actions/runs/${run}/jobs?per_page=100`;
  const answer: { jobs: Job[] } = JSON.parse(gh("api", place));
  const machines = answer.jobs
    .filter(({ name }) => !name.endsWith("result")) // The last job, which asks for this.
    .map(({ name, conclusion, started_at, completed_at }) => ({
      name,
      passed: conclusion === "success",
      time: completed_at ? (Date.parse(completed_at) - Date.parse(started_at)) / 1000 : 0,
    }));
  // oxlint-disable-next-line unicorn/no-array-sort -- The types used in this folder lack `toSorted`.
  const [slowest] = [...machines].sort((a, b) => b.time - a.time);
  // Such as when the file of the workflow has a mistake. GitHub says that such a run failed.
  if (!slowest) return { machines, time: 0, slowest: "It ran on no machine" };
  return {
    machines,
    time: slowest.time,
    slowest: `The slowest of ${machines.length} machines took ${written(slowest.time)} (${slowest.name})`,
  };
}
