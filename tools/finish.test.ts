/**
 * Tries `npm run finish` on bad cases, in throwaway clones with a made-up GitHub:
 * `node --test tools/finish.test.ts`. By hand, after a change to it. GitHub doesn't run it.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { pathToFileURL } from "node:url";

const OWN = "1+someone@users.noreply.github.com";
const SECRET = "someone.real@example.com";
const tools = import.meta.dirname;
const temporary = mkdtempSync(path.join(tmpdir(), "ecad-finish-"));
after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 5 }));

/** Takes the place of `gh`. Pull request 7 closes issue 3, whose parent is 1. */
const fake = path.join(temporary, "fake-gh.mjs");
writeFileSync(
  fake,
  `import child from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const real = child.execFileSync;
const file = process.env.FAKE_GITHUB;
child.execFileSync = (command, args, options) => {
  if (command !== "gh") return real(command, args, options);
  const state = JSON.parse(readFileSync(file, "utf8"));
  if (args[0] === "pr") {
    const main = real("git", ["ls-remote", "origin", "refs/heads/main"], { cwd: options.cwd, encoding: "utf8" });
    if (main.startsWith(state.request.headRefOid)) state.request.state = "MERGED";
    return JSON.stringify(state.request);
  }
  if (args[0] === "issue") {
    writeFileSync(file, JSON.stringify({ ...state, closed: [...state.closed, args[2]] }));
    return "";
  }
  // Newest first, as GitHub does.
  const runs = state.runs.map((run, id) => ({ databaseId: id, id, attempt: 1, url: "https://run", run_attempt: 1, html_url: "https://run/runs/" + id, ...run })).toReversed();
  if (args[0] === "run") return JSON.stringify(runs.filter(({ commit }) => commit === args[args.indexOf("--commit") + 1]));
  if (args[1].includes("/actions/runs?branch=main")) return JSON.stringify({ workflow_runs: runs.filter((run) => run.path) });
  if (args[1].includes("/attempts/")) {
    const [id, , attempt] = args[1].split("/").slice(5);
    return JSON.stringify({ status: "completed", conclusion: runs.find((run) => run.id === Number(id)).earlier[attempt - 1] });
  }
  if (args[1].includes("/actions/runs/")) {
    const { minutes } = runs.find((run) => run.id === Number(args[1].split("/")[5]));
    const job = (name, minute) => ({ name, conclusion: "success", started_at: "2026-01-01T00:00:00Z", completed_at: \`2026-01-01T00:0\${minute}:30Z\` });
    if (minutes === 0) return JSON.stringify({ jobs: [] });
    return JSON.stringify({ jobs: [job("page on windows", minutes), job("page on ubuntu", 1), job("result", 9)] });
  }
  const isClosed = state.closed.includes("3");
  const parent = { number: 1, title: "All", state: "OPEN", subIssuesSummary: { total: 2, completed: 1 + isClosed } };
  return JSON.stringify({ data: { repository: { issue: { state: isClosed ? "CLOSED" : "OPEN", parent } } } });
};
syncBuiltinESMExports();
`,
);

const model = path.join(temporary, "model");
let count = 0;

/** A clone with one good commit on a branch, checked and passed. */
function start() {
  count += 1;
  const folder = path.join(temporary, `case-${count}`);
  // Made once, as starting git that often is slow.
  if (count > 1) cpSync(model, folder, { recursive: true });
  const clone = path.join(folder, "hidden_place", "everydaycad");
  const global = path.join(folder, "gitconfig");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: global,
    FAKE_GITHUB: path.join(folder, "github.json"),
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: clone, env, encoding: "utf8", stdio: "pipe" }).trim();
  const write = (file: string, text: string | Buffer) => {
    mkdirSync(path.dirname(path.join(clone, file)), { recursive: true });
    writeFileSync(path.join(clone, file), text);
  };
  const commit = (file: string, text: string | Buffer, message = "Change") => {
    write(file, text);
    git("add", "-A");
    git("commit", "-qm", message);
  };
  const head = () => git("rev-parse", "HEAD");
  const runs: object[] = [];
  /** Says how the check on GitHub went for the current commit. */
  const check = (conclusion: string, minutes = 2) =>
    runs.push({ commit: head(), status: conclusion ? "completed" : "queued", conclusion, minutes });
  const pass = () => check("success");
  /** Says how a run on `main` went, or that it is still going. Gives its address. */
  const onMain = (conclusion: string, more: object = {}) => {
    const status = conclusion ? "completed" : "in_progress";
    const workflow = { path: ".github/workflows/tests.yml", head_sha: "", minutes: 2 };
    runs.push({ ...workflow, status, conclusion: conclusion || null, ...more });
    return `https://run/runs/${runs.length - 1}`;
  };
  const text = { body: "Closes #3" };
  const finish = async (...args: string[]) => {
    const request = {
      title: "Something",
      body: text.body,
      state: "OPEN",
      isDraft: false,
      baseRefName: "main",
      headRefName: "work",
      headRefOid: head(),
      url: "https://github.com/someone/everydaycad/pull/7",
      closingIssuesReferences: [
        { number: 3, url: "https://github.com/someone/everydaycad/issues/3" },
        { number: 4, url: "https://github.com/other/thing/issues/4" },
      ],
    };
    writeFileSync(env.FAKE_GITHUB ?? "", JSON.stringify({ request, runs, closed: [] }));
    const all = ["--import", pathToFileURL(fake).href, "tools/finish.ts", ...args];
    const run = spawn(process.execPath, all, { cwd: clone, env });
    let said = "";
    run.stdout.on("data", (some) => (said += String(some)));
    run.stderr.on("data", (some) => (said += String(some)));
    const [status] = await once(run, "close");
    return { status, text: said };
  };
  const main = () => git("ls-remote", "origin", "refs/heads/main").slice(0, 40);

  const here = { clone, git, write, commit, head, check, pass, onMain, text, finish, main, env };
  if (count > 1) {
    pass();
    return here;
  }

  mkdirSync(clone, { recursive: true });
  writeFileSync(global, `[user]\n\tname = Real DName\n\temail = ${SECRET}\n`);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", path.join(folder, "remote.git")]);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "someone");
  git("config", "user.email", OWN);
  git("remote", "add", "origin", "../../remote.git");
  cpSync(tools, path.join(clone, "tools"), {
    recursive: true,
    // Not this test, as names that `main` has already count as public.
    filter: (file) => file === tools || /(?<!\.test)\.ts$/.test(file),
  });
  cpSync(path.join(tools, "../test-budget.json"), path.join(clone, "test-budget.json"));
  commit("a.txt", "one\n", "First");
  git("push", "-q", "origin", "main");
  git("switch", "-qc", "work");
  commit("a.txt", "two\n", "Second");
  pass();
  cpSync(folder, model, { recursive: true });
  return here;
}

/** It has to refuse, both when looking and when told to land, and leave `main` alone. */
async function refuses(here: ReturnType<typeof start>, why: RegExp) {
  const before = here.main();
  for (const args of [[], ["7", "--land", here.head()]]) {
    const { status, text } = await here.finish(...args);
    assert.equal(status, 1, text);
    assert.match(text, why);
    assert.doesNotMatch(text, new RegExp(SECRET));
  }
  assert.equal(here.main(), before);
}

// Side by side, as each starts git many times.
void describe("npm run finish", { concurrency: 5 }, () => {
  void test("lands a good one, and closes its issue", async () => {
    const here = start();
    const before = here.main();
    const look = await here.finish("7");
    assert.equal(look.status, 0, look.text);
    assert.match(look.text, /READY/);
    assert.equal(here.main(), before, "looking changes nothing");
    const run = here.onMain("", { head_sha: here.head() });
    const land = await here.finish("7", "--land", here.head());
    assert.equal(land.status, 0, land.text);
    assert.match(land.text, /Its tests run on `main` now[^]*gh run watch 1 /);
    assert.ok(land.text.includes(run));
    assert.equal(here.main(), here.head());
    assert.match(land.text, /Issue 3 is closed[^]*LAST ONE/);
    assert.doesNotMatch(land.text, /Issue 4/, "one of another repository");
    // Again, such as after GitHub was too slow.
    assert.equal((await here.finish("7", "--land", here.head())).status, 0);
  });

  void test("refuses without a check, after a failed one, and with that of another commit", async () => {
    const here = start();
    const land = async () => (await here.finish("7", "--land", here.head())).text;
    const before = here.main();
    here.commit("a.txt", "three\n");
    assert.match(await land(), /NOT READY[^]*hasn't checked this commit/);
    here.check("");
    assert.match(await land(), /NOT READY[^]*isn't done yet/);
    here.check("failure");
    assert.match(await land(), /NOT READY[^]*last check failed/);
    here.pass();
    here.check("cancelled");
    const { status, text } = await here.finish("7");
    assert.equal(status, 0, text);
    assert.match(text, /started 4 times/);
    here.check("success", 4);
    assert.match((await here.finish("7")).text, /took 4:30 \(page on windows\)/);
    here.check("failure");
    assert.match(await land(), /NOT READY[^]*last check failed/);
    assert.equal(here.main(), before);
  });

  void test("lands nothing while the tests on main fail, except what repairs them", async () => {
    const here = start();
    const before = here.main();
    const older = here.onMain("failure");
    here.onMain("success");
    assert.equal((await here.finish("7")).status, 0, "an older failure is over");

    const failed = here.onMain("failure");
    const next = here.onMain("failure"); // Of a merge right behind it.
    here.onMain("failure", { minutes: 0 }); // As when the workflow has a mistake.
    // None of these say that it is fine again.
    here.onMain("cancelled");
    here.onMain("");
    here.onMain("success", { path: ".github/workflows/dormant.yml" });
    here.onMain("success", { path: ".github/workflows/caches.yml" });
    for (const body of [
      "Closes #3",
      `Repairs main: ${older}`,
      `See ${failed}`,
      `Repairs main: ${failed}0`,
    ]) {
      here.text.body = body;
      // oxlint-disable-next-line no-await-in-loop
      const { status, text } = await here.finish("7", "--land", here.head());
      assert.equal(status, 1, text);
      assert.match(text, /NOT READY[^]*tests on `main` fail/);
      assert.ok(text.includes(`Repairs main: ${failed}\n`), text);
    }
    assert.equal(here.main(), before);
    assert.equal((await here.finish()).status, 0, "it may still be pushed");

    here.onMain("", { head_sha: here.head() });
    here.text.body = `Repairs main: ${next}`;
    assert.equal((await here.finish("7")).status, 0, "any that failed since they passed");
    here.text.body = `Closes #3\r\n\r\nRepairs main: ${failed}\r\n`;
    const { status, text } = await here.finish("7", "--land", here.head());
    assert.equal(status, 0, text);
    assert.match(text, /says that it repairs them/);
    assert.equal(here.main(), here.head());
  });

  void test("knows that a failed run on main failed, also while it runs again", async () => {
    const here = start();
    here.onMain("success");
    here.onMain("", { run_attempt: 2, earlier: ["failure"] });
    assert.match((await here.finish("7")).text, /NOT READY[^]*tests on `main` fail/);
    here.onMain("cancelled", { run_attempt: 3, earlier: ["failure", "cancelled"] });
    assert.match((await here.finish("7")).text, /NOT READY[^]*tests on `main` fail/);
    here.onMain("success", { run_attempt: 2, earlier: ["failure"] });
    here.onMain("", { run_attempt: 2, earlier: ["success"] });
    assert.equal((await here.finish("7")).status, 0);
  });

  void test("says when the dormant tests failed, and when main is slow", async () => {
    const here = start();
    const quiet = await here.finish("7");
    assert.match(quiet.text, /haven't run to the end on `main` yet/);
    assert.doesNotMatch(quiet.text, /dormant|typically/);
    const dormant = { path: ".github/workflows/dormant.yml" };
    here.onMain("success", dormant);
    const night = here.onMain("failure", dormant);
    here.onMain("", dormant);
    for (const minutes of [9, 4, 1, 4]) here.onMain("success", { minutes });
    const four = await here.finish("7");
    assert.equal(four.status, 0, four.text);
    assert.ok(four.text.includes(`dormant tests failed: ${night}`), four.text);
    assert.doesNotMatch(four.text, /typically/, "four runs say too little");
    here.onMain("success", { minutes: 5 });
    here.onMain("cancelled", { minutes: 1 });
    assert.match((await here.finish("7")).text, /typically take 4:30, over the 4:00/);
    here.onMain("success", { minutes: 1 });
    here.onMain("success", { minutes: 1 });
    here.onMain("success", dormant);
    assert.doesNotMatch((await here.finish("7")).text, /typically|dormant/);
  });

  void test("before a push, needs no check", async () => {
    const here = start();
    here.commit("a.txt", "three\n");
    const { status, text } = await here.finish();
    assert.equal(status, 0, text);
    assert.match(text, /READY TO PUSH/);
  });

  void test("refuses changes that aren't committed", async () => {
    const here = start();
    here.write("b.txt", "new\n");
    const { status, text } = await here.finish();
    assert.equal(status, 1);
    assert.match(text, /aren't committed/);
  });

  void test("refuses private things in the text for a pull request", async () => {
    const here = start();
    const file = path.join(here.clone, "..", "text.md");
    writeFileSync(file, "Fine.\n");
    assert.equal((await here.finish("--text", file)).status, 0);
    writeFileSync(file, `Made by ${SECRET}.\n`);
    const { status, text } = await here.finish("--text", file);
    assert.equal(status, 1);
    assert.match(text, /something private in/);
    here.git("switch", "-qc", "hidden_place");
    assert.match((await here.finish()).text, /private in the name of the branch/);
  });

  void test("refuses without the newest main", async () => {
    const here = start();
    const work = here.head();
    here.git("switch", "-q", "main");
    here.commit("c.txt", "from another\n");
    here.git("push", "-q", "origin", "main");
    here.git("switch", "-q", "work");
    assert.equal(here.head(), work);
    await refuses(here, /doesn't have the newest/);
  });

  void test("refuses another address, of the author or the committer", async () => {
    const here = start();
    const commits = ["AUTHOR_EMAIL", "COMMITTER_EMAIL", "AUTHOR_NAME"].map((who) => {
      here.env[`GIT_${who}`] = "other@example.com";
      here.commit("a.txt", `${who}\n`);
      delete here.env[`GIT_${who}`];
      return here.git("rev-parse", "--short=7", "HEAD");
    });
    here.pass();
    for (const commit of commits)
      await refuses(here, new RegExp(`${commit} has another name or address`));
  });

  void test("refuses private things, also if a later commit takes them out", async () => {
    const places: [string, string | Buffer, string?][] = [
      ["b.md", `Ask ${SECRET}.\n`],
      ["b.md", "Ask Real DName.\n"],
      ["b.md", "Ask Real\nD'Name.\n"],
      ["b.json", `{"text": "By\\n${SECRET}"}\n`],
      ["b.md", `mailto:${SECRET.replace("@", "%40")}\n`],
      ["b.md", "Run D:\\hidden_place\\everydaycad\\x.\n"],
      ["b.json", '{"folder": "D:\\\\Hidden_Place\\\\x"}\n'],
      ["b.md", "In projects/D--hidden-place-everydaycad.\n"],
      ["hidden_place/\u00e9.md", ""],
      ["b.txt", Buffer.from(`Ask\n${SECRET}\n`, "utf16le")],
      ["b.png", Buffer.concat([Buffer.from([137, 80, 0, 10, 0]), Buffer.from(` ${SECRET} `)])],
      ["b.md", "Fine.\n", `Change\n\nFor ${SECRET}`],
    ];
    const here = start();
    const commits = places.map(([file, text, message]) => {
      here.commit(file, text, message);
      const added = here.git("rev-parse", "--short=7", "HEAD");
      here.git("rm", "-q", file);
      here.git("commit", "-qm", "Take it out");
      return added;
    });
    here.pass();
    const { status, text } = await here.finish();
    assert.equal(status, 1);
    for (const [index, commit] of commits.entries())
      assert.match(text, new RegExp(`something private .* in .*${commit}`), String(places[index]));
    assert.doesNotMatch(text, new RegExp(SECRET));
  });

  void test("refuses private things that were added while merging", async () => {
    const here = start();
    here.git("switch", "-q", "main");
    here.commit("c.txt", "from another\n");
    here.git("push", "-q", "origin", "main");
    here.git("switch", "-q", "work");
    here.git("merge", "-q", "--no-commit", "main");
    here.commit("c.txt", `from ${SECRET}\n`, "Merge");
    here.pass();
    await refuses(here, /something private .* in c\.txt/);
  });

  void test("lets a line change that has a name on main already", async () => {
    const here = start();
    here.git("switch", "-q", "main");
    here.commit("LICENSE", "2025 Real DName\n");
    here.git("push", "-q", "origin", "main");
    here.git("switch", "-q", "work");
    here.git("merge", "-q", "main");
    here.commit("LICENSE", "2026 Real DName\n");
    here.pass();
    const { status, text } = await here.finish();
    assert.equal(status, 0, text);
  });

  void test("refuses a merge of more than two", async () => {
    const here = start();
    for (const branch of ["x", "y"]) {
      here.git("switch", "-qc", branch, "main");
      here.commit(`${branch}.txt`, "Fine.\n");
    }
    here.git("switch", "-q", "work");
    here.git("merge", "-q", "x", "y");
    here.pass();
    await refuses(here, /merges more than one branch/);
  });

  void test("lands only the commit that was looked at", async () => {
    const here = start();
    const before = here.main();
    const looked = here.head();
    here.commit("a.txt", "three\n");
    here.pass();
    const { status, text } = await here.finish("7", "--land", looked);
    assert.equal(status, 1);
    assert.match(text, /Nothing was done/);
    assert.equal(here.main(), before);
  });

  void test("shows changes to decisions, the budget and dependencies", async () => {
    const here = start();
    here.write("docs/decisions.md", "Now with Electron.\n");
    here.write("test-budget.json", "{}\n");
    here.write("web/vite.config.ts", "// dormant\n");
    here.write("web/src/a/b.test.ts", "// dormant\n");
    here.commit("package.json", "{}\n", "Doesn't fix #13 yet");
    here.pass();
    const { status, text } = await here.finish();
    assert.equal(status, 0, text);
    assert.match(
      text,
      /\+Now with Electron[^]*wanted\? docs\/decisions.md, package.json, test-budget/,
    );
    assert.match(text, /dormant, or awake: 1[^]*issues too: #13[^]*check: web\/vite\.config/);
  });
});
