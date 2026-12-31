// @vitest-environment node
// Drafts and Save as, with the real Python server and a real folder.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, expect, test, vi } from "vite-plus/test";

import { type Python, startPython } from "../../dev-server.ts";
import type { EcadFile } from "../format";
import { DRAFT, isDraft } from "./drafts";
import { createServerStore } from "./store";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let home: string;
let first: string;
let other: string;
let python: Python;
let port = 0;
const stops: (() => void)[] = [];

const until = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000, interval: 10 });

/** Node's WebSocket doesn't say where it comes from by itself, as a browser does. */
class BrowserSocket extends WebSocket {
  constructor(url: string) {
    const options = { headers: { Origin: `http://${new URL(url).host}` } };
    // @ts-expect-error Node takes options here, but the browser's types don't know that.
    super(url, options);
  }
}

async function startServer() {
  python = await startPython(["tests/server_without_cad.py", first, "--port", `${port}`]);
  port = Number(new URL(python.address).port);
}

beforeAll(async () => {
  vi.stubGlobal("WebSocket", BrowserSocket);
  home = await mkdtemp(path.join(tmpdir(), "ecad-draft-"));
  first = await mkdtemp(path.join(home, "first-"));
  other = await mkdtemp(path.join(home, "other-"));
  await startServer();
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});
afterAll(async () => {
  await python.stop();
  await rm(home, { recursive: true, maxRetries: 10, retryDelay: 50 });
});

/** A browser tab. Without a name, it is as if someone opened the app anew. */
async function openTab(name?: string) {
  const store = createServerStore(`ws://127.0.0.1:${port}/ws`);
  const stop = store.getState().connect();
  stops.push(stop);
  if (name) store.getState().open(name);
  await until(() => expect(store.getState().file).not.toBeNull());
  /** As if the server is from another release than this page, from the next time it connects. */
  const outdate = () =>
    store.subscribe(({ isOutdated }) => isOutdated || store.setState({ isOutdated: true }));
  return { state: store.getState, stop, outdate };
}
type Tab = Awaited<ReturnType<typeof openTab>>;

const nameOf = (tab: Tab) => tab.state().name ?? "";
const sizes = (tab: Tab) =>
  tab.state().file?.variables.map(({ name, value }) => `${name} ${value}`);
const isSaved = (tab: Tab) => until(() => expect(tab.state().saved).toBe(true));
function put(tab: Tab, name: string, value: number) {
  const { file, change } = tab.state();
  if (!file) throw new Error("Nothing is open.");
  const others = file.variables.filter((each) => each.name !== name);
  change({ ...file, variables: [...others, { name, value }] });
}
const onDisk = async (folder: string, name: string) => {
  const file: EcadFile = JSON.parse(await readFile(path.join(folder, name), "utf8"));
  return file.variables.map((each) => `${each.name} ${each.value}`);
};
/** Saves it, so that the next test starts with an empty one. */
async function finish(tab: Tab) {
  expect(await tab.state().saveDraft(first, `${crypto.randomUUID()}.ecad.json`)).toBeUndefined();
}

test("the app opens in a draft, and reloading the page keeps what is in it", async () => {
  const tab = await openTab();
  expect(isDraft(nameOf(tab))).toBe(true);
  expect(nameOf(tab)).not.toBe(DRAFT);
  put(tab, "wall", 3);
  await isSaved(tab);
  tab.stop();
  expect(await readdir(first)).toEqual([]);

  const [again, byName] = [await openTab(), await openTab(nameOf(tab))];
  expect(sizes(again)).toEqual(["wall 3"]);
  expect(nameOf(byName)).toBe(nameOf(tab));
  expect(again.state()).toMatchObject({ saved: true, notice: null });
  await finish(again);
});

test("two tabs show the same draft, and neither loses what it did", async () => {
  const [one, two] = [await openTab(), await openTab()];
  put(one, "wall", 3);
  put(two, "gap", 1); // At the same moment.
  for (const tab of [one, two])
    await until(() => expect(sizes(tab)?.toSorted()).toEqual(["gap 1", "wall 3"]));

  // One saves it while the other goes on.
  const saving = one.state().saveDraft(other, "both.ecad.json");
  put(two, "gap", 2);
  put(one, "wall", 4);
  expect(await saving).toBeUndefined();
  for (const tab of [one, two]) {
    await until(() => expect(sizes(tab)?.toSorted()).toEqual(["gap 2", "wall 4"]));
    expect(tab.state()).toMatchObject({ name: "both.ecad.json", folderPath: other });
    await isSaved(tab);
  }
  expect((await onDisk(other, "both.ecad.json")).toSorted()).toEqual(["gap 2", "wall 4"]);
  expect((await openTab()).state().file?.variables).toEqual([]);
});

test("a saved draft goes on as an ordinary file, with the same contents on the page", async () => {
  const tab = await openTab();
  put(tab, "wall", 3);
  const drawn = tab.state().file;
  expect(await tab.state().saveDraft(other, "lid.ecad.json")).toBeUndefined();
  expect(tab.state().name).toBe("lid.ecad.json");
  await until(() => expect(tab.state().files).toContain("lid.ecad.json"));
  await isSaved(tab);
  // The very same object, as what can be undone goes by that.
  expect(tab.state().file).toBe(drawn);
  expect(tab.state().notice).toBeNull();

  put(tab, "wall", 5);
  await isSaved(tab);
  expect(await onDisk(other, "lid.ecad.json")).toEqual(["wall 5"]);
  const versions = await tab.state().listVersions(9);
  expect(versions?.versions).toHaveLength(2);
});

test("when two tabs save it at once, the later one hears what it is called", async () => {
  const [one, two] = [await openTab(), await openTab()];
  put(one, "wall", 3);
  await until(() => expect(sizes(two)).toEqual(["wall 3"]));
  const answers = await Promise.all([
    one.state().saveDraft(other, "first.ecad.json"),
    two.state().saveDraft(other, "second.ecad.json"),
  ]);
  const saved = answers[0] === undefined ? "first" : "second";
  expect(answers.filter(Boolean)).toEqual([expect.stringContaining(`as ${saved}.ecad.json in `)]);
  for (const tab of [one, two]) expect(tab.state().name).toBe(`${saved}.ecad.json`);
});

test("a name that is taken, or a folder that is gone, leaves everything as it was", async () => {
  const taken = path.join(other, "taken.ecad.json");
  await writeFile(taken, "not even a file of ours");
  const tab = await openTab();
  put(tab, "wall", 3);
  const { saveDraft } = tab.state();
  expect(await saveDraft(other, "taken.ecad.json")).toContain("already a file");
  expect(await saveDraft(path.join(home, "gone"), "a.ecad.json")).toContain("can't be found");
  expect(await readFile(taken, "utf8")).toBe("not even a file of ours");
  expect(isDraft(nameOf(tab))).toBe(true);
  expect(sizes(tab)).toEqual(["wall 3"]);
  expect(sizes(await openTab())).toEqual(["wall 3"]);
  await finish(tab);
});

test("when the server stops, the open pages bring the draft back", async () => {
  const [one, two] = [await openTab(), await openTab()];
  put(one, "wall", 3);
  await until(() => expect(sizes(two)).toEqual(["wall 3"]));
  await python.stop();
  await until(() =>
    expect([one, two].map((tab) => tab.state().connection)).not.toContain("connected"),
  );
  put(one, "wall", 4);
  put(two, "gap", 1);
  await expect(one.state().saveDraft(other, "a.ecad.json")).resolves.toContain("no connection");

  await startServer();
  for (const tab of [one, two]) {
    await until(() => expect(sizes(tab)?.toSorted()).toEqual(["gap 1", "wall 4"]));
    await isSaved(tab);
  }
  expect(sizes(await openTab())?.toSorted()).toEqual(["gap 1", "wall 4"]);
  await finish(one);
});

test("after an update, open pages give the draft back before they are loaded again", async () => {
  const [one, two] = [await openTab(), await openTab()];
  const draft = nameOf(one);
  put(one, "wall", 3);
  await until(() => expect(sizes(two)).toEqual(["wall 3"]));
  await python.stop();
  for (const tab of [one, two]) {
    await until(() => expect(tab.state().connection).not.toBe("connected"));
    tab.outdate();
  }
  // Nothing was changed in the first one, so it doesn't know yet that its draft is gone.
  expect(one.state().saved).toBe(true);
  await startServer();
  for (const tab of [one, two]) {
    await until(() => expect(tab.state()).toMatchObject({ connection: "connected", saved: true }));
  }
  expect(sizes(await openTab(draft))).toEqual(["wall 3"]);

  // Both change the same thing, and there is no history to keep one of them in.
  put(one, "wall", 4);
  await isSaved(one);
  put(two, "wall", 5);
  await until(() => expect(nameOf(two)).not.toBe(draft));
  await isSaved(two);
  const [ones, twos] = [await openTab(nameOf(one)), await openTab(nameOf(two))];
  expect([sizes(ones), sizes(twos)]).toEqual([["wall 4"], ["wall 5"]]);

  // An outdated page follows a draft that is saved, and what it does after that is saved there.
  expect(await ones.state().saveDraft(other, "updated.ecad.json")).toBeUndefined();
  await until(() => expect(one.state()).toMatchObject({ name: "updated.ecad.json" }));
  put(one, "gap", 1);
  await until(() => expect(one.state()).toMatchObject({ connection: "connected", saved: true }));
  expect((await onDisk(other, "updated.ecad.json")).toSorted()).toEqual(["gap 1", "wall 4"]);
  await finish(twos);
});

test("a file that isn't there, and a draft from before, lead to the draft there is", async () => {
  const lost = await openTab("missing.ecad.json");
  expect(isDraft(nameOf(lost))).toBe(true);
  expect(lost.state().notice).toMatchObject({ kind: "failed", name: "missing.ecad.json" });
  const old = await openTab(`${DRAFT}0123`);
  expect(nameOf(old)).toBe(nameOf(lost));
  expect(old.state().notice).toBeNull();
});

/** Makes a file with one size in it, and opens it. */
async function openFile(name: string) {
  const tab = await openTab();
  put(tab, "wall", 3);
  await isSaved(tab);
  expect(await tab.state().saveDraft(first, name)).toBeUndefined();
  await until(() => expect(tab.state().files).toContain(name));
  await isSaved(tab);
  return tab;
}

test("Save as goes on in the copy, and the file and other tabs stay as they were", async () => {
  const tab = await openFile("arm.ecad.json");
  const old = await openTab("arm.ecad.json");
  await until(() => expect(nameOf(old)).toBe("arm.ecad.json"));
  // Right before it, while saving is on its way, and right after.
  put(tab, "gap", 1);
  const shown = tab.state().file;
  const copying = tab.state().saveCopy(other, "arm.ecad.json");
  expect(tab.state().file).toBe(shown);
  put(tab, "late", 2);
  const drawn = tab.state().file;
  expect(await copying).toBeUndefined();
  put(tab, "later", 4);
  await until(() => expect(tab.state().files).toContain("arm.ecad.json"));
  await isSaved(tab);
  expect(tab.state()).toMatchObject({ name: "arm.ecad.json", folderPath: other, notice: null });
  expect(drawn).not.toBe(shown);
  expect(await onDisk(other, "arm.ecad.json")).toEqual(["wall 3", "gap 1", "late 2", "later 4"]);
  const before = await onDisk(first, "arm.ecad.json");
  expect(before.slice(0, 2)).toEqual(["wall 3", "gap 1"]);
  expect(before).not.toContain("later 4");

  // Each goes on in its own.
  await until(() => expect(sizes(old)).toEqual(before));
  expect(old.state().folderPath).toBe(first);
  put(old, "old", 9);
  await isSaved(old);
  expect(await onDisk(first, "arm.ecad.json")).toEqual([...before, "old 9"]);
  expect(sizes(tab)).not.toContain("old 9");
  const versions = await tab.state().listVersions(9);
  expect(versions?.versions.at(-1)?.changes).toEqual([]);
  expect(versions?.versions.length).toBeLessThan(4);
});

test("a copy never takes the place of a file, and the page then stays where it was", async () => {
  const tab = await openFile("leg.ecad.json");
  const { saveCopy } = tab.state();
  expect(await saveCopy(first, "leg.ecad.json")).toContain("already a file");
  expect(await saveCopy(path.join(home, "gone"), "a.ecad.json")).toContain("can't be found");
  put(tab, "wall", 5);
  await isSaved(tab);
  expect(tab.state().name).toBe("leg.ecad.json");
  expect(await onDisk(first, "leg.ecad.json")).toEqual(["wall 5"]);
});

test("a file that is gone can still be saved as another one", async () => {
  const tab = await openFile("foot.ecad.json");
  await rm(path.join(first, "foot.ecad.json"), {
    recursive: true,
    maxRetries: 10,
    retryDelay: 50,
  });
  await until(() => expect(tab.state().stuck).toBe(true));
  expect(await tab.state().saveCopy(other, "foot.ecad.json")).toBeUndefined();
  await until(() => expect(tab.state().connection).toBe("connected"));
  await isSaved(tab);
  expect(tab.state()).toMatchObject({ stuck: false, notice: null });
  expect(await onDisk(other, "foot.ecad.json")).toEqual(["wall 3"]);
  expect(await readdir(first)).not.toContain("foot.ecad.json");
});

test("while another file opens, no copy is made, as it would be of that one", async () => {
  const tab = await openFile("toe.ecad.json");
  await writeFile(
    path.join(first, "heel.ecad.json"),
    await readFile(path.join(first, "toe.ecad.json")),
  );
  // Asking for the old one again would go first, and then the copy may still be made.
  await until(() => expect(tab.state().opening).toBeNull());
  tab.state().open("heel.ecad.json");
  expect(await tab.state().saveCopy(other, "toe 2.ecad.json")).toContain("being opened");
  await until(() => expect(nameOf(tab)).toBe("heel.ecad.json"));
  expect(await readdir(other)).not.toContain("toe 2.ecad.json");
});

test("what is told about two files of the old folder doesn't go along with a copy", async () => {
  const tab = await openFile("knee.ecad.json");
  await writeFile(
    path.join(first, "knee.ecad.json"),
    '{"version": 2, "needs": "99.1", "waves": []}',
  );
  await until(() => expect(tab.state().notice?.kind).toBe("broken"));
  put(tab, "gap", 1);
  await until(() => expect(tab.state().notice?.kind).toBe("kept-copy"));
  expect(await tab.state().saveCopy(other, "knee.ecad.json")).toBeUndefined();
  expect(tab.state().notice).toBeNull();
  expect(await onDisk(other, "knee.ecad.json")).toEqual(["wall 3", "gap 1"]);
});

test("a clash goes along with a copy as it is, as undo looks for that very one", async () => {
  const [tab, old] = [await openFile("hip.ecad.json"), await openTab("hip.ecad.json")];
  await until(() => expect(nameOf(old)).toBe("hip.ecad.json"));
  put(tab, "wall", 90);
  put(old, "wall", 91); // At the same moment.
  const clashed = () => [tab, old].find((each) => each.state().clashes.length);
  await until(() => expect(clashed()).toBeDefined());
  const one = clashed()!;
  await isSaved(one);
  const [clash] = one.state().clashes;
  expect(await one.state().saveCopy(other, "hip.ecad.json")).toBeUndefined();
  expect(one.state().clashes[0]).toBe(clash);
});
