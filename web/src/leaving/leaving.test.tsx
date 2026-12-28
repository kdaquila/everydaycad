import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { chooseSize, editBlend } from "@/blend/mode";
import { useBlend } from "@/blend/state";
import { commandOf, runCommand } from "@/commands/commands";
import { choose as chooseExtrude, editExtrude } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import type { EcadFile, Note, Sketch } from "@/format";
import { addSpot } from "@/hole/mode";
import { useHole } from "@/hole/state";
import { choose as chooseFace, startPickAgain, usePickAgain } from "@/model/pickAgain";
import { solidForTest } from "@/model/solidForTest";
import { editNote, type as typeNote } from "@/notes/mode";
import { useNotes } from "@/notes/state";
import { editPlaced, type as typePlane } from "@/plane/mode";
import { usePlane } from "@/plane/state";
import { putAt } from "@/quick/mode";
import { useQuick } from "@/quick/state";
import type { SketchPlane } from "@/server/messages";
import { type OutsideNews, type ServerState, useServer } from "@/server/store";
import { watchIds } from "@/sketch/adding";
import { askAgain, typeSize, useSizing } from "@/sketch/dimensions/sizing";
import { editSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { currentDocument, openDocument, openFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { RECENT } from "@/state/recent";
import { startingWindow, startVariable, useWindow } from "@/state/window";

import { stay, useLeaving } from "./leaving";
import { holdFile, showDocument, showFile, showVersion } from "./moves";

/* Every panel that can hold something unfinished, against every way to another document or file. */

const sketch: Sketch = {
  id: "drawn",
  name: "Drawn",
  kind: "sketch",
  on: "XY",
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [{ id: "d1", kind: "radius", items: ["o1"], value: 5 }],
};
const lost: Sketch = { ...sketch, id: "lost", name: "Lost", part: "plate", on: "plate/gone" };
const note: Note = {
  id: "n",
  text: "Look",
  spot: { part: "plate", kind: "face", on: "plate/top" },
};
const file: EcadFile = {
  version: 1,
  variables: [],
  documents: [
    {
      id: "base",
      name: "Base",
      parts: [{ id: "plate", name: "Plate" }],
      steps: [
        sketch,
        {
          id: "plate",
          name: "Push",
          kind: "extrude",
          part: "plate",
          operation: "new",
          sketch: "drawn",
          extent: { kind: "distance", distance: 10 },
        },
        {
          id: "ball",
          name: "Ball",
          kind: "revolve",
          part: "plate",
          operation: "add",
          sketch: "drawn",
          axis: "X",
          extent: { kind: "full" },
        },
        {
          id: "soft",
          name: "Soft",
          kind: "fillet",
          part: "plate",
          groups: [{ edges: ["plate/o1+plate/top"], radius: 1 }],
        },
        { id: "far", name: "Far", kind: "plane", place: { kind: "lean", on: "XY", offset: 5 } },
        lost,
      ],
      joints: [],
      notes: [note],
    },
    { id: "lid", name: "Lid", parts: [], steps: [], joints: [] },
  ],
};
const LOST = "documents/base/steps/lost/on";
const top = { kind: "face", part: "plate", name: "plate/top" } as const;

const open = vi.fn<(name: string) => void>();
const create = vi.fn<(name: string, file: EcadFile) => void>();

beforeEach(() => {
  usePlane.setState(usePlane.getInitialState(), true);
  useNotes.setState(useNotes.getInitialState(), true);
  useSketch.setState(useSketch.getInitialState(), true);
  useExtrude.setState(useExtrude.getInitialState(), true);
  useBlend.setState(useBlend.getInitialState(), true);
  useHole.setState(useHole.getInitialState(), true);
  useQuick.setState(useQuick.getInitialState(), true);
  useSizing.setState(useSizing.getInitialState(), true);
  useLeaving.setState(useLeaving.getInitialState(), true);
  usePickAgain.setState(usePickAgain.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  openForTest(file);
  const plane: SketchPlane = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] };
  const area = { around: ["o1"], is_in_whole: true, size: 78, outlines: [] };
  const built = { plane, outline: [], points: {}, radii: {}, outside: {}, areas: [area] };
  useServer.setState({
    solids: {
      name: "test.ecad.json",
      revision: "",
      parts: [solidForTest("plate")],
      sketches: [{ id: "drawn", ...built }],
      planes: [{ id: "far", plane }],
      problems: [{ where: LOST, message: "gone", choices: [top] }],
    },
    showPreview: () => Promise.resolve(null),
    askSketch: () => Promise.resolve("That isn't a size."),
    open,
    create,
  });
  open.mockClear();
  create.mockClear();
  render(<App />);
});
afterEach(cleanup);

const home = () => openFile()?.documents.find(({ id }) => id === "base");
const step = (id: string) => home()?.steps.find((each) => each.id === id);
const shown = () => currentDocument()?.name;
const asks = () => useLeaving.getState().asking !== undefined;
const press = (name: string) => void fireEvent.click(screen.getByRole("button", { name }));
const run = (id: Parameters<typeof commandOf>[0]) => () => runCommand(commandOf(id));

/** Each panel with something new in it, whether that is there, and what it is in the file. */
const panels = {
  extrude: {
    begin: () => editExtrude("plate"),
    change: () => chooseExtrude({ distance: "25" }),
    now: () => useExtrude.getState().draft,
    saved: () => step("plate"),
    done: { extent: { kind: "distance", distance: 25 } },
  },
  revolve: {
    begin: () => editExtrude("ball"),
    change: () => chooseExtrude({ turns: "angle", angle: "120" }),
    now: () => useExtrude.getState().draft,
    saved: () => step("ball"),
    done: { extent: { kind: "angle", angle: 120 } },
  },
  fillet: {
    begin: () => editBlend("soft"),
    change: () => chooseSize(0, "2"),
    now: () => useBlend.getState().draft,
    saved: () => step("soft"),
    done: { groups: [{ radius: 2 }] },
  },
  hole: {
    begin: run("hole"),
    change: () => addSpot({ on: "plate/top", part: "plate", at: [3, 4] }),
    now: () => useHole.getState().draft,
    saved: () => home()?.steps.at(-1),
    done: { operation: "cut", extent: { kind: "all" } },
  },
  box: {
    begin: run("quickBox"),
    change: () => putAt({ on: "XY", at: [3, 4] }),
    now: () => useQuick.getState().draft,
    saved: () => home()?.steps.at(-1),
    done: { operation: "new", extent: { distance: 10 } },
  },
  plane: {
    begin: () => editPlaced("far"),
    change: () => typePlane({ offset: "7" }),
    now: () => usePlane.getState().draft,
    saved: () => step("far"),
    done: { place: { offset: 7 } },
  },
  note: {
    begin: () => editNote("n"),
    change: () => typeNote("Look here"),
    now: () => useNotes.getState().draft,
    saved: () => home()?.notes?.[0],
    done: { text: "Look here" },
  },
  "new face": {
    begin: () => startPickAgain(LOST),
    change: () => chooseFace(top),
    now: () => usePickAgain.getState().chosen ?? undefined,
    saved: () => step("lost"),
    done: { on: "plate/top" },
  },
};
const each = Object.entries(panels);
const goToLid = () => act(() => showDocument({ id: "lid", name: "Lid" }));

test.each(each)(
  "a changed %s is asked about, and stays as it is",
  (what, { begin, change, now }) => {
    act(begin);
    act(change);
    const before = now();
    expect(before).toBeDefined();
    goToLid();
    expect(screen.getByRole("dialog", { name: `The ${what} isn't finished` })).toBeDefined();
    expect(shown()).toBe("Base");
    press("Stay here");
    expect(asks()).toBe(false);
    expect(shown()).toBe("Base");
    expect(now()).toEqual(before);
    expect(openFile()).toBe(file);
  },
);

test.each(each)("a changed %s can be finished first", (_, { begin, change, now, saved, done }) => {
  act(begin);
  act(change);
  goToLid();
  press("Finish it first");
  expect(saved()).toMatchObject(done);
  expect(shown()).toBe("Lid");
  expect(now()).toBeUndefined();
});

test.each(each)("a changed %s can be thrown away", (_, { begin, change, now }) => {
  act(begin);
  act(change);
  goToLid();
  press("Throw it away");
  expect(openFile()).toBe(file);
  expect(shown()).toBe("Lid");
  expect(now()).toBeUndefined();
});

test.each(each)("a %s that nobody changed just closes", (_, { begin }) => {
  act(begin);
  goToLid();
  expect(asks()).toBe(false);
  expect(shown()).toBe("Lid");
});

const ways = {
  "New document": run("newDocument"),
  "Duplicate document": run("duplicateDocument"),
  "Delete document": run("deleteDocument"),
  "another file": () => showFile("other.ecad.json"),
  "an old version without the document": () =>
    showVersion({ ...file, documents: file.documents.slice(1) }, () => openDocument("lid")),
};
test.each(Object.entries(ways))("%s asks first, and then does it", (_, go) => {
  const { begin, change, done, saved } = panels.plane;
  act(begin);
  act(change);
  act(go);
  expect(asks()).toBe(true);
  expect(openFile()).toBe(file);
  expect(open).not.toHaveBeenCalled();
  press("Stay here");
  expect(openFile()).toBe(file);
  expect(shown()).toBe("Base");
  act(go);
  press("Throw it away");
  expect(shown() !== "Base" || open.mock.calls.length === 1).toBe(true);
  expect(saved() ?? {}).not.toMatchObject(done);
});

test("a recent file and a new one ask first too, and their windows don't get in the way", async () => {
  localStorage.setItem(
    RECENT,
    JSON.stringify([{ name: "other.ecad.json", folder: "here", called: "" }]),
  );
  act(() => useServer.setState({ folder: "here", files: ["other.ecad.json", "test.ecad.json"] }));
  act(panels.plane.begin);
  act(panels.plane.change);
  press("File: test");
  fireEvent.click(await screen.findByRole("menuitem", { name: "other" }));
  expect(asks()).toBe(true);
  expect(open).not.toHaveBeenCalled();
  act(stay);

  act(() => useWindow.setState({ fileDialog: "new" }));
  fireEvent.change(await screen.findByLabelText("File name"), { target: { value: "lid" } });
  press("Create file");
  expect(asks()).toBe(true);
  expect(useWindow.getState().fileDialog).toBeUndefined();
  expect(create).not.toHaveBeenCalled();
  press("Throw it away");
  expect(create).toHaveBeenCalledTimes(1);
});

const staysWhenRenamed = (_: string, panel: (typeof each)[number][1]) => {
  act(panel.begin);
  act(panel.change);
  const before = panel.now();
  act(() => useServer.setState({ name: "lid.ecad.json" }));
  expect(panel.now()).toEqual(before);
  expect(asks()).toBe(false);
};
// Each panel has its own rule for this, except that a revolve is an extrude in the page.
const isRevolve = ([name]: (typeof each)[number]) => name === "revolve";
test.each(each.filter((panel) => !isRevolve(panel)))(
  "a changed %s stays when the file gets another name",
  staysWhenRenamed,
);
test.each(each.filter(isRevolve))(
  "a changed %s stays when the file gets another name",
  { tags: "dormant" },
  staysWhenRenamed,
);

test("what waits for the engine goes on when the file gets another name", () => {
  const isStale = watchIds();
  act(() => useServer.setState({ name: "lid.ecad.json" }));
  expect(isStale()).toBe(false);
  act(() => useServer.setState({ name: "other.ecad.json", file: { ...file } }));
  expect(isStale()).toBe(true);
});

test("what can't be finished says why, and isn't lost", () => {
  act(panels.plane.begin);
  act(() => typePlane({ offset: "" }));
  goToLid();
  const finish = screen.getByRole("button", { name: "Finish it first" });
  expect(finish.ariaDisabled).toBe("true");
  expect(screen.getByRole("dialog").textContent).toContain("can't be finished as it is");
  press("Finish it first");
  expect(asks()).toBe(true);
  press("Stay here");
  expect(usePlane.getState().draft?.offset).toBe("");
});

test("a new variable stays for another document, and is asked about for another file", () => {
  act(startVariable);
  act(() => useWindow.setState({ draft: { name: "wall", value: "3", note: "" } }));
  goToLid();
  expect(asks()).toBe(false);
  expect(useWindow.getState().draft?.name).toBe("wall");
  const goBack = vi.fn<() => void>();
  act(() => showFile("other.ecad.json", goBack));
  press("Stay here");
  expect(goBack).toHaveBeenCalledTimes(1);
  act(() => showFile("other.ecad.json"));
  press("Finish it first");
  expect(openFile()?.variables).toMatchObject([{ name: "wall", value: 3 }]);
  expect(open).toHaveBeenCalledWith("other.ecad.json");
});

test("a note and a new variable are each asked about", () => {
  act(panels.note.begin);
  act(panels.note.change);
  act(startVariable);
  act(() => useWindow.setState({ draft: { name: "wall", value: "3", note: "" } }));
  act(() => showFile("other.ecad.json"));
  press("Finish it first");
  expect(screen.getByRole("dialog", { name: "The new variable isn't finished" })).toBeDefined();
  expect(open).not.toHaveBeenCalled();
  press("Finish it first");
  expect(home()?.notes).toMatchObject([{ text: "Look here" }]);
  expect(open).toHaveBeenCalledTimes(1);
});

test("an open sketch is saved already, so it closes without a question", () => {
  act(() => editSketch("drawn"));
  goToLid();
  expect(asks()).toBe(false);
  expect(useSketch.getState().open).toBeUndefined();
  expect(shown()).toBe("Lid");
});

test("a size that can't be used keeps the sketch open", async () => {
  act(() => editSketch("drawn"));
  act(() => askAgain("d1"));
  act(() => typeSize("5 +"));
  await act(async () => showDocument({ id: "lid", name: "Lid" }));
  expect(shown()).toBe("Base");
  expect(useSketch.getState().open?.id).toBe("drawn");
  expect(useSizing.getState().box).toMatchObject({ typed: "5 +", problem: "That isn't a size." });
  expect(useWindow.getState().notice).toContain("can't be used yet");
});

const newsOf = (before: EcadFile): OutsideNews => {
  const after = openFile() ?? file;
  return { kind: "news", by: [], note: "", changes: [], before, after, earlier: 0 };
};
const undoNews = () => {
  const news = within(screen.getByRole("region", { name: "News" }));
  fireEvent.click(news.getByRole("button", { name: "Undo" }));
};
const startPlane = () => {
  act(panels.plane.begin);
  act(panels.plane.change);
};

test("Undo in the news waits if it would go to another document", () => {
  act(() => openDocument("lid"));
  const next = { ...file, variables: [{ name: "wall", value: 3 }] };
  const news = { ...newsOf(file), after: next };
  act(() => useServer.setState({ file: next, notice: news }));
  act(() => openDocument("base"));
  startPlane();
  undoNews();
  expect(useWindow.getState().notice).toContain("Finish the plane first.");
  expect(usePlane.getState().draft?.offset).toBe("7");
  expect(openFile()).toBe(next);
});

test("Undo in the news asks before it takes away this document", () => {
  const apply = vi.fn<ServerState["apply"]>();
  const without = { ...file, documents: file.documents.slice(1) };
  act(() => useServer.setState({ apply, notice: newsOf(without) }));
  startPlane();
  undoNews();
  expect(asks()).toBe(true);
  expect(apply).not.toHaveBeenCalled();
  press("Throw it away");
  expect(apply).toHaveBeenCalledTimes(1);
});

test("a file that comes in later waits for what was started since", () => {
  const goBack = vi.fn<() => void>();
  expect(holdFile("other.ecad.json", goBack)).toBe(false);
  startPlane();
  act(() => expect(holdFile("other.ecad.json", goBack)).toBe(true));
  press("Stay here");
  expect(goBack).toHaveBeenCalledTimes(1);
  expect(usePlane.getState().draft?.offset).toBe("7");
  act(() => void holdFile("other.ecad.json", goBack));
  press("Finish it first");
  expect(step("far")).toMatchObject(panels.plane.done);
  expect(open).toHaveBeenCalledWith("other.ecad.json");
});

test("keys don't reach what is behind the question", () => {
  startPlane();
  goToLid();
  const finish = screen.getByRole("button", { name: "Finish it first" });
  finish.focus();
  fireEvent.click(document.body, { detail: 1 });
  expect(document.activeElement).toBe(finish);
  fireEvent.keyDown(document.body, { key: "Enter", code: "Enter" });
  expect(openFile()).toBe(file);
  expect(asks()).toBe(true);
});

test("Undo and Redo wait if they would go to another document", () => {
  act(run("newDocument"));
  act(run("undo"));
  expect(shown()).toBe("Base");
  act(panels.plane.begin);
  act(panels.plane.change);
  act(run("redo"));
  expect(useWindow.getState().notice).toContain("Finish the plane first.");
  expect(usePlane.getState().draft?.offset).toBe("7");
  expect(shown()).toBe("Base");
  press("Cancel");
  act(run("redo"));
  expect(shown()).toBe("Document 1");
});
