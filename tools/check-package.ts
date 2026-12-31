/**
 * Packs the app as npm would publish it, then installs and starts that copy from an empty
 * folder: `npm run check:package`. Nothing is published, and everything it makes goes in a
 * temporary folder, apart from what uv keeps in its own cache.
 */

import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const isWindows = process.platform === "win32";
const repo = path.resolve(import.meta.dirname, "..");
// A space and an accent, because people's folders have those.
const temporary = mkdtempSync(path.join(tmpdir(), "ecad package é "));
const home = path.join(temporary, "home");
const files = path.join(temporary, "my files");
const npmCache = path.join(temporary, "npm");
const installs = path.join(home, "python");
/** In place of the real Documents, which has to be left alone. */
const documents = path.join(temporary, "Documents");
const environment = {
  ...process.env,
  EVERYDAYCAD_HOME: home,
  EVERYDAYCAD_DOCUMENTS: documents,
  BROWSER: "none",
};

interface Run {
  process: ChildProcess;
  output: () => string;
  exited: Promise<number | null>;
}

/** Gives back a code of its own, to see that it comes through. */
const SCRIPT = `import sys

import everydaycad as ecad
from sizes import WIDTH

model = ecad.new("My part")
part = model.add_part("Plate")
outline = part.add_sketch("Outline")
outline.rectangle(WIDTH, 20)
part.extrude(outline, float(sys.argv[2]))
print(part.size)
model.save("my part.ecad.json")
sys.exit(3)
`;

const runs: Run[] = [];

function start(command: string, args: string[], env: NodeJS.ProcessEnv = environment): Run {
  const child = spawn(command, args, {
    cwd: files,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows, // In a group of its own, as in a terminal.
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (data: Buffer) => {
      output += data.toString();
    });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on("exit", resolve);
    child.on("error", reject);
  });
  const run = { process: child, output: () => output, exited };
  runs.push(run);
  return run;
}

/** npm's own programs, run the same way on Windows and Linux. */
function npm(name: "npm" | "npx", args: string[]): [string, string[]] {
  const script = process.env.npm_execpath;
  assert(script, "Start this with: npm run check:package");
  return [process.execPath, [path.join(path.dirname(script), `${name}-cli.js`), ...args]];
}

async function until<T>(what: string, look: () => T | Promise<T>, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Waited ${seconds} seconds for ${what}.`);
    await sleep(20);
  }
}

/** Waits until it says where it is, and gives that without the file it shows. */
function address(run: Run, seconds = 60): Promise<string> {
  return until(
    "the address",
    () => {
      assert.equal(run.process.exitCode, null, `It stopped:\n${run.output()}`);
      const found = /EverydayCAD is at (http:\S+)/.exec(run.output())?.[1];
      return found && new URL(found).origin;
    },
    seconds,
  );
}

function connect(at: string) {
  const options = { headers: { Origin: at } };
  // @ts-expect-error Node takes options here, but the browser's types don't know that.
  return new WebSocket(`${at.replace("http", "ws")}/ws`, options);
}

/** Sends the server one message as the page does, and gives its reply. */
async function ask(at: string, message: { kind: string } & Record<string, unknown>) {
  const socket = connect(at);
  let reply: Record<string, unknown> | undefined;
  socket.addEventListener("open", () => socket.send(JSON.stringify({ id: 1, ...message })));
  socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string") return;
    const said: Record<string, unknown> = JSON.parse(data);
    if (said.reply_to === 1) reply = said;
  });
  const found = await until(`the reply to ${message.kind}`, () => reply);
  socket.close();
  return found;
}

const example = "two-plates.ecad.json";
/** The history of the file, as text. */
const history = async (at: string) =>
  JSON.stringify(await ask(at, { kind: "list_versions", name: example, count: 10 }));

/** Opens a file as the page does, and waits for its solids. */
async function solidsArrive(at: string) {
  const socket = connect(at);
  socket.binaryType = "arraybuffer";
  let solids = 0;
  socket.addEventListener("open", () =>
    socket.send(JSON.stringify({ kind: "open", id: 1, name: example })),
  );
  socket.addEventListener("message", ({ data }) => {
    if (data instanceof ArrayBuffer) solids = data.byteLength;
  });
  await until("the solids", () => solids > 1000);
  socket.close();
}

/**
 * Every process that this one started, and the ones those started. Windows gives the id of one that
 * ended to a new one, so an old process can seem to be the child of a newer one. It isn't ours then,
 * and going by it could go around in a circle.
 */
function family(pid: number): number[] {
  const list = isWindows
    ? execFileSync("powershell", [
        "-NoProfile",
        "-Command",
        'Get-CimInstance Win32_Process | % { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.Ticks)" }',
      ])
    : execFileSync("ps", ["-eo", "pid=,ppid="]);
  const all = list
    .toString()
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/).map(Number))
    .map(([id = 0, parent = 0, began = 0]) => ({ id, parent, began }));
  const found = new Set([pid]);
  for (const one of found) {
    const began = all.find(({ id }) => id === one)?.began ?? 0;
    for (const each of all)
      if (each.id && each.parent === one && each.began >= began) found.add(each.id);
  }
  found.delete(pid);
  return [...found];
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits for it to stop by itself, and gives its exit code. */
async function ended(run: Run): Promise<number | null> {
  const { process: child } = run;
  await until("it to stop", () => child.exitCode !== null || child.signalCode !== null);
  return run.exited;
}

const allGone = (pids: number[]) => until("every process to stop", () => !pids.some(isRunning), 15);
const finished = () => readdirSync(installs).filter((id) => hasNote(id));
const hasNote = (id: string) => existsSync(path.join(installs, id, "finished"));

const began = Date.now();
function done(what: string) {
  console.log(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s  ${what}`);
}

async function check() {
  mkdirSync(files);
  cpSync(
    path.join(repo, "examples", "two-plates.ecad.json"),
    path.join(files, "two-plates.ecad.json"),
  );

  // Someone else's, in the same place. It has to stay.
  const theirs = path.join(installs, "my-project", "notes.txt");
  mkdirSync(path.dirname(theirs), { recursive: true });
  writeFileSync(theirs, "Keep me");

  const [command, args] = npm("npm", ["pack", "--json", "--pack-destination", temporary]);
  execFileSync(command, args, { cwd: repo, stdio: ["ignore", "ignore", "inherit"] });
  const packed = readdirSync(temporary).find((name) => name.endsWith(".tgz"));
  assert(packed);
  done("packed");

  const npx = npm("npx", ["--yes", "--cache", npmCache, "--package", path.join(temporary, packed)]);
  npx[1].push("--", "everydaycad", files);

  // Without uv. Only Node is left on the PATH.
  const paths = Object.keys(process.env).filter((name) => name.toUpperCase() === "PATH");
  const without: NodeJS.ProcessEnv = { ...environment };
  for (const name of paths) delete without[name];
  without.PATH = isWindows ? `${process.env.SystemRoot}\\System32` : "/usr/bin:/bin";
  without.PATH = `${path.dirname(process.execPath)}${path.delimiter}${without.PATH}`;
  const noUv = start(...npx, without);
  assert.equal(await ended(noUv), 1, noUv.output());
  assert.match(noUv.output(), /needs uv/);
  assert.match(noUv.output(), /docs\.astral\.sh\/uv/);
  assert.deepEqual(readdirSync(installs), ["my-project"]);
  done("said that uv is missing");

  const inNpx = path.join(npmCache, "_npx");
  const app = path.join(inNpx, readdirSync(inNpx)[0] ?? "", "node_modules", "everydaycad");
  const launcher = path.join(app, "dist", "everydaycad.mjs");

  // Before anything is installed.
  const asked = start(process.execPath, [launcher, "--help"]);
  assert.equal(await ended(asked), 0, asked.output());
  assert.match(asked.output(), /npx everydaycad python /);
  const version = start(process.execPath, [launcher, "--version"]);
  assert.equal(await ended(version), 0, version.output());
  assert.match(version.output(), /^EverydayCAD \d+\.\d+\.\d+\n$/);
  const fake = 'Object.defineProperty(process.versions, "node", { value: "18.20.8" })';
  const preload = `data:text/javascript,${encodeURIComponent(fake)}`;
  const old = start(process.execPath, ["--import", preload, launcher, files]);
  assert.equal(await ended(old), 1, old.output());
  assert.match(old.output(), /^EverydayCAD needs Node \d+ or newer, and this is Node 18\.20\.8\./);
  assert.deepEqual(readdirSync(installs), ["my-project"]);
  done("answered --help and --version, and said that Node is too old");

  // Cut an install off halfway, as closing the terminal or a crash would.
  const cutOff = start(process.execPath, [launcher, files]);
  const partOf = (id: string) =>
    path.join(installs, id, "env", isWindows ? "Lib" : "lib/python3.13", "site-packages");
  const half = await until(
    "an install to be halfway",
    () => {
      assert.equal(cutOff.process.exitCode, null, cutOff.output());
      return readdirSync(installs).find(
        (id) => existsSync(partOf(id)) && readdirSync(partOf(id)).length > 5,
      );
    },
    300,
  );
  assert(cutOff.process.pid);
  const uv = family(cutOff.process.pid);
  assert(uv.length, "uv was done already");
  for (const pid of [cutOff.process.pid, ...uv]) if (isRunning(pid)) process.kill(pid, "SIGKILL");
  await ended(cutOff);
  await allGone(uv);
  const pieces = readdirSync(partOf(half)).length;
  assert(!hasNote(half));
  done(`cut an install off, with ${pieces} things in site-packages`);

  // The way that people start it. It has to notice, and install again.
  const first = start(...npx);
  const at = await address(first, 300);
  assert.match(first.output(), /cut off/);
  assert.equal(finished().length, 1);
  const [good = ""] = finished();
  assert(readdirSync(partOf(good)).length > pieces, "The first install wasn't really cut off");
  done("installed again and started with npx");

  const page = await (await fetch(at)).text();
  const script = /src="([^"]+\.js)"/.exec(page)?.[1];
  assert(script, page);
  assert.equal((await fetch(new URL(script, at))).status, 200);
  // Its CAD libraries load while the next check goes on.
  const firstSolids = solidsArrive(at);
  firstSolids.catch(() => {}); // Awaited below.
  await until("the half install to be removed", () => !existsSync(path.join(installs, half)));
  done("served the built page, and removed the half install");

  // Another one at the same time: the port is taken, and nothing is installed again.
  const second = start(process.execPath, [launcher, files]);
  const otherAddress = await address(second);
  assert.notEqual(otherAddress, at);
  assert.match(second.output(), /Port 4870 is taken/);
  assert.doesNotMatch(second.output(), /Setting up/);
  await Promise.all([firstSolids, solidsArrive(otherAddress)]);
  done("started a second one on another port, and both built the solids of a file");

  // A save keeps the version before it in the same folder, as `npm start` does.
  const base = readFileSync(path.join(files, example), "utf8");
  const saved = await ask(at, {
    kind: "save",
    name: example,
    file: JSON.parse(base.replace(/("name": "length", "value": )60/, "$175")),
    base: JSON.parse(base),
    note: "Saved from the package",
  });
  assert.equal(saved.kind, "saved", JSON.stringify(saved));
  assert(existsSync(path.join(files, ".everydaycad")));
  assert.match(await history(at), /Saved from the package/);
  done("saved a file, and its history has it");

  // A script of someone's own, in their folder, with a module beside it.
  writeFileSync(path.join(files, "sizes.py"), "WIDTH = 30\n");
  writeFileSync(path.join(files, "my part.py"), SCRIPT);
  const ran = start(npx[0], [...npx[1].slice(0, -1), "python", "my part.py", "--deep", "5"]);
  assert.equal(await ended(ran), 3, ran.output());
  assert.match(ran.output(), /\(30\.0, 20\.0, 5\.0\)/);
  assert(existsSync(path.join(files, "my part.ecad.json")));
  const guide = start(process.execPath, [launcher, "python", "-m", "everydaycad"]);
  assert.equal(await ended(guide), 0, guide.output());
  assert.match(guide.output(), /a guide for AI agents/);
  done("ran a script with the installed copy, and printed the guide for agents");

  // The way that people do it in a clone, where npm starts it in the repo.
  const inClone = path.join(files, "in a clone.py");
  writeFileSync(inClone, "import sys\nimport everydaycad\nprint(sys.argv[1:])\nsys.exit(3)\n");
  const [node, inRepo] = npm("npm", ["--prefix", repo, "run", "python", "--"]);
  const fromClone = start(node, [...inRepo, inClone, "--size", "5"]);
  assert.equal(await ended(fromClone), 3, fromClone.output());
  assert.match(fromClone.output(), /\['--size', '5'\]/);
  done("ran a script with `npm run python`");

  // Kill only the launcher, so that Python has to notice by itself.
  assert(second.process.pid && first.process.pid);
  const seconds = family(second.process.pid);
  assert(seconds.length >= 2, "Expected the server and the process that builds");
  second.process.kill("SIGKILL");
  await allGone(seconds);
  assert(isRunning(first.process.pid));
  done("killed that one, and its Python stopped too");

  // A new version. The one that is still running keeps its own Python.
  appendFileSync(path.join(app, "engine", "src", "everydaycad", "__init__.py"), "\n# Newer\n");
  const third = start(process.execPath, [launcher, files]);
  const newest = await address(third, 300);
  assert.match(third.output(), /Setting up/);
  await Promise.all([solidsArrive(newest), solidsArrive(at)]);
  assert.equal(finished().length, 2);
  done("updated Python for a changed version, beside the one still running");

  const all = [first, third].flatMap((run) => (run.process.pid ? family(run.process.pid) : []));
  assert(third.process.pid);
  // Ctrl+C reaches everything in the terminal. Node can't press it on Windows, so there
  // this kills them instead.
  for (const pid of [first.process.pid, third.process.pid])
    process.kill(isWindows ? pid : -pid, "SIGINT");
  await Promise.all([ended(first), ended(third)]);
  if (isWindows) for (const pid of all) if (isRunning(pid)) process.kill(pid);
  await allGone(all);
  if (!isWindows)
    for (const claim of readdirSync(path.join(home, "in-use")))
      assert(![...all, third.process.pid].includes(Number(claim.split(".")[1])), claim);
  done("stopped them, and nothing is left running");

  // This time by the file.
  const last = start(process.execPath, [launcher, path.join(files, example)]);
  const again = await address(last);
  assert.doesNotMatch(last.output(), /Setting up/);
  assert(last.output().includes(`/#file=${example}`), last.output());
  assert.match(await history(again), /Saved from the package/);
  await until("the old version to be removed", () => readdirSync(installs).length === 2);
  assert(existsSync(theirs));
  done("started again without installing, with the history still there, and removed the old one");

  // Only now, as two that start together would both remove the old one, and get in each other's way.
  const pathless = start(process.execPath, [launcher]);
  await address(pathless);
  const own = path.join(documents, "EverydayCAD");
  await until("the folder", () => pathless.output().includes(`files in ${own}`));
  assert(existsSync(own));
  done("started without a path, on a new folder in Documents");
}

try {
  await check();
} catch (error) {
  for (const { output } of runs) console.error(`--- One run said:\n${output()}`);
  throw error;
} finally {
  for (const { process: child } of runs) {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) continue;
    for (const pid of [child.pid, ...family(child.pid)]) if (isRunning(pid)) process.kill(pid);
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
