/** What the reports of the tests say: how many there were, and which take the most time. */

import { readFileSync, rmSync } from "node:fs";
import path from "node:path";

const SLOWEST = 12;
const folder = path.resolve(import.meta.dirname, "../node_modules/.tmp");

interface Suite {
  title: string;
  /** Written by the tasks in `vite.config.ts`, with the part of the check that has each. */
  reports: Record<string, string[]>;
  /** Where a test is, from what the report calls its file. */
  file: (name: string) => string;
  tag: string;
}

interface Test {
  file: string;
  name: string;
  time: number;
  result: "passed" | "failed" | "skipped";
}

const suites: Suite[] = [
  {
    title: "Engine",
    reports: {
      server: ["server-tests.xml", "blend-tests.xml", "beside-tests.xml"],
      engine: ["engine-tests-1.xml", "engine-tests-2.xml", "engine-tests-3.xml"],
    },
    file: (name) => `engine/${name.replaceAll(".", "/")}.py`,
    tag: "`@pytest.mark.dormant` above the test, or `dormant(value)` for one value in `parametrize`",
  },
  {
    title: "Page",
    reports: {
      page: ["page-tests.xml"],
      server: ["page-python-tests.xml"],
      engine: ["page-tools-tests.xml"],
    },
    file: (name) => `web/${name}`,
    tag: '`test("its name", { tags: "dormant" }, () => …)`',
  },
];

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

function reportsOf({ reports }: Suite, part: string) {
  return Object.entries(reports).flatMap(([name, files]) =>
    part === "all" || part === name ? files : [],
  );
}

function readTests(suite: Suite, part: string): Test[] {
  return reportsOf(suite, part).flatMap((report) => {
    const [, ...cases] = readFileSync(path.join(folder, report), "utf8").split("<testcase ");
    return cases.map((text) => {
      const field = (name: string) =>
        plain(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(text)?.[1] ?? "");
      const [its = ""] = text.split("</testcase>");
      const result = /<(failure|error)\b/.test(its)
        ? "failed"
        : /<skipped\b/.test(its)
          ? "skipped"
          : "passed";
      return {
        file: suite.file(field("classname")),
        name: field("name"),
        time: Number(field("time")),
        result,
      };
    });
  });
}

function line(time: number, text: string) {
  return `${time.toFixed(1).padStart(7)} s  ${text}`;
}

/** The slowest tests and files, and how to tag a test. */
function describe({ title, tag }: Suite, tests: Test[]) {
  const files: { file: string; count: number; time: number }[] = [];
  for (const { file, time } of tests) {
    const known = files.find((each) => each.file === file);
    if (known) {
      known.count++;
      known.time += time;
    } else files.push({ file, count: 1, time });
  }

  return [
    `${title}, the slowest tests:`,
    ...slowestFirst(tests)
      .slice(0, SLOWEST)
      .map(({ file, name, time }) => line(time, `${file}: ${name}`)),
    `${title}, the slowest files:`,
    ...slowestFirst(files)
      .slice(0, SLOWEST)
      .map(({ file, count, time }) => line(time, `${file} (${count})`)),
    `To make one dormant: ${tag}.`,
    "",
  ];
}

/** So that an old one is never taken for a new one. */
export function forgetReports() {
  for (const report of suites.flatMap((suite) => reportsOf(suite, "all")))
    rmSync(path.join(folder, report), { force: true });
}

/** Of one part of the check, or of "all". */
export function readReports(part: string) {
  const counts: string[] = [];
  const slowest: string[] = [];
  let areComplete = true;
  for (const suite of suites.filter((each) => reportsOf(each, part).length)) {
    const name = suite.title.toLowerCase();
    try {
      const tests = readTests(suite, part);
      const ran = tests.filter(({ result }) => result !== "skipped");
      const count = (which: Test["result"]) =>
        tests.filter(({ result }) => result === which).length;
      counts.push(
        `${name} ${count("passed")} passed, ${count("failed")} failed, ${count("skipped")} skipped`,
      );
      slowest.push(...describe(suite, ran));
      areComplete &&= count("passed") > 0 && count("failed") === 0;
    } catch {
      counts.push(`${name} tests didn't run to the end`);
      areComplete = false;
    }
  }
  return { counts: counts.length ? `: ${counts.join("; ")}` : "", slowest, areComplete };
}
