// @vitest-environment node
import { spawnSync } from "node:child_process";
import path from "node:path";

import { expect, test } from "vite-plus/test";

import { answerTo } from "./help";

const root = path.resolve(import.meta.dirname, "../..");

/** What `npm start` runs, as if Node were this version. */
function start(version: string, ...typed: string[]) {
  const fake = `Object.defineProperty(process.versions, "node", { value: "${version}" })`;
  const script = path.join(root, "web/launcher/start-clone.js");
  const args = ["--import", `data:text/javascript,${encodeURIComponent(fake)}`, script, ...typed];
  return spawnSync(process.execPath, args, { encoding: "utf8" });
}

test("a Node that is too old stops with what to do", () => {
  const old = start("18.20.8", "--help");
  expect(old.stderr).toBe(
    "EverydayCAD needs Node 26 or newer, and this is Node 18.20.8.\n" +
      "Get a newer one at https://nodejs.org, then open a new terminal and start again.\n",
  );
  expect(old.stdout).toBe("");
  expect(old.status).toBe(1);
});

test("the oldest Node that is enough goes on, and --help says what can be typed", () => {
  const { stdout, stderr, status } = start("26.0.0", "--help");
  expect(stderr).toBe("");
  expect(status).toBe(0);
  expect(stdout).toContain("npm start ../my-parts ");
  expect(stdout).toContain('npm start "../my-parts/Key tag.ecad.json" ');
  expect(stdout).toContain("npm run python ../my-parts/thicker.py ");
  expect(stdout).toContain("npm start -- --version ");
});

test("--version has the number, and the commit only in a clone", () => {
  const commands = { start: "", python: "", options: "" };
  expect(answerTo("--version", commands, root)).toMatch(
    /^EverydayCAD \d+\.\d+\.\d+ \(commit [0-9a-f]{7,}\)$/,
  );
  expect(answerTo("-v", commands, path.join(root, "web"))).not.toContain("commit");
  expect(answerTo("my-parts", commands, root)).toBeUndefined();
  expect(answerTo(undefined, commands, root)).toBeUndefined();
});
