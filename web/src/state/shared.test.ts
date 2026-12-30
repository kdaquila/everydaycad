// @vitest-environment node
// The page's own state with the real Python server, while something else changes the file.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { type Python, startPython } from "../../dev-server.ts";
import { Draft } from "../sketch/tools/shapes/draft";
import { addPolygon } from "../sketch/tools/shapes/shapes";
import * as edits from "./edits";
import type { EcadDocument, EcadFile, Extrude, Sketch } from "../format";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let folder: string;
let python: Python;
let stop: () => void;
/** What the page has sent, while it is held up on its way. */
let held: (() => void)[] | null = null;

class SlowSocket extends WebSocket {
  constructor(url: string) {
    // @ts-expect-error Node takes options here, but the browser's types don't know that.
    super(url, { headers: { Origin: `http://${new URL(url).host}` } });
  }
  override send(data: string) {
    if (held) held.push(() => super.send(data));
    else super.send(data);
  }
}

/** Something else writes the file, right before what the page does next gets to the server. */
async function meanwhile(act: () => void, theirs: EcadFile) {
  held = [];
  act();
  await write(theirs);
  const waiting = held;
  held = null;
  for (const send of waiting) send();
  await settled();
}

let page: typeof import("./file");
let server: (typeof import("../server/store"))["useServer"];

const state = () => server.getState();
const file = () => state().file!;
const at = () => path.join(folder, state().name ?? "");
const write = (contents: EcadFile) => writeFile(at(), JSON.stringify(contents));
const disk = async (): Promise<EcadFile> => JSON.parse(await readFile(at(), "utf8"));
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000, interval: 10 });
const settled = async () => {
  await until(() => expect(state().saved).toBe(true));
  // The solids aren't built here, but news about the file can still be on its way.
  await new Promise((done) => setTimeout(done, 150));
  await until(() => expect(state().saved).toBe(true));
};

const doc = (id: string, name: string, steps: EcadDocument["steps"] = []): EcadDocument => ({
  id,
  name,
  parts: [
    { id: "plate", name: "Plate" },
    { id: "pin", name: "Pin" },
  ],
  steps,
  joints: [],
});
const make = (sizes: Record<string, number>, documents = [doc("d", "D")]): EcadFile => ({
  version: 2,
  variables: Object.entries(sizes).map(([name, value]) => ({ name, value })),
  documents,
});
const sizes = (from: EcadFile) =>
  Object.fromEntries(from.variables.map(({ name, value }) => [name, value]));
const set = (name: string, value: number) =>
  page.changeVariable(
    file().variables.find((each) => each.name === name)!,
    { value },
  );
const sketch = (id: string, name = id): Sketch => ({
  id,
  name,
  kind: "sketch",
  on: "XY",
  points: [],
  shapes: [],
  constraints: [],
  dimensions: [],
});
const point = (id: string, x: number) => ({ id, at: [x, 0] as [number, number] });
const extrude = (id: string, from: string, part = "plate"): Extrude => ({
  id,
  name: id,
  kind: "extrude",
  part,
  sketch: from,
  operation: "new",
  extent: { kind: "distance", distance: 5 },
});

beforeAll(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "ecad-"));
  python = await startPython(["tests/server_without_cad.py", folder, "--port", "0"]);
  vi.stubGlobal("WebSocket", SlowSocket);
  vi.stubGlobal("window", { location: { host: new URL(python.address).host } });
  ({ useServer: server } = await import("../server/store"));
  page = await import("./file");
  stop = state().connect();
});

afterAll(async () => {
  stop();
  await python.stop();
  await rm(folder, { recursive: true, maxRetries: 10, retryDelay: 50 });
});

let number = 0;
async function open(contents: EcadFile) {
  const name = `file${++number}.ecad.json`;
  await writeFile(path.join(folder, name), JSON.stringify(contents));
  state().open(name);
  await until(() => expect(state().name).toBe(name));
  await settled();
}
beforeEach(() => open(make({ x: 1, y: 1, z: 1 })));

/** Both set x: the page to 30 and the other to 50. */
async function clash() {
  await meanwhile(() => set("x", 30), make({ x: 50, y: 1, z: 1 }));
  expect(state().clashes).toHaveLength(1);
  expect(sizes(await disk())["x"]).toBe(50);
  return state().clashes[0]!;
}

test("undoing what clashed settles it, and redoing asks again", async () => {
  await clash();
  expect(page.undo()).toMatch(/^Undid what another program changed/);
  await settled();
  expect(sizes(await disk())["x"]).toBe(30);
  expect(state().clashes).toEqual([]);

  page.redo();
  await settled();
  expect(sizes(await disk())["x"]).toBe(50);
  expect(state().clashes).toHaveLength(1);
});

test("undoing something else leaves the clash", async () => {
  await clash();
  set("y", 5);
  page.undo();
  await settled();
  expect(state().clashes).toHaveLength(1);
  expect(sizes(await disk())).toEqual({ x: 50, y: 1, z: 1 });
});

test("settling a clash after the file was deleted makes it again with everything", async () => {
  const found = await clash();
  set("y", 77);
  await settled();
  // Windows refuses while the server reads it. Only a recursive rm tries again.
  await rm(at(), { recursive: true, maxRetries: 10, retryDelay: 50 });
  await until(() => expect(state().notice?.kind).toBe("removed"));
  page.takeMine(found);
  await settled();
  expect(sizes(await disk())).toEqual({ x: 30, y: 77, z: 1 });
  expect(sizes(file())).toEqual({ x: 30, y: 77, z: 1 });
});

test("settling a clash when the file is broken keeps everything in a copy", async () => {
  const found = await clash();
  set("y", 77);
  await settled();
  const original = at();
  await writeFile(original, "{ nonsense");
  await until(() => expect(state().notice?.kind).toBe("broken"));
  page.takeMine(found);
  await until(() => expect(at()).not.toBe(original));
  await settled();
  expect(sizes(await disk())).toEqual({ x: 30, y: 77, z: 1 });
  expect(await readFile(original, "utf8")).toBe("{ nonsense");
  expect((await readdir(folder)).filter((name) => name.includes("(kept copy)"))).toHaveLength(1);
});

test("undoing two changes of someone else never brings one back", async () => {
  await write(make({ x: 2, y: 1, z: 1 }));
  await until(() => expect(state().notice?.kind).toBe("news"));
  const first = state().notice;
  if (first?.kind !== "news") throw new Error("There is no news.");
  set("y", 5);
  await settled();
  await meanwhile(() => void page.undoNews(first), make({ x: 2, y: 5, z: 9 }));
  expect(sizes(file())).toEqual({ x: 1, y: 5, z: 9 });

  const second = state().notice;
  if (second?.kind !== "news") throw new Error("There is no news.");
  expect(second.changes).toEqual(["Variable z changed from 1 to 9."]);
  page.undoNews(second);
  await settled();
  expect(sizes(await disk())).toEqual({ x: 1, y: 5, z: 1 });
  page.undo();
  await settled();
  expect(sizes(await disk())).toEqual({ x: 2, y: 5, z: 1 });
});

test("undoing an old change of someone else can clash with what came after it", async () => {
  await write(make({ x: 2, y: 1, z: 1 }));
  await until(() => expect(state().notice?.kind).toBe("news"));
  const first = state().notice;
  if (first?.kind !== "news") throw new Error("There is no news.");
  set("x", 7);
  await settled();
  await meanwhile(() => void page.undoNews(first), make({ x: 7, y: 1, z: 9 }));
  expect(sizes(file())).toEqual({ x: 7, y: 1, z: 9 });
  expect(state().clashes).toHaveLength(1);

  // This only takes back the news. What clashed is still to be settled.
  page.undo();
  await settled();
  expect(sizes(await disk())).toEqual({ x: 7, y: 1, z: 1 });
  expect(state().clashes).toHaveLength(1);
  page.takeMine(state().clashes[0]!);
  await settled();
  expect(sizes(await disk())).toEqual({ x: 1, y: 1, z: 1 });
});

test("a new document from each side: the page goes on in its own", async () => {
  const theirs = make({ x: 1, y: 1, z: 1 }, [doc("d", "D"), doc("document-1", "Theirs")]);
  await meanwhile(() => {
    page.newDocument();
    expect(page.useFile.getState().currentId).toBe("document-1");
  }, theirs);
  expect(page.currentDocument()?.name).toBe("Document 1");
  page.renameDocument(page.currentDocument()!.id, "Mine");
  await settled();
  expect((await disk()).documents.map(({ name }) => name)).toEqual(["D", "Mine", "Theirs"]);

  // And taking it all back leaves the other one alone.
  page.undo();
  await settled();
  expect((await disk()).documents.map(({ name }) => name)).toContain("Theirs");
});

test("work on a new thing goes on in it, though its id changed on the way", async () => {
  const mine = sketch("boss", "Mine");
  const theirs = [sketch("boss", "Theirs"), extrude("rib", "boss")];
  held = [];
  state().change(make({ x: 1, y: 1, z: 1 }, [doc("d", "D", [mine])]));
  await write(make({ x: 1, y: 1, z: 1 }, [doc("d", "D", theirs)]));
  // This goes on before the page has heard anything. One even has the id that the other gets.
  const more = [mine, extrude("post", "boss", "pin"), sketch("boss-2", "Third")];
  state().change(make({ x: 1, y: 1, z: 1 }, [doc("d", "D", more)]));
  const waiting = held;
  held = null;
  for (const send of waiting) send();
  await settled();

  const steps = (await disk()).documents[0]!.steps;
  const called = (name: string) => steps.find((step) => step.name === name);
  expect(steps).toHaveLength(5);
  expect(called("Theirs")?.id).toBe("boss");
  expect(called("rib")).toEqual(theirs[1]);
  expect(called("Mine")?.id).toBe("boss-2");
  expect(called("post")).toMatchObject({ sketch: "boss-2" });
  expect(called("Third")?.id).toBe("boss-3");
  expect(state().clashes).toEqual([]);
});

const line = (id: string, start: string, end: string) =>
  ({ id, kind: "line", start, end }) as const;

function outline(from: EcadFile) {
  const [step] = from.documents[0]!.steps;
  if (step?.kind !== "sketch") throw new Error("The sketch is gone.");
  return step;
}

/** Every line, by where it starts and ends. */
function lines(from: EcadFile) {
  const { points, shapes } = outline(from);
  const x = (id: string) => points.find((each) => each.id === id)?.at[0] ?? 0;
  return shapes
    .flatMap((each) => (each.kind === "line" ? [[x(each.start), x(each.end)] as const] : []))
    .toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
}

test("points and lines from both sides stay, though they had the same ids", async () => {
  const drawn = (points: ReturnType<typeof point>[], shapes: Sketch["shapes"]) =>
    make({ x: 1, y: 1, z: 1 }, [doc("d", "D", [{ ...sketch("s"), points, shapes }])]);
  const first = point("p1", 0);
  await open(drawn([first], []));

  held = [];
  state().change(drawn([first, point("p2", 10)], [line("l1", "p1", "p2")]));
  await write(drawn([first, point("p2", 99)], [line("l1", "p1", "p2")]));
  // The next click comes before the page has heard anything, and has the id that p2 gets.
  state().change(
    drawn(
      [first, point("p2", 10), point("p3", 20)],
      [line("l1", "p1", "p2"), line("l2", "p2", "p3")],
    ),
  );
  const waiting = held;
  held = null;
  for (const send of waiting) send();
  await settled();

  const both = [
    [0, 10],
    [0, 99],
    [10, 20],
  ];
  expect(lines(file())).toEqual(both);
  expect(lines(await disk())).toEqual(both);
  expect(state().clashes).toEqual([]);
  expect(outline(file()).points.find(({ id }) => id === "p2")?.at).toEqual([99, 0]);

  // Undo still takes back one thing at a time, and never what the other side drew.
  while (page.canUndo()) {
    page.undo();
    await settled();
    const left = lines(file());
    expect(lines(await disk())).toEqual(left);
    expect(left.every((each) => both.some((known) => String(known) === String(each)))).toBe(true);
  }
  expect(lines(file())).toEqual([]);
});

test("taking back changes to a sketch keeps what someone else drew in it", async () => {
  const before = sketch("s");
  const withPoints = (...points: ReturnType<typeof point>[]) =>
    make({ x: 1, y: 1, z: 1 }, [doc("d", "D", [{ ...before, points }])]);
  await write(withPoints());
  await until(() => expect(file().documents[0]?.steps).toHaveLength(1));
  page.changeSketch("s", (now) => ({ ...now, points: [point("p1", 1)] }));
  await settled();
  const after = page.sketchIn(page.currentDocument(), "s")!;
  await write(withPoints(point("p1", 1), point("p2", 2)));
  await until(() => expect(page.sketchIn(page.currentDocument(), "s")?.points).toHaveLength(2));
  page.takeBackInSketch("s", [{ before, after }]);
  await settled();
  expect((await disk()).documents[0]?.steps).toEqual([{ ...before, points: [point("p2", 2)] }]);
});

const withSketch = (step: Sketch) => make({ x: 1, y: 1, z: 1 }, [doc("d", "D", [step])]);

test("taking back a change that clashes names who the page knows of", async () => {
  const before = { ...sketch("s"), points: [point("p1", 0)] };
  const after = { ...before, points: [point("p1", 1)] };
  await open(withSketch(before));
  page.changeSketch("s", () => after);
  await settled();
  await write(withSketch({ ...before, points: [point("p1", 2)] }));
  await until(() => expect(outline(file()).points[0]?.at).toEqual([2, 0]));

  // The page has seen that change, so for the server nobody is new.
  const claude = { kind: "script", name: "Claude" } as const;
  page.takeBackInSketch("s", [{ before, after }], [claude]);
  await settled();
  expect(state().clashes.map(({ by }) => by)).toEqual([[claude]]);
  expect(outline(await disk()).points[0]?.at).toEqual([2, 0]);
});

/** A polygon around this place, with its center, as the Polygon tool draws it. */
function withPolygon(from: EcadFile, x: number, sides = 3) {
  const on = outline(from);
  const draft = new Draft(on, edits.itemIds(from, on));
  addPolygon(draft, [{ at: [x, 0] }, { at: [x + 5, 0] }], sides);
  return edits.changeSketch(from, "s", () => draft.sketch);
}

/** Where the center and the corners of every polygon are. */
function polygons(from: EcadFile) {
  const { points, shapes, constraints } = outline(from);
  const x = (id = "") => points.find((each) => each.id === id)?.at[0];
  return constraints
    .flatMap((rule) => (rule.kind === "polygon" ? [rule] : []))
    .map(({ items, center }) => {
      const sides = shapes.flatMap((each) =>
        each.kind === "line" && items.includes(each.id) ? [each] : [],
      );
      const corners = new Set(sides.flatMap(({ start, end }) => [start, end]));
      const sum = [...corners].reduce((all, id) => all + (x(id) ?? NaN), 0);
      return { center: x(center), corners: corners.size, middle: Math.round(sum / corners.size) };
    })
    .toSorted((a, b) => a.middle - b.middle || a.corners - b.corners);
}

test.each([
  ["somewhere else", 90],
  ["in the same place", 10],
])("a polygon from each side stays whole, and ✗ takes back yours: %s", async (_, there) => {
  const empty = make({ x: 1, y: 1, z: 1 }, [doc("d", "D", [sketch("s")])]);
  await open(empty);
  const before = outline(file());
  const mine = withPolygon(file(), 10);
  const was = state().newIds;
  await meanwhile(() => page.changeSketch("s", () => outline(mine)), withPolygon(empty, there, 4));

  const both = [10, there].map((x, index) => ({ center: x, corners: 3 + index, middle: x }));
  expect(polygons(file())).toEqual(both);
  expect(polygons(await disk())).toEqual(both);
  expect(state().newIds).not.toBe(was);

  // What ✗ remembers has the new ids too.
  const after = edits.withNewItems(outline(mine), "d", state().newIds ?? []);
  page.takeBackInSketch("s", [{ before, after }]);
  await settled();
  expect(outline(await disk())).toEqual(outline(withPolygon(empty, there, 4)));
  expect(state().clashes).toEqual([]);
});
