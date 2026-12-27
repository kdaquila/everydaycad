import { beforeEach, expect, test } from "vite-plus/test";

import type { EcadFile } from "@/format";
import type { SketchShape } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { changeSketch, openFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { say, useWindow } from "@/state/window";

import { watchOthers } from "./afterwards";
import { fileWith, line, sketchForTest } from "./tools/editing/sketchForTest";

const drawn = sketchForTest({ p1: [0, 0], p2: [10, 0] }, [line("l1", "p1", "p2")]);
const base = fileWith(drawn);
const [home] = base.documents;
const file: EcadFile = {
  ...base,
  documents: [
    {
      ...home!,
      steps: [
        drawn,
        { id: "tilt", name: "Tilt", kind: "plane", place: { kind: "lean", on: "sketch-1/l1" } },
      ],
    },
  ],
};
const shape: SketchShape = {
  id: "sketch-1",
  plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
  outline: [],
  points: {},
  radii: {},
  outside: {},
  areas: [],
};
const solids = (x: number, rest: Partial<Solids> = {}): Solids => ({
  name: "test.ecad.json",
  revision: String(x),
  parts: [],
  sketches: [shape],
  planes: [{ id: "tilt", plane: { at: [x, 0, 0], x: [1, 0, 0], y: [0, 0, 1] } }],
  problems: [],
  ...rest,
});
const built = (now: Solids) =>
  useServer.setState({ file: openFile(), solids: now, saved: true, isBuilding: false });
const notice = () => useWindow.getState().notice;
/** Changes the sketch, which the engine starts to build. */
function edit(x: number) {
  watchOthers("sketch-1");
  useServer.setState({ isBuilding: true });
  changeSketch("sketch-1", (now) => ({
    ...now,
    points: [{ id: "p1", at: [x, 0] }, ...now.points.slice(1)],
  }));
}

beforeEach(() => {
  openForTest(file);
  built(solids(0));
  say("Deleted a point.");
});

test("a plane that moved along is named once the engine has built it", () => {
  edit(1);
  expect(notice()).toBe("Deleted a point.");
  built(solids(5));
  expect(notice()).toBe("Deleted a point. Tilt moved, as it is measured from Sketch 1.");
});

test("nothing is said if nothing moved, or about a later change", () => {
  edit(1);
  built(solids(0, { revision: "b" }));
  expect(notice()).toBe("Deleted a point.");
  changeSketch("sketch-1", (now) => ({ ...now, name: "Other" }));
  built(solids(7));
  expect(notice()).toBe("Deleted a point.");
});

test("changes that are built together are compared with how it was before the first", () => {
  edit(1);
  edit(2);
  built(solids(5));
  expect(notice()).toMatch(/Tilt moved/);
});

test("what can't be built any more is named", () => {
  edit(1);
  built(
    solids(0, {
      revision: "b",
      problems: [{ where: "documents/document-1/steps/tilt/place", message: "Gone." }],
    }),
  );
  expect(notice()).toBe("Deleted a point. Tilt needs a look.");
});
