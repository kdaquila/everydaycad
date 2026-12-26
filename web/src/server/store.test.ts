// @vitest-environment node
// These use the real Python server and real files.
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { type Python, startPython } from "../../dev-server.ts";
import type { EcadFile } from "../format";
import { createServerStore } from "./store";

let folder: string;
let python: Python;
let port: number;
let store: ReturnType<typeof createServerStore>;
let disconnect: () => void;

const state = () => store.getState();
const wide = (width: number): EcadFile => ({
  version: 1,
  variables: [{ name: "width", value: width }],
  documents: [],
});
const width = (file: EcadFile | null) => file?.variables[0]?.value;
const onDisk = async (name = "a.ecad.json") =>
  width(JSON.parse(await readFile(path.join(folder, name), "utf8")));
const write = (file: EcadFile, name = "a.ecad.json") =>
  writeFile(path.join(folder, name), JSON.stringify(file));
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
  await rm(folder, { recursive: true });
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
  for (const name of await readdir(folder)) await rm(path.join(folder, name));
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
  expect(await readdir(folder)).toEqual(["a.ecad.json"]);
});

test("shows what another program wrote", async () => {
  await write(wide(7));

  await until(() => expect(width(state().file)).toBe(7));
  state().change(wide(8));
  await until(() => expect(state().saved).toBe(true));

  expect(await onDisk()).toBe(8);
  expect(await readdir(folder)).toEqual(["a.ecad.json"]);
});

test("keeps both when another program got there first, and goes on in the copy", async () => {
  const copy = "a (kept copy).ecad.json";
  await write(wide(7));
  state().change(wide(2));

  await until(() => expect(state().name).toBe(copy));
  state().change(wide(3));
  await until(() => expect(state().saved).toBe(true));

  expect(state().notice).toEqual({ kind: "kept-copy", original: "a.ecad.json", copy });
  expect(await onDisk()).toBe(7);
  expect(await onDisk(copy)).toBe(3);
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

test("reconnects, and saves what was changed while the server was gone", async () => {
  await python.stop();
  await until(() => expect(state().connection).toBe("lost"));
  state().change(wide(2));
  await startServer(port);

  await until(() => expect(state().saved).toBe(true));

  expect(state().name).toBe("a.ecad.json");
  expect(await onDisk()).toBe(2);
});

test("reconnects, and stays in the copy if the file had changed as well", async () => {
  await python.stop();
  state().change(wide(2));
  await write(wide(7));
  await startServer(port);

  await until(() => expect(state().saved).toBe(true));
  await until(() => expect(state().files).toHaveLength(2));

  expect(state().name).toBe("a (kept copy).ecad.json");
  expect(await onDisk()).toBe(7);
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

  await rename(path.join(folder, "a.ecad.json"), path.join(folder, "b.ecad.json"));
  await until(() => expect(state().notice?.kind).toBe("removed"));
  expect(width(state().file)).toBe(1);

  await write(wide(9));
  await until(() => expect(width(state().file)).toBe(9));
  expect(state().notice).toBeNull();
});

test("says why a file can't be opened", async () => {
  state().open("missing.ecad.json");

  await until(() => expect(state().notice?.kind).toBe("failed"));
  expect(state().name).toBe("a.ecad.json");
});
