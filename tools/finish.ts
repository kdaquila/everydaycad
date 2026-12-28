/**
 * The last step of a pull request.
 *
 * - `npm run finish` looks at the commit you are on, before it is pushed. Changes nothing.
 * - `npm run finish -- --text <file>` also looks for private things in the text of a pull request.
 * - `npm run finish -- 12` looks at pull request 12, and at its check on GitHub.
 * - `npm run finish -- 12 --land <commit>` then puts exactly that commit on `main`, and closes the issues.
 *
 * `node --test tools/finish.test.ts` tries it on bad cases. The full check leaves those out.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { gh, machinesOf } from "./machines.ts";
import { git } from "./turns.ts";

const root = path.resolve(import.meta.dirname, "..");
const MAIN = "origin/main";
/** Seconds that GitHub gets to notice that the commit is on `main`. */
const PATIENCE = 30;

interface Issue {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED";
}

interface PullRequest {
  title: string;
  body: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  url: string;
  closingIssuesReferences: { number: number; url: string }[];
}

interface Private {
  what: string;
  pattern: RegExp;
}

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const lines = (text: string) => text.split("\n").filter(Boolean);

function isIn(commit: string, other: string) {
  return (
    spawnSync("git", ["merge-base", "--is-ancestor", commit, other], { cwd: root }).status === 0
  );
}

function config(...args: string[]) {
  const { stdout } = spawnSync("git", ["config", ...args], { cwd: root, encoding: "utf8" });
  return lines(stdout.replaceAll("\r", ""));
}

function isOnMain(text: string) {
  const search = ["grep", "--quiet", "--ignore-case", "--word-regexp", "--fixed-strings"];
  return spawnSync("git", [...search, "-e", text, MAIN], { cwd: root }).status === 0;
}

/** What must never be public. Taken from this computer, so that it isn't written here. */
function privateThings(): Private[] {
  const clone = path.dirname(git("rev-parse", "--path-format=absolute", "--git-common-dir"));
  const inside = path.relative(clone, root);
  const isElsewhere = inside.startsWith("..") || path.isAbsolute(inside); // A worktree can be.
  const places = [path.dirname(clone), ...(isElsewhere ? [root] : [])];
  const ordinary = new Set(["users", "home", "everydaycad"]);
  const folders = new Set(places.flatMap((place) => place.split(/[\\/]/)));
  const [name] = config("--local", "user.name");
  const all = [
    ...config("--get-all", "user.email")
      .filter((address) => !address.endsWith("@users.noreply.github.com"))
      .map((text) => ({ what: "an email address", text })),
    ...config("--get-all", "user.name")
      .filter((other) => other !== name)
      .map((text) => ({ what: "a name", text })),
    { what: "the name of a folder", text: path.basename(homedir()) },
    ...[...folders]
      .filter((folder) => /^[^:]+$/.test(folder) && !ordinary.has(folder.toLowerCase()))
      // One that `main` has already, such as "src", says nothing about this computer.
      .filter((folder) => !isOnMain(folder))
      .map((text) => ({ what: "the name of a folder", text })),
  ];
  return all.map(({ what, text }) => {
    // Some programs write other signs between the words, such as "D--my-folder" for "D:\my_folder".
    // And a name can be written with an apostrophe that git doesn't have.
    const words = text
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
      .map((word) => (what === "a name" ? word.split(/(?!^)/u).join("['’]?") : word));
    const pattern = `(?<![\\p{L}\\p{N}])${words.join("[^\\p{L}\\p{N}]{1,3}")}(?![\\p{L}\\p{N}])`;
    return { what, pattern: new RegExp(pattern, "iu") };
  });
}

git("fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main");
const things = privateThings();

/** What kinds of private things are in a text, also as other formats write it. */
function privateIn(text: string) {
  const plain = text.replaceAll("\0", ""); // UTF-16 has these between letters.
  const unescaped = plain.replaceAll(/\\+[nrt]/g, " ");
  const decoded = plain.replaceAll(/%([0-7][\da-f])/gi, (_, code: string) =>
    String.fromCodePoint(Number.parseInt(code, 16)),
  );
  return things
    .filter(({ pattern }) => [plain, unescaped, decoded].some((some) => pattern.test(some)))
    .map(({ what }) => what);
}

function onMain(file: string) {
  const options = { cwd: root, encoding: "utf8", maxBuffer: Infinity } as const;
  return spawnSync("git", ["show", `${MAIN}:${file}`], options).stdout;
}

/** Where private things are in what these commits add. Doesn't repeat them. */
function leaksIn(commits: string[]) {
  const found = new Set<string>();
  const search = (text: string, where: string, file?: string) => {
    const kinds = privateIn(text);
    // What this file has on `main` is public already.
    const known = kinds.length && file ? privateIn(onMain(file)) : [];
    for (const what of kinds.filter((kind) => !known.includes(kind)))
      found.add(`There is something private (${what}) in ${where}.`);
  };
  for (const commit of commits) {
    const short = commit.slice(0, 7);
    search(git("log", "-1", "--format=%B", commit), `the message of ${short}`);
    // Pictures are searched as text too. For a merge, only what differs from merging by itself.
    const show = ["show", "--format=", "--no-renames", "--remerge-diff", commit];
    for (const file of git(...show, "--name-only", "-z").split("\0"))
      search(file, `the name of a file in ${short}`);
    const options = ["--text", "--no-color", "--no-ext-diff", "--no-textconv"];
    const added = new Map<string, string[]>();
    let file = "";
    for (const line of git(...show, ...options).split("\n"))
      if (line.startsWith("+++ ")) file = line.slice(4).replace(/^b\//, "");
      else if (line.startsWith("+")) added.set(file, [...(added.get(file) ?? []), line.slice(1)]);
    // Together, as a name can be on two lines.
    for (const [name, text] of added) search(text.join("\n"), `${name}, added in ${short}`, name);
  }
  return [...found];
}

interface Run {
  databaseId: number;
  status: string;
  conclusion: string;
  attempt: number;
  url: string;
}

/** How the check on GitHub went for exactly this commit. */
function checkOf(head: string) {
  const which = ["--workflow", "check.yml", "--commit", head];
  const fields = "databaseId,status,conclusion,attempt,url";
  const all: Run[] = JSON.parse(gh("run", "list", ...which, "--json", fields));
  // Newest first. A later push cancels the check of an earlier one.
  const runs = all.filter(({ conclusion }) => conclusion !== "cancelled");
  const [last] = runs;
  if (!last) return { problems: ["GitHub hasn't checked this commit."], notes: [], result: "" };
  if (last.status !== "completed")
    return { problems: [`Its check isn't done yet: ${last.url}`], notes: [], result: "" };
  if (last.conclusion !== "success")
    return { problems: [`Its last check failed: ${last.url}`], notes: [], result: "" };
  const { slowest, isOverTarget } = machinesOf(String(last.databaseId));
  const tries = all.reduce((sum, { attempt }) => sum + attempt, 0);
  return {
    problems: [],
    notes: [
      ...(isOverTarget ? [`Over the target. ${slowest}.`] : []),
      ...(tries > 1
        ? [`The check was started ${tries} times on this commit. Did it fail at first?`]
        : []),
    ],
    result: `Its check passed. ${slowest}. ${last.url}`,
  };
}

/** Everything else that keeps a commit from `main`. */
function problemsOf(head: string) {
  const problems: string[] = [];
  if (!isIn(MAIN, head)) problems.push("It doesn't have the newest `main`. Merge that in.");

  const [own] = config("--local", "user.email");
  if (!own) problems.push("This clone has no address of its own: git config --local user.email");
  const [name] = config("--local", "user.name");
  if (!name) problems.push("This clone has no name of its own: git config --local user.name");
  const written = lines(git("log", "--format=%H %ae %ce %an %cn", `${MAIN}..${head}`));
  if (!written.length) problems.push("There is nothing in it that `main` doesn't have.");
  const commits = written.map((line) => line.slice(0, head.length));
  for (const [index, commit] of commits.entries())
    if (own && name && written[index] !== `${commit} ${own} ${own} ${name} ${name}`)
      problems.push(`${commit.slice(0, 7)} has another name or address than this clone's own.`);
  for (const commit of lines(git("rev-list", "--min-parents=3", `${MAIN}..${head}`)))
    problems.push(`${commit.slice(0, 7)} merges more than one branch, which can't be searched.`);
  return [...problems, ...leaksIn(commits)];
}

/** Shows what isn't wrong, but has to be meant. */
function showForALook(head: string, more: string[]) {
  const change = `${MAIN}...${head}`;
  const changed = lines(git("diff", "--name-only", "--no-renames", change));
  const among = (pattern: RegExp) => changed.filter((file) => pattern.test(file));
  const decided = among(
    /^(docs\/decisions\.md|test-budget\.json|(web\/)?package\.json|engine\/pyproject\.toml)$/,
  );
  const differences = lines(
    git(
      "diff",
      "--no-color",
      "--unified=0",
      change,
      "--",
      "engine/tests",
      "web/src",
      "web/launcher",
    ),
  );
  const dormant = differences.filter((line) => /^[+-].*(\bdormant\b|only_awake)/.test(line)).length;
  const messages = git("log", "--format=%B", `${MAIN}..${head}`);
  const closing = [...messages.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(#\d+)/gi)]
    .map(([, issue]) => issue)
    .filter((issue, index, all) => all.indexOf(issue) === index);

  console.log(`Commits:\n${git("log", "--oneline", "--no-decorate", `${MAIN}..${head}`)}`);
  if (decided.length) console.log(`\n${git("diff", "--no-color", change, "--", ...decided)}`);
  const notes = [
    ...more,
    ...(decided.length ? [`Is every change above wanted? ${decided.join(", ")}`] : []),
    ...among(/^(package-lock\.json|engine\/uv\.lock)$/).map((file) => `Changes versions: ${file}`),
    ...(dormant ? [`Makes tests dormant, or awake: ${dormant} lines`] : []),
    ...(closing.length ? [`Commit messages close issues too: ${closing.join(", ")}`] : []),
    ...among(
      /^(tools\/[^/]+\.ts|(web\/)?vite\.config\.ts|engine\/tests\/(conftest|dormant)\.py|CLAUDE\.md|\.(claude|github)\/.*)$/,
    ).map((file) => `Changes how we work or check: ${file}`),
  ];
  if (notes.length)
    console.log(["", "To look at:", ...notes.map((note) => `- ${note}`)].join("\n"));
}

/** Whether it may go to `main`, or before there is a pull request, whether it may be pushed. */
function look(head: string, more: string[], isPushed: boolean) {
  const check = isPushed ? checkOf(head) : { problems: [], notes: [], result: "" };
  showForALook(head, check.notes);
  const problems = [...more, ...check.problems, ...problemsOf(head)];
  if (problems.length) {
    console.log(["", `NOT READY: ${head}`, ...problems.map((one) => `- ${one}`)].join("\n"));
    process.exitCode = 1;
  } else if (isPushed) console.log(`\nREADY: ${head}\n${check.result}`);
  else console.log(`\nREADY TO PUSH: ${head}`);
  return !problems.length;
}

function pullRequest(number: string): PullRequest {
  const fields =
    "title,body,state,isDraft,baseRefName,headRefName,headRefOid,url,closingIssuesReferences";
  return JSON.parse(gh("pr", "view", number, "--json", fields));
}

function problemsOfBranch(name: string) {
  return privateIn(name).length ? ["There is something private in the name of the branch."] : [];
}

function problemsOfRequest({ title, body, headRefName, state, isDraft, baseRefName }: PullRequest) {
  return [
    ...problemsOfBranch(headRefName),
    ...(state === "OPEN" ? [] : ["The pull request isn't open."]),
    ...(isDraft ? ["The pull request is a draft."] : []),
    ...(baseRefName === "main" ? [] : ["The pull request isn't for `main`."]),
    ...(privateIn(`${title}\n${body}`).length
      ? ["There is something private in the text of the pull request."]
      : []),
  ];
}

async function closeIssues(number: string, issues: number[]) {
  const end = Date.now() + PATIENCE * 1000;
  while (pullRequest(number).state !== "MERGED") {
    if (Date.now() > end) stop("GitHub doesn't show it as merged yet. Run this again later.");
    // oxlint-disable-next-line no-await-in-loop
    await sleep(2000);
  }
  const query = `query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) { issue(number: $number) {
      state parent { number title state subIssuesSummary { total completed } } } } }`;
  type Parent = Issue & { subIssuesSummary: { total: number; completed: number } };
  interface Answer {
    data: { repository: { issue: Issue & { parent: Parent | null } } };
  }
  const read = (issue: number) => {
    const place = ["-F", "owner={owner}", "-F", "name={repo}", "-F", `number=${issue}`];
    const answer: Answer = JSON.parse(gh("api", "graphql", ...place, "-f", `query=${query}`));
    return answer.data.repository.issue;
  };
  for (const issue of issues) {
    if (read(issue).state === "OPEN")
      execFileSync("gh", ["issue", "close", String(issue)], { cwd: root, stdio: "ignore" });
    console.log(`Issue ${issue} is closed.`);
  }
  const parents = new Map(
    issues.flatMap((issue) => read(issue).parent ?? []).map((parent) => [parent.number, parent]),
  );
  for (const { number: parent, title, state, subIssuesSummary } of parents.values()) {
    const left = subIssuesSummary.total - subIssuesSummary.completed;
    if (state === "CLOSED") continue;
    console.log(
      left
        ? `Its parent ${parent} (${title}) has ${left} more open.`
        : `LAST ONE: nothing else is open under ${parent} (${title}). Close it if all it asks for is done.`,
    );
  }
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { land: { type: "string" }, text: { type: "string" } },
});
const [number] = positionals;
if (values.land !== undefined && !number) stop("Say which pull request: 12 --land <commit>");

if (number) {
  const request = pullRequest(number);
  const { headRefOid: head, closingIssuesReferences } = request;
  const [repository] = request.url.split("/pull/");
  const issues = closingIssuesReferences
    .filter((issue) => issue.url.startsWith(`${repository}/issues/`))
    .map((issue) => issue.number);
  if (values.land !== undefined && values.land !== head)
    stop(`The pull request is at ${head} now, not at ${values.land}. Nothing was done.`);
  git("fetch", "--quiet", "origin", head);
  const isReady =
    (values.land !== undefined && isIn(head, MAIN)) || look(head, problemsOfRequest(request), true);
  console.log(issues.length ? `Closes ${issues.join(", ")}.` : "It closes no issue.");
  if (isReady && values.land === undefined)
    console.log(`\nTo put it on main: npm run finish -- ${number} --land ${head}`);
  else if (isReady) {
    // Not forced, so it is refused if `main` got something new in the meantime.
    if (!isIn(head, MAIN)) git("push", "origin", `${head}:refs/heads/main`);
    console.log(`\nOn main: ${head}`);
    await closeIssues(number, issues);
  }
} else {
  const more = [
    ...problemsOfBranch(git("branch", "--show-current")),
    ...(git("status", "--porcelain") ? ["There are changes that aren't committed."] : []),
    ...(values.text && privateIn(readFileSync(values.text, "utf8")).length
      ? [`There is something private in ${values.text}.`]
      : []),
  ];
  look(git("rev-parse", "HEAD"), more, false);
}
