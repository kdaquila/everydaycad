// @vitest-environment node
// These use the real Python server and real files.
import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { keepPythonRunning, type Python, startPython } from "../../dev-server.ts";
import type { EcadFile } from "../format";
import { isDraft } from "./drafts";
import { createServerStore } from "./store";

// Starting Python takes seconds on a busy computer.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let folder: string;
let python: Python;
let port: number;
let store: ReturnType<typeof createServerStore>;
let disconnect: () => void;

const state = () => store.getState();
const wide = (width: number): EcadFile => ({
  version: 2,
  variables: [{ name: "width", value: width }],
  documents: [],
});
const empty = { id: "d", name: "D", parts: [], steps: [], joints: [] };
const width = (file: EcadFile | null) => file?.variables[0]?.value;
/** A second variable, for changes that don't get in each other's way. */
const both = (one: number, two: number): EcadFile => ({
  ...wide(one),
  variables: [...wide(one).variables, { name: "height", value: two }],
});
const values = (file: EcadFile | null) => file?.variables.map(({ value }) => value);
const isSaved = () => until(() => expect(state().saved).toBe(true));
/** The history has a folder of its own, out of sight. */
const files = async () => (await readdir(folder)).filter((name) => name !== ".everydaycad");
const onDisk = async (name = "a.ecad.json") =>
  width(JSON.parse(await readFile(path.join(folder, name), "utf8")));
const write = (file: object, name = "a.ecad.json") =>
  writeFile(path.join(folder, name), JSON.stringify(file));
/** Windows refuses while the server is looking at a file, so this tries again for a while. */
const remove = (name = "") =>
  rm(path.join(folder, name), { recursive: true, maxRetries: 10, retryDelay: 50 });
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000, interval: 10 });

/** Node's WebSocket doesn't say where it comes from by itself, as a browser does. */
class BrowserSocket extends WebSocket {
  constructor(url: string) {
    const options = { headers: { Origin: `http://${new URL(url).host}` } };
    // @ts-expect-error Node takes options here, but the browser's types don't know that.
    super(url, options);
  }
}

async function startServer(at = 0) {
  // The CAD libraries aren't needed here, and are slow to load.
  python = await startPython(["tests/server_without_cad.py", folder, "--port", `${at}`]);
  return Number(new URL(python.address).port);
}

beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "ecad-"));
  port = await startServer();
  vi.stubGlobal("WebSocket", BrowserSocket);
});

afterAll(async () => {
  await python.stop();
  await remove();
});

beforeEach(async () => {
  await write(wide(1));
  store = createServerStore(`ws://127.0.0.1:${port}/ws`);
  disconnect = state().connect();
  state().open("a.ecad.json");
  await vi.waitUntil(() => width(state().file) === 1, { timeout: 10_000 });
});

afterEach(async () => {
  disconnect();
  for (const name of await readdir(folder)) await remove(name);
});

test("connects, lists files and opens one", async () => {
  await until(() => expect(state().engine).toBe("ready"));
  await until(() => expect(state().files).toEqual(["a.ecad.json"]));

  expect(state()).toMatchObject({
    connection: "connected",
    name: "a.ecad.json",
    saved: true,
    notice: null,
  });
});

test("saves quick changes one after another, ending with the last", async () => {
  for (let i = 2; i <= 50; i++) state().change(wide(i));
  expect(state().saved).toBe(false);

  await until(() => expect(state().saved).toBe(true));

  expect(await onDisk()).toBe(50);
  expect(await files()).toEqual(["a.ecad.json"]);
});

test("shows what another program wrote", async () => {
  await write(wide(7));

  await until(() => expect(width(state().file)).toBe(7));
  state().change(wide(8));
  await until(() => expect(state().saved).toBe(true));

  expect(await onDisk()).toBe(8);
  expect(await files()).toEqual(["a.ecad.json"]);
});

test("says what is left out of an old file, and of an old version", async () => {
  const now: EcadFile = { ...wide(5), documents: [empty] };
  const ends = { joints: ["a", "b"], moves: ["turn", "turn"], ratio: 2 };
  const old = { ...now, documents: [{ ...empty, links: [{ id: "l", name: "Gears", ...ends }] }] };
  const warning: unknown = expect.stringContaining('"Gears" is left out');
  await write(old);
  // It was open already, so this is news.
  await until(() => expect(state().notice).toMatchObject({ kind: "news", warning }));
  expect(state().file).toEqual(now);

  const page = createServerStore(`ws://127.0.0.1:${port}/ws`);
  const stop = page.getState().connect();
  page.getState().open("a.ecad.json");
  await until(() => expect(page.getState().notice).toEqual({ kind: "warning", text: warning }));
  stop();

  state().change({ ...now, variables: [{ name: "width", value: 6 }] });
  await isSaved();
  expect(await readFile(path.join(folder, "a.ecad.json"), "utf8")).not.toContain("links");
  state().dismissNotice();
  const { versions = [] } = (await state().listVersions(9)) ?? {};
  expect(await state().readVersion(versions[1]!.id)).toEqual({ file: now, leftOut: warning });
  // Nothing has changed yet.
  expect(state().notice).toBeNull();
});

test("combines with what another program wrote, and says what that was", async () => {
  await write(both(1, 7));
  const mine = wide(2);
  state().change(mine);

  await isSaved();
  await until(() => expect(values(state().file)).toEqual([2, 7]));

  expect(state().notice).toMatchObject({
    kind: "news",
    by: [{ kind: "other" }],
    changes: ["Added variable height, 7."],
    before: mine,
    after: state().file,
  });
  expect(state().clashes).toEqual([]);
  expect(await files()).toEqual(["a.ecad.json"]);
});

test("a clash leaves the file alone, and can still be settled later", async () => {
  await write(both(7, 1));
  state().change(both(2, 5));
  await until(() => expect(state().clashes).toHaveLength(1));
  const [clash] = state().clashes;
  if (!clash) throw new Error("There is no clash.");
  expect(clash.mine).toContain("Variable width changed from 1 to 2.");
  expect(clash.theirs).toContain("Variable width changed from 1 to 7.");
  expect(width(state().file)).toBe(7);

  // More happens before the user decides.
  state().change({ ...(state().file ?? wide(0)), documents: [{ ...empty, name: "New" }] });
  state().apply({ before: clash.base, after: clash.file, note: "" });
  await until(() => expect(width(state().file)).toBe(2));
  await isSaved();

  expect(state().file?.documents[0]?.name).toBe("New");
  expect(await onDisk()).toBe(2);
  expect(await files()).toEqual(["a.ecad.json"]);
});

test("changes made while a save is under way are combined too", async () => {
  // The first save brings in the height, when the page has already gone on.
  await write(both(1, 7));
  state().change(wide(2));
  state().change(wide(3));

  await isSaved();

  expect(values(state().file)).toEqual([3, 7]);
  expect(state().notice).toMatchObject({ changes: ["Added variable height, 7."] });
  expect(state().clashes).toEqual([]);
});

test("takes back one change of another program, and keeps what came after it", async () => {
  await write(both(1, 7));
  await until(() => expect(values(state().file)).toEqual([1, 7]));
  const { notice } = state();
  if (notice?.kind !== "news") throw new Error("There is no news.");
  state().change(both(4, 7));
  state().apply({ before: notice.after, after: notice.before, note: "Undid it." });

  await until(() => expect(values(state().file)).toEqual([4]));
  await isSaved();
  expect(await onDisk()).toBe(4);
  const versions = (await state().listVersions(9))?.versions;
  expect(versions?.[0]).toMatchObject({ by: [{ kind: "you" }], note: "Undid it.", now: true });
});

test("lists the history, reads an old version and names it", async () => {
  state().change(wide(2));
  await isSaved();
  state().change(wide(3), "Because.");
  await isSaved();
  const versions = (await state().listVersions(2))?.versions ?? [];
  expect(versions).toMatchObject([
    { note: "Because.", now: true },
    { changes: ["Variable width changed from 1 to 2."] },
  ]);
  const old = versions[1]?.id ?? "";

  expect(await state().readVersion(old)).toEqual({ file: wide(2) });
  expect(await state().readVersion("none")).toBe("This version isn't in the history any more.");
  expect(await state().nameVersion(old, "Two")).toBe(true);
  expect((await state().listVersions(2))?.versions[1]?.called).toBe("Two");
});

test("follows the file when it gets another name", async () => {
  state().change(wide(2));
  await isSaved();
  await until(() => rename(path.join(folder, "a.ecad.json"), path.join(folder, "b.ecad.json")));

  await until(() => expect(state().name).toBe("b.ecad.json"));
  state().change(wide(3));
  await isSaved();

  expect(state().notice).toBeNull();
  expect(await onDisk("b.ecad.json")).toBe(3);
  expect(await files()).toEqual(["b.ecad.json"]);
});

test("renames the open file, in every window that has it open", async () => {
  const other = createServerStore(`ws://127.0.0.1:${port}/ws`);
  const hangUp = other.getState().connect();
  other.getState().open("a.ecad.json");
  await until(() => expect(other.getState().name).toBe("a.ecad.json"));

  // Also with changes that are still on their way.
  for (let i = 2; i <= 9; i++) state().change(wide(i));
  const renamed = state().rename("b.ecad.json");
  for (let i = 10; i <= 20; i++) state().change(wide(i));
  expect(await renamed).toBeUndefined();
  await isSaved();

  expect(state()).toMatchObject({ name: "b.ecad.json", notice: null });
  expect(await files()).toEqual(["b.ecad.json"]);
  expect(await onDisk("b.ecad.json")).toBe(20);
  await until(() => expect(width(other.getState().file)).toBe(20));
  expect(other.getState().name).toBe("b.ecad.json");
  expect((await state().listVersions(50))?.versions.at(-1)?.by).toEqual([]);
  hangUp();
});

test("of two windows that rename a file at once, the second hears why it can't", async () => {
  const other = createServerStore(`ws://127.0.0.1:${port}/ws`);
  const hangUp = other.getState().connect();
  other.getState().open("a.ecad.json");
  await until(() => expect(other.getState().name).toBe("a.ecad.json"));

  const answers = await Promise.all([
    state().rename("b.ecad.json"),
    other.getState().rename("c.ecad.json"),
  ]);

  expect(answers.filter(Boolean)).toEqual([
    "This file was just given another name in another window.",
  ]);
  expect(await files()).toEqual([state().name]);
  expect(other.getState().name).toBe(state().name);
  hangUp();
});

test("says why the open file can't have a name, and changes nothing", async () => {
  await write(wide(5), "b.ecad.json");

  expect(await state().rename("b.ecad.json")).toBe("There's already a file with this name.");
  expect(await state().rename("CON.ecad.json")).toMatch(/can't be used/);

  expect(state()).toMatchObject({ name: "a.ecad.json", notice: null, saved: true });
  expect(await onDisk("b.ecad.json")).toBe(5);
  expect(await onDisk()).toBe(1);
});

test("never saves into another folder that the server was started for", async () => {
  const other = await mkdtemp(path.join(tmpdir(), "ecad-other-"));
  const first = folder;
  await python.stop();
  await until(() => expect(state().connection).toBe("lost"));
  state().change(wide(2));
  try {
    folder = other;
    await write(wide(50));
    await startServer(port);
    await until(() => expect(state().notice?.kind).toBe("no-folder"));
    state().change(wide(3));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await onDisk()).toBe(50);
    expect(state()).toMatchObject({ saved: false, name: "a.ecad.json" });
    await python.stop();
  } finally {
    folder = first;
    await rm(other, { recursive: true, maxRetries: 10, retryDelay: 50 });
  }
  await startServer(port);

  await isSaved();
  expect(await onDisk()).toBe(3);
  expect(state().notice).toBeNull();
});

test("goes on in its own folder if the server that is started for another one knows it", async () => {
  const other = await mkdtemp(path.join(tmpdir(), "ecad-other-"));
  const known = await mkdtemp(path.join(tmpdir(), "ecad-known-"));
  const start = async (at: string) => {
    await python.stop();
    const args = [at, "--port", `${port}`, "--keep-in", known];
    python = await startPython(["tests/server_without_cad.py", ...args]);
  };
  try {
    await writeFile(path.join(other, "a.ecad.json"), JSON.stringify(wide(50)));
    await start(folder);
    await until(() => expect(state().connection).toBe("connected"));
    await start(other);
    state().change(wide(2));
    await isSaved();
    expect(await onDisk()).toBe(2);
    expect(width(JSON.parse(await readFile(path.join(other, "a.ecad.json"), "utf8")))).toBe(50);

    // A page that asks for a folder that isn't known gets the server's own, with a draft.
    const page = createServerStore(`ws://127.0.0.1:${port}/ws`, "0123456789abcdef");
    const stop = page.getState().connect();
    page.getState().open("a.ecad.json");
    await until(() => expect(page.getState().files).toEqual(["a.ecad.json"]));
    await until(() => expect(isDraft(page.getState().name)).toBe(true));
    expect(page.getState().folder).not.toBe(state().folder);
    expect(page.getState().notice).toMatchObject({ kind: "warning" });
    stop();
  } finally {
    await python.stop();
    await startServer(port);
    for (const each of [other, known])
      await rm(each, { recursive: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("saves everything before leaving for another folder", async () => {
  const left = vi.fn<() => void>();
  state().change(wide(2));
  state().change(wide(3));
  state().leave("b.ecad.json", left);
  expect(left).not.toHaveBeenCalled();
  expect(state().opening).toBe("b.ecad.json");
  await until(() => expect(left).toHaveBeenCalledOnce());
  expect(state()).toMatchObject({ saved: true, opening: null, name: "a.ecad.json" });
  expect(await onDisk()).toBe(3);
});

test("leaves for a file with the same name in another folder", async () => {
  const left = vi.fn<() => void>();
  state().open("a.ecad.json"); // The answer is about this folder's file.
  state().leave("a.ecad.json", left);
  expect(left).not.toHaveBeenCalled();
  await until(() => expect(left).toHaveBeenCalledOnce());
});

test("saves the current file before opening another", async () => {
  await write(wide(100), "b.ecad.json");
  state().change(wide(2));
  state().open("b.ecad.json");
  state().change(wide(3)); // Still a.ecad.json.

  await until(() => expect(state().name).toBe("b.ecad.json"));

  expect(width(state().file)).toBe(100);
  expect(await onDisk()).toBe(3);
});

// The next one saves such a change too, beside one from outside.
test(
  "reconnects, and saves what was changed while the server was gone",
  { tags: "dormant" },
  async () => {
    await python.stop();
    await until(() => expect(state().connection).toBe("lost"));
    state().change(wide(2));
    await startServer(port);

    await until(() => expect(state().saved).toBe(true));

    expect(state().name).toBe("a.ecad.json");
    expect(await onDisk()).toBe(2);
  },
);

test("reconnects, and combines if the file had changed as well", async () => {
  await python.stop();
  state().change(wide(2));
  await write(both(1, 7));
  await startServer(port);

  await isSaved();

  expect(values(state().file)).toEqual([2, 7]);
  expect(await files()).toEqual(["a.ecad.json"]);
});

test("doesn't call a file saved while an older save is under way", async () => {
  const first = state().file;
  if (!first) throw new Error("No file is open.");
  state().change(wide(2));
  state().change(first);
  expect(state().saved).toBe(false);

  await until(() => expect(state().saved).toBe(true));

  expect(await onDisk()).toBe(1);
});

test("keeps the last good version when the file breaks or goes away", async () => {
  await writeFile(path.join(folder, "a.ecad.json"), "{");
  await until(() => expect(state().notice?.kind).toBe("broken"));
  expect(width(state().file)).toBe(1);

  await remove("a.ecad.json");
  await until(() => expect(state().notice?.kind).toBe("removed"));
  expect(width(state().file)).toBe(1);

  await write(wide(9));
  await until(() => expect(width(state().file)).toBe(9));
  expect(state().notice?.kind).toBe("news");
});

test("goes on saving after something the server couldn't read", async () => {
  const half = "\ud83d";
  state().change({ ...wide(2), documents: [{ ...empty, name: half }] });
  await until(() => expect(state().notice?.kind).toBe("failed"));
  expect(state().notice).not.toHaveProperty("isRetried");
  expect(state().saved).toBe(false);

  state().change(wide(3));
  await until(() => expect(state().saved).toBe(true));

  expect(state().notice).toBeNull();
  expect(await onDisk()).toBe(3);
});

/** A folder in place of the lock makes every save fail, on Windows and Linux alike. */
const lock = () => path.join(folder, ".everydaycad", "lock");
async function blockSaving() {
  await rm(lock(), { force: true, maxRetries: 10, retryDelay: 50 });
  await mkdir(lock(), { recursive: true });
}
const allowSaving = () => rmdir(lock());

test("tries again by itself when the disk refuses", async () => {
  await blockSaving();
  state().change(wide(2));
  await until(() => expect(state().notice?.kind).toBe("failed"));
  expect(state().notice).toHaveProperty("isRetried", true);
  state().dismissNotice();
  state().open("b.ecad.json");
  expect(state()).toMatchObject({ saved: false, stuck: true, opening: "b.ecad.json" });
  await write(wide(100), "b.ecad.json");
  await allowSaving();

  await until(() => expect(state().name).toBe("b.ecad.json"));

  expect(state()).toMatchObject({ stuck: false, opening: null });
  expect(await onDisk()).toBe(2);
});

test("doesn't call something saved after undoing a failed save", async () => {
  const first = state().file;
  if (!first) throw new Error("No file is open.");
  await blockSaving();
  state().change(wide(2));
  await until(() => expect(state().notice?.kind).toBe("failed"));
  await allowSaving();
  await write(wide(77));
  state().change(first);

  await until(() => expect(state().saved).toBe(true));

  expect(await onDisk()).toBe(width(state().file));
});

test("can leave a file that can't be saved", async () => {
  await write(wide(100), "b.ecad.json");
  const wrong = { ...wide(2), nonsense: 1 };
  state().change(wrong);
  state().open("b.ecad.json");
  await until(() => expect(state().notice?.kind).toBe("failed"));
  expect(state().name).toBe("a.ecad.json");

  state().open("b.ecad.json", { discard: true });
  await until(() => expect(state().name).toBe("b.ecad.json"));

  expect(state()).toMatchObject({ saved: true, notice: null });
  expect(await onDisk()).toBe(1);
});

test("says so when another program replaces the file", async () => {
  state().change(wide(2));
  await until(() => expect(state().saved).toBe(true));
  await write(wide(50)); // From a program that read the file before that.

  await until(() => expect(width(state().file)).toBe(50));

  expect(state().notice).toMatchObject({
    kind: "news",
    changes: ["Variable width changed from 2 to 50."],
    earlier: 0,
  });

  await write(wide(51));
  await until(() => expect(state().notice).toMatchObject({ earlier: 1 }));
});

test("notices a file that was repaired while disconnected", async () => {
  const good = await readFile(path.join(folder, "a.ecad.json"));
  await writeFile(path.join(folder, "a.ecad.json"), "{");
  await until(() => expect(state().notice?.kind).toBe("broken"));
  expect(state().saved).toBe(false);
  await python.stop();
  await writeFile(path.join(folder, "a.ecad.json"), good);
  await startServer(port);

  await until(() => expect(state().saved).toBe(true));

  expect(state().notice).toBeNull();
});

test("notices a file that was deleted while disconnected", async () => {
  await python.stop();
  await remove("a.ecad.json");
  await startServer(port);

  await until(() => expect(state().notice).toEqual({ kind: "removed" }));
  expect(state().saved).toBe(false);
  expect(await files()).toEqual([]);

  state().change(wide(2));
  await until(() => expect(state().saved).toBe(true));
  expect(await onDisk()).toBe(2);
});

test("refuses a file that is too big to send, and stays connected", async () => {
  state().change({ ...wide(2), documents: [{ ...empty, name: "x".repeat(65 * 1024 * 1024) }] });

  expect(state()).toMatchObject({ connection: "connected", saved: false });
  expect(state().notice?.kind).toBe("failed");
});

test("a file that needs a newer release says so, and is left alone", async () => {
  const needs = "This file needs EverydayCAD 99.1 or newer. Update EverydayCAD to open it.";
  const text = JSON.stringify({ ...wide(7), needs: "99.1", waves: [] });
  await writeFile(path.join(folder, "b.ecad.json"), text);
  state().open("b.ecad.json");
  await until(() => expect(state().notice).toMatchObject({ kind: "failed", doing: "open" }));
  expect(state().notice).toMatchObject({ problems: [{ message: needs }] });
  expect(state().name).toBe("a.ecad.json");

  await writeFile(path.join(folder, "a.ecad.json"), text);
  // The server can look while the file is being written, and then it is still empty.
  const broken = { kind: "broken", problems: [{ message: needs }] };
  await until(() => expect(state().notice).toMatchObject(broken));
  state().change(wide(2));
  await until(() => expect(state().notice?.kind).toBe("kept-copy"));
  expect(await readFile(path.join(folder, "a.ecad.json"), "utf8")).toBe(text);
});

test("a page from another release saves what it has, and takes nothing in", async () => {
  // As if the server was updated while this page had the file open. It says its release each time
  // that the list of files changes, which is the same one here.
  const stayOutdated = () => state().isOutdated || store.setState({ isOutdated: true });
  store.subscribe(stayOutdated);
  stayOutdated();
  await write(both(3, 1));
  state().change({ ...wide(1), variables: [...wide(1).variables, { name: "mine", value: 5 }] });
  await isSaved();
  expect(values(state().file)).toEqual([1, 5]);
  const saved = JSON.parse(await readFile(path.join(folder, "a.ecad.json"), "utf8"));
  expect(values(saved)?.toSorted()).toEqual([1, 3, 5]);
  expect(state()).toMatchObject({ name: "a.ecad.json", notice: null, clashes: [] });

  // What changes after that is still saved, and a clash is told.
  state().change({ ...wide(2), variables: [...wide(2).variables, { name: "mine", value: 6 }] });
  await until(() => expect(state().clashes).toHaveLength(1));
  await isSaved();
  expect(values(state().file)).toEqual([2, 6]);
  expect(await onDisk()).toBe(3);

  // With nothing to save, it opens nothing.
  const idle = createServerStore(`ws://127.0.0.1:${port}/ws`, undefined, "0.0.1");
  idle.getState().open("a.ecad.json");
  const leave = idle.getState().connect();
  await until(() => expect(idle.getState().isOutdated).toBe(true));
  expect(idle.getState()).toMatchObject({ connection: "connected", saved: true, file: null });
  leave();
});

test("starts the server again when it dies", async () => {
  const args = ["tests/server_without_cad.py", folder, "--crash-after", "1"];
  const kept = await keepPythonRunning(args, 0);
  const other = createServerStore(`${kept.address.replace("http", "ws")}/ws`);
  const seen: string[] = [];
  other.subscribe(({ connection }) => {
    if (connection !== seen.at(-1)) seen.push(connection);
  });
  const leave = other.getState().connect();

  await until(() =>
    expect(seen.slice(0, 4)).toEqual(["connecting", "connected", "lost", "connected"]),
  );

  leave();
  await kept.stop();
  await kept.gaveUp;
});

test("gives up on a server that dies right away", async () => {
  const args = ["tests/server_without_cad.py", folder, "--crash-after", "0.5"];
  const { gaveUp } = await keepPythonRunning(args);

  await expect(gaveUp).rejects.toThrow("keeps stopping");
});

test("another file waits while it is held, and opens when asked again", async () => {
  await write(wide(100), "b.ecad.json");
  const isHeld = vi.fn<(name: string) => boolean>(() => true);
  store.setState({ isHeld });
  state().open("b.ecad.json");
  await until(() => expect(isHeld).toHaveBeenCalledWith("b.ecad.json"));
  expect(state()).toMatchObject({ name: "a.ecad.json", opening: null });
  state().change(wide(2));
  await isSaved();
  expect(await onDisk()).toBe(2);

  isHeld.mockReturnValue(false);
  state().open("b.ecad.json");
  await until(() => expect(state()).toMatchObject({ name: "b.ecad.json", opening: null }));
});

test("a new layout alone isn't news, and doesn't get in the way of saving", async () => {
  const before = state().file;
  await writeFile(path.join(folder, "a.ecad.json"), JSON.stringify(wide(1), null, 7));
  // The server looks four times a second, and waits until a file has settled.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(state().file).toBe(before);
  expect(state().notice).toBeNull();

  state().change(wide(2));
  await until(() => expect(state().saved).toBe(true));
  expect(await files()).toEqual(["a.ecad.json"]);
});

test("says why a file can't be opened", async () => {
  state().open("missing.ecad.json");

  await until(() => expect(state().notice?.kind).toBe("failed"));
  expect(state().name).toBe("a.ecad.json");
});

test("hears of a script that works on the file, also under a new name", async () => {
  const markers = path.join(folder, ".everydaycad", "open");
  await mkdir(markers, { recursive: true });
  // What a script leaves that has just ended.
  const marker = JSON.stringify({ file: "a.ecad.json", by: "Claude" });
  await writeFile(path.join(markers, "a.json"), marker);

  const message = { by: [{ kind: "script", name: "Claude" }], is_over: true };
  await until(() => expect(state().working).toMatchObject({ "a.ecad.json": message }));
  await state().rename("b.ecad.json");
  expect(state().working).toMatchObject({ "b.ecad.json": message });
  expect(state().working).not.toHaveProperty(["a.ecad.json"]);

  disconnect();
  expect(state().working).toEqual({});
});
