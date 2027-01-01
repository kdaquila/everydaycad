import { act, cleanup, render } from "@testing-library/react";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { useAreas } from "@/area/state";
import { editArray } from "@/array/mode";
import { useArray } from "@/array/state";
import { editMirror } from "@/mirror/mode";
import { useMirroring } from "@/mirror/state";
import { editBlend } from "@/blend/mode";
import { useBlend } from "@/blend/state";
import { editLoft } from "@/loft/mode";
import { useLoft } from "@/loft/state";
import { editShell } from "@/shell/mode";
import { useShell } from "@/shell/state";
import { editThread } from "@/thread/mode";
import { useThread } from "@/thread/state";
import { editCombine } from "@/combining/mode";
import { useCombine } from "@/combining/state";
import { commandOf, commands, runCommand } from "@/commands/commands";
import { finishDeleting, startDeleting } from "@/deleting/mode";
import { useDeleting } from "@/deleting/state";
import { useExport } from "@/export/state";
import { editExtrude } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import type { EcadFile, Sketch } from "@/format";
import { editImport, putImport } from "@/importing/mode";
import { useImport } from "@/importing/state";
import { useDuplicate } from "@/duplicating/state";
import { useInsert } from "@/inserting/state";
import { useHole } from "@/hole/state";
import { editJoint } from "@/joint/mode";
import { useJoint } from "@/joint/state";
import { editRigidGroup } from "@/grouping/mode";
import { useGrouping } from "@/grouping/state";
import { startPickAgain } from "@/model/pickAgain";
import { select } from "@/model/selection";
import { giveWay } from "@/saving/panels";
import { solidForTest } from "@/model/solidForTest";
import { useMove } from "@/move/state";
import { editPlaced } from "@/plane/mode";
import { usePlane } from "@/plane/state";
import { useQuick } from "@/quick/state";
import { closeSection, openSection } from "@/section/mode";
import { useSection } from "@/section/state";
import type { SketchPlane } from "@/server/messages";
import { useServer } from "@/server/store";
import { editSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { openFile, setMaterial } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

/* Every tool, against every way to start another one: that closes the first one, without a question. */

const sketch: Sketch = {
  id: "drawn",
  name: "Drawn",
  kind: "sketch",
  on: "XY",
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
};
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "plate", name: "Plate" },
        { id: "motor", name: "Motor" },
      ],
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
          id: "soft",
          name: "Soft",
          kind: "fillet",
          part: "plate",
          groups: [{ edges: ["plate/l1+plate/top"], radius: 1 }],
        },
        { id: "thin", name: "Thin", kind: "shell", part: "plate", thickness: 1 },
        { id: "screw", name: "Screw", kind: "thread", part: "plate", face: "plate/o1", size: "M6" },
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
          id: "coil",
          name: "Coil",
          kind: "sweep",
          part: "plate",
          operation: "add",
          sketch: "drawn",
          path: { kind: "helix", axis: "X", pitch: 2, turns: 3 },
        },
        {
          id: "neck",
          name: "Neck",
          kind: "loft",
          part: "plate",
          operation: "add",
          sections: [
            { id: "s1", kind: "outline", sketch: "drawn" },
            { id: "s2", kind: "point", at: { kind: "point", on: "origin" } },
          ],
        },
        {
          id: "motor",
          name: "Motor",
          kind: "import",
          part: "motor",
          file: "motor-1a2b3c4d.step",
          solid: "Motor",
        },
        {
          id: "one",
          name: "One",
          kind: "combine",
          part: "plate",
          operation: "join",
          others: [{ part: "motor" }],
          keep: true,
        },
        {
          id: "row",
          name: "Row",
          kind: "array",
          part: "plate",
          repeats: ["ball"],
          shape: { kind: "line", count: 2, axis: "X", distance: 5 },
        },
        {
          id: "flip",
          name: "Flip",
          kind: "mirror",
          part: "plate",
          across: "YZ",
          repeats: ["ball"],
        },
        { id: "far", name: "Far", kind: "plane", place: { kind: "lean", on: "XY", offset: 5 } },
        { id: "frame", name: "Frame", kind: "ucs", place: { at: { kind: "point", on: "origin" } } },
      ],
      joints: [
        {
          id: "held",
          name: "Held",
          kind: "rigid",
          parts: ["plate", "motor"],
          places: [{ at: { kind: "center", on: "plate/top" }, z: "plate/top" }],
        },
        {
          id: "screwed",
          name: "Screwed",
          kind: "cylindrical",
          parts: ["plate", "motor"],
          places: [{ at: { kind: "center", on: "plate/top" }, z: "plate/top" }],
        },
      ],
      rigid_groups: [{ id: "frame", name: "Frame", parts: ["plate", "motor"] }],
    },
    {
      id: "e",
      name: "E",
      parts: [{ id: "arm", name: "Arm" }],
      steps: [
        { id: "arm", name: "Arm", kind: "import", part: "arm", file: "arm.step", solid: "Arm" },
      ],
      joints: [],
    },
  ],
};
const LOST = "documents/d/steps/drawn/on";

function startOver() {
  usePlane.setState(usePlane.getInitialState(), true);
  useSketch.setState(useSketch.getInitialState(), true);
  useExtrude.setState(useExtrude.getInitialState(), true);
  useBlend.setState(useBlend.getInitialState(), true);
  useShell.setState(useShell.getInitialState(), true);
  useThread.setState(useThread.getInitialState(), true);
  useArray.setState(useArray.getInitialState(), true);
  useMirroring.setState(useMirroring.getInitialState(), true);
  useLoft.setState(useLoft.getInitialState(), true);
  useCombine.setState(useCombine.getInitialState(), true);
  useHole.setState(useHole.getInitialState(), true);
  useQuick.setState(useQuick.getInitialState(), true);
  useJoint.setState(useJoint.getInitialState(), true);
  useGrouping.setState(useGrouping.getInitialState(), true);
  useSection.setState(useSection.getInitialState(), true);
  useDeleting.setState(useDeleting.getInitialState(), true);
  useExport.setState(useExport.getInitialState(), true);
  useImport.setState(useImport.getInitialState(), true);
  useInsert.setState(useInsert.getInitialState(), true);
  useDuplicate.setState(useDuplicate.getInitialState(), true);
  useMove.setState(useMove.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  openForTest(file);
  const plane: SketchPlane = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] };
  useServer.setState({
    solids: {
      name: "test.ecad.json",
      revision: "1",
      parts: [solidForTest("plate")],
      sketches: [
        { id: "drawn", plane, outline: [], points: {}, radii: {}, outside: {}, areas: [] },
      ],
      planes: [{ id: "far", plane }],
      problems: [{ where: LOST, message: "gone", choices: [] }],
    },
    showPreview: () => Promise.resolve(null),
  });
}
// One window for all tests, as each new one takes longer than most of these do.
beforeAll(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  startOver();
  render(<App />);
});
beforeEach(() => act(startOver));
afterAll(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const run = (id: Parameters<typeof commandOf>[0]) => () => runCommand(commandOf(id));
const starts = {
  "a new sketch": run("sketch"),
  "the pen": run("pen"),
  "a rectangle": run("rectangle"),
  "a dimension": run("dimension"),
  "a plane": run("plane"),
  "an axis": run("axis"),
  "a point": run("placePoint"),
  "a UCS": run("ucs"),
  "an extrude": run("extrude"),
  "a fillet": run("fillet"),
  "a shell": run("shell"),
  "a thread": run("thread"),
  "a hole": run("hole"),
  "a box": run("quickBox"),
  "a cylinder": run("quickCylinder"),
  "a pipe": run("quickPipe"),
  "a revolve": run("revolve"),
  "a sweep": run("sweep"),
  "a loft": run("loft"),
  "an array": run("array"),
  "a mirror": run("mirror"),
  "a joint": run("joint"),
  "a rigid group": run("rigidGroup"),
  "a variable": run("newVariable"),
  "a section": run("section"),
  "an export": run("export"),
  "an import": () => void putImport(new File(["x"], "a.step")),
  "inserting a part": run("insertPart"),
  "copies with their joints": run("duplicateWithJoints"),
  "moving a part": run("movePart"),
  "a combine": run("combine"),
  "changing a combine": () => editCombine("one"),
  "changing a sketch": () => editSketch("drawn"),
  "changing an extrude": () => editExtrude("plate"),
  "changing a fillet": () => editBlend("soft"),
  "changing a shell": () => editShell("thin"),
  "changing a thread": () => editThread("screw"),
  "changing a revolve": () => editExtrude("ball"),
  "changing a sweep": () => editExtrude("coil"),
  "changing a loft": () => editLoft("neck"),
  "changing an array": () => editArray("row"),
  "changing a mirror": () => editMirror("flip"),
  "changing an import": () => editImport("motor"),
  "changing a plane": () => editPlaced("far"),
  "changing a UCS": () => editPlaced("frame"),
  "changing a joint": () => editJoint("held"),
  "changing a rigid group": () => editRigidGroup("frame"),
  "picking a lost face again": () => startPickAgain(LOST),
  "deleting a step": () => startDeleting([{ kind: "step", part: "", name: "drawn" }]),
};
const open = {
  "a plane": starts["changing a plane"],
  "a UCS": starts["changing a UCS"],
  "a new axis": starts["an axis"],
  "an extrude": starts["changing an extrude"],
  "a new fillet": starts["a fillet"],
  "a fillet": starts["changing a fillet"],
  "a new shell": starts["a shell"],
  "a shell": starts["changing a shell"],
  "a new thread": starts["a thread"],
  "a thread": starts["changing a thread"],
  "a revolve": starts["changing a revolve"],
  "a new combine": starts["a combine"],
  "a combine": starts["changing a combine"],
  "a sweep": starts["changing a sweep"],
  "a new loft": starts["a loft"],
  "a loft": starts["changing a loft"],
  "a new array": starts["an array"],
  "an array": starts["changing an array"],
  "a new mirror": starts["a mirror"],
  "a mirror": starts["changing a mirror"],
  "a hole": starts["a hole"],
  "a box": starts["a box"],
  "a pipe": starts["a pipe"],
  "a new joint": starts["a joint"],
  "a joint": starts["changing a joint"],
  "a rigid group": starts["changing a rigid group"],
  "a sketch": starts["changing a sketch"],
  "a section": openSection,
  "deleting a step": starts["deleting a step"],
  "an export": starts["an export"],
  "an import": starts["an import"],
  "inserting a part": starts["inserting a part"],
  "copies with their joints": starts["copies with their joints"],
};
const now = () => ({
  plane: usePlane.getState().draft,
  extrude: useExtrude.getState().draft,
  blend: useBlend.getState().draft,
  shell: useShell.getState().draft,
  thread: useThread.getState().draft,
  loft: useLoft.getState().draft,
  array: useArray.getState().draft,
  mirror: useMirroring.getState().draft,
  combine: useCombine.getState().draft,
  hole: useHole.getState().draft,
  quick: useQuick.getState().draft,
  joint: useJoint.getState().draft,
  group: useGrouping.getState().draft,
  export: useExport.getState().draft,
  import: useImport.getState().draft,
  insert: useInsert.getState().draft,
  duplicate: useDuplicate.getState().draft,
  areas: useAreas.getState().picking,
  sketch: useSketch.getState().open?.id,
  section: useSection.getState().isOpen,
  move: useMove.getState().isOn,
  deleting: useDeleting.getState().deletion?.asked,
});
const opened = () => Object.entries(now()).filter(([name, it]) => it && name !== "areas");
function closeAll() {
  giveWay();
  select(null); // Some tools start with what is selected.
  // Its panel leaves the view cut open.
  useSection.setState(useSection.getInitialState(), true);
}
const isOpen = () => opened().length;

/** Every tool that is open, with some of those that can start. Together they are all of them. */
const EACH = 8;
const pairs = Object.entries(open).map(([what, begin], at) => {
  const others = Object.entries(starts).filter((_, index) => index % EACH === at % EACH);
  return { what, begin, others };
});
test.each(pairs)("another tool can take over from $what", ({ what, begin, others: all }) => {
  for (const [name, start] of all) {
    act(begin);
    expect(isOpen()).toBe(1);
    act(start);
    const [, ...others] = opened();
    expect({ name, others }).toEqual({ name, others: [] });
    act(closeAll);
    expect({ what, name, left: opened() }).toEqual({ what, name, left: [] });
  }
  expect(openFile()).toEqual(file);
});

test.each(Object.entries(open))("a material can be picked beside %s", (_, begin) => {
  act(begin);
  const before = now();
  act(() => setMaterial(["plate"], "brass"));
  expect(now()).toEqual(before);
  expect(openFile()?.documents[0]?.parts[0]?.material).toBe("brass");
});

test("a step can be deleted and parts exported while the view is cut open", () => {
  act(starts["a section"]);
  act(closeSection);
  act(starts["an export"]);
  expect(isOpen()).toBe(1);
  act(starts["deleting a step"]);
  expect(isOpen()).toBe(1);
  act(finishDeleting);
  expect(openFile()?.documents[0]?.steps.some(({ id }) => id === "drawn")).toBe(false);
  expect(useSection.getState()).toMatchObject({ isOn: true, isOpen: false });
});

// Without a sketch, there is nothing to draw in or to put a dimension on.
const besides = Object.entries(starts).filter(
  ([name]) => !["moving a part", "the pen", "a rectangle", "a dimension"].includes(name),
);
test.each(besides)("%s puts the tool that moves parts away", (_, start) => {
  act(starts["moving a part"]);
  expect(now().move).toBe(true);
  act(start);
  expect(now().move).toBe(false);
});

test("every key does one thing", () => {
  const keys = commands.flatMap((command) => command.keys ?? []);
  expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
});
