/**
 * Says how long the check took on GitHub, and which tests take the most of it. Fails when that is over
 * the limit in `test-budget.json`. `.github/workflows/check.yml` runs it after `npm run check`.
 *
 * It counts from the start of the job, as that is what a person waits for. Setting up counts for a
 * minute at most, because no test can make up for a slow download.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";

const MOST_SETUP = 60;
const SLOWEST = 12;
const root = path.resolve(import.meta.dirname, "..");

interface Budget {
  target: string;
  limit: string;
}

interface Suite {
  title: string;
  report: string;
  /** Where one of its tests is, from what the report calls its file. */
  file: (name: string) => string;
  tag: string;
}

const suites: Suite[] = [
  {
    title: "Engine",
    report: "engine-tests.xml",
    file: (name) => `engine/${name.replaceAll(".", "/")}.py`,
    tag: "`@pytest.mark.dormant` above the test, or `dormant(value)` for one value in `parametrize`",
  },
  {
    title: "Page",
    report: "page-tests.xml",
    file: (name) => `web/${name}`,
    tag: '`test("its name", { tags: "dormant" }, () => …)`',
  },
];

function seconds(time: string) {
  const [, minutes, rest] = /^(\d+):(\d\d)$/.exec(time) ?? [];
  if (!minutes || !rest) throw new Error(`"${time}" in test-budget.json isn't a time like 4:00.`);
  return Number(minutes) * 60 + Number(rest);
}

function written(time: number) {
  const whole = Math.round(time);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function plain(text: string) {
  const signs: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
  return text
    .replaceAll(/&#(x?)([\da-f]+);/gi, (_, hex: string, code: string) =>
      String.fromCodePoint(Number.parseInt(code, hex ? 16 : 10)),
    )
    .replaceAll(/&(lt|gt|quot|apos|amp);/g, (_, sign: string) => signs[sign] ?? "");
}

function slowestFirst<T extends { time: number }>(all: T[]) {
  // oxlint-disable-next-line unicorn/no-array-sort -- The types used in this folder lack `toSorted`.
  return [...all].sort((a, b) => b.time - a.time);
}

/** Each test that ran, with its time, the slowest first. */
function readTests({ report, file }: Suite) {
  const at = path.join(root, "node_modules/.tmp", report);
  if (!existsSync(at)) return [];
  const tests = [...readFileSync(at, "utf8").matchAll(/<testcase ([^>]*)>(?!\s*<skipped)/g)].map(
    ([, all = ""]) => {
      const field = (name: string) =>
        plain(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(all)?.[1] ?? "");
      return { file: file(field("classname")), name: field("name"), time: Number(field("time")) };
    },
  );
  return slowestFirst(tests);
}

/** The slowest tests and files of one of the two, and how to tag a test. */
function describe(suite: Suite) {
  const tests = readTests(suite);
  if (!tests.length) return [`${suite.title}: no report, so its tests didn't run to the end.`, ""];
  const sums: { file: string; count: number; time: number }[] = [];
  for (const { file, time } of tests) {
    const known = sums.find((sum) => sum.file === file);
    if (known) {
      known.count++;
      known.time += time;
    } else sums.push({ file, count: 1, time });
  }
  const total = sums.reduce((sum, { time }) => sum + time, 0);
  return [
    `${suite.title}: ${tests.length} tests, ${written(total)} if they ran one by one. The slowest:`,
    ...tests
      .slice(0, SLOWEST)
      .map(({ file, name, time }) => `${time.toFixed(1).padStart(7)} s  ${file}: ${name}`),
    "By file:",
    ...slowestFirst(sums)
      .slice(0, SLOWEST)
      .map(({ file, count, time }) => `${time.toFixed(1).padStart(7)} s  ${file} (${count})`),
    `To make one dormant: ${suite.tag}.`,
    "",
  ];
}

/** Shown on the page of the pull request. */
function announce(kind: "error" | "warning", message: string) {
  const text = message.replaceAll("%", "%25").replaceAll("\n", "%0A");
  console.log(`::${kind} title=Test budget::${text}`);
}

function fromEnvironment(name: string) {
  const value = Number(process.env[name]);
  if (!value) throw new Error(`${name} isn't set. The workflow does that.`);
  return value;
}

const budget: Budget = JSON.parse(readFileSync(path.join(root, "test-budget.json"), "utf8"));
const [target, limit] = [seconds(budget.target), seconds(budget.limit)];
const checkStarted = fromEnvironment("CHECK_STARTED");
const setup = checkStarted - fromEnvironment("JOB_STARTED");
const check = Date.now() / 1000 - checkStarted;
const total = Math.min(setup, MOST_SETUP) + check;

const who =
  process.env.GITHUB_EVENT_NAME === "pull_request" ? "This pull request" : "The next pull request";
const parts = `${written(setup)} to set up, of which at most ${written(MOST_SETUP)} counts, and ${written(check)} for the check.`;
const todo = `${who} has to bring them back to ${budget.target}, whoever wrote the slow ones.`;
const how =
  "Make slow tests faster first. Then make dormant those that add the least. Delete none for being slow. CLAUDE.md has the rules.";
const slowest = suites.flatMap(describe);

let verdict = `The tests take ${written(total)}. The target is ${budget.target}.`;
if (total > limit) {
  verdict = `The tests take ${written(total)} and the limit is ${budget.limit}. ${todo}`;
  announce("error", [verdict, how, "", ...slowest].join("\n"));
  process.exitCode = 1;
} else if (total > target) {
  verdict = `The tests take ${written(total)} and the target is ${budget.target}. ${todo} At ${budget.limit} the check fails.`;
  announce("warning", [verdict, how, "", ...slowest].join("\n"));
}
const report = [verdict, parts, ...(total > target ? [how] : []), "", ...slowest].join("\n");
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`text\n${report}\n\`\`\`\n`);
