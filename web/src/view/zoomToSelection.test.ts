import { type Camera, OrthographicCamera, PerspectiveCamera, Vector3 } from "three";
import { beforeEach, expect, test } from "vite-plus/test";

import type { EcadFile, Sketch } from "@/format";
import { type Picked, useSelection } from "@/model/selection";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { boxForTest } from "@/section/solidsForTest";
import { useSection } from "@/section/state";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { useSketch } from "@/sketch/state";
import { useEditing } from "@/sketch/tools/editing/editing";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";

import { place } from "./Camera";
import { HOME } from "./orbit";
import { useView } from "./view";
import { zoomToSelection } from "./zoomToSelection";

const sketch: Sketch = {
  id: "drawn",
  name: "Drawn",
  kind: "sketch",
  on: "XY",
  points: [
    { id: "p1", at: [0, 0] },
    { id: "p2", at: [40, 0] },
    { id: "p3", at: [300, 200] },
  ],
  shapes: [
    { id: "l1", kind: "line", start: "p1", end: "p2" },
    { id: "c1", kind: "circle", center: "p3", radius: 20 },
  ],
  constraints: [{ id: "h1", kind: "horizontal", items: ["l1"] }],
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
        { id: "box", name: "Box" },
        { id: "far", name: "Far", place: { moved: [500, 0, 0] } },
        { id: "empty", name: "Empty" },
      ],
      steps: [
        sketch,
        { id: "flat", name: "Flat", kind: "plane", place: { kind: "lean", on: "XY" } },
        {
          id: "row",
          name: "Row",
          kind: "array",
          parts: ["box"],
          shape: { kind: "line", axis: "X", distance: 500, count: 2 },
        },
        {
          id: "copy",
          name: "Copy",
          kind: "insert",
          part: "far",
          original: "box",
          array: "row",
          number: 2,
        },
        {
          id: "grid",
          name: "Grid",
          kind: "array",
          repeats: ["row"],
          shape: { kind: "line", axis: "Y", distance: 500, count: 2 },
        },
      ],
      joints: [],
      rigid_groups: [{ id: "both", name: "Both", parts: ["box", "far"] }],
    },
  ],
};
const box = {
  ...boxForTest("box", [0, 0, 0], [200, 100, 50]),
  corners: [
    { name: "corner", at: [200, 100, 50] as [number, number, number], faces: [], beside: [] },
  ],
  edges: [
    {
      name: "tiny",
      length: 1,
      closed: false,
      names: [],
      faces: [],
      beside: [],
      points: 2,
      line: new Float32Array([200, 100, 49, 200, 100, 50]),
    },
  ],
};

const view = useView.getState;
const show = (...selected: Picked[]) => {
  useSelection.setState({ selected });
  zoomToSelection();
};
const part = (id: string): Picked => ({ kind: "part", part: id, name: "" });
const step = (name: string): Picked => ({ kind: "step", part: "", name });
const target = () =>
  view()
    .pose.target.toArray()
    .map((value) => Math.round(value * 10) / 10);
/** Where it goes for these in the open sketch. */
const goTo = (...items: string[]) => {
  useEditing.setState({ selected: items });
  zoomToSelection();
  return target();
};

/** How far from the middle of the picture it is, where 1 is the border. */
const offCenter = (camera: Camera, at: [number, number, number]) => {
  const { x, y } = new Vector3(...at).project(camera);
  return Math.max(Math.abs(x), Math.abs(y));
};

beforeEach(() => {
  useSketch.setState(useSketch.getInitialState(), true);
  useSelection.setState({ selected: [], hovered: null });
  useEditing.setState(useEditing.getInitialState(), true);
  useSection.setState(useSection.getInitialState(), true);
  useWindow.setState({ notice: "" });
  useView.setState({ pose: HOME, orthographic: false, facing: false, aspect: 1.5 });
  openForTest(file);
  const parts = [box, boxForTest("far", [0, 0, 0], [20, 20, 20])];
  const planes: Solids["planes"] = [
    { id: "flat", plane: { at: [0, 0, 30], x: [1, 0, 0], y: [0, 1, 0] } },
  ];
  useServer.setState({
    solids: { name: "test.ecad.json", revision: "1", parts, sketches: [], problems: [], planes },
  });
});

test("it goes to the parts that are selected, where they are now", () => {
  show(part("far"));
  expect(target()).toEqual([510, 10, 10]);
  const { distance, yaw, pitch } = view().pose;
  expect(distance).toBeLessThan(100);
  expect([yaw, pitch]).toEqual([HOME.yaw, HOME.pitch]);

  show(part("box"), part("far"));
  expect(target()).toEqual([260, 50, 25]);
  show({ kind: "rigid_group", part: "", name: "both" });
  expect(target()).toEqual([260, 50, 25]);
});

test.each([0.5, 2])("all of a face is in both kinds of view when their shape is %s", (aspect) => {
  useView.setState({ aspect });
  show({ kind: "face", part: "box", name: "box/s5" });
  expect(target()).toEqual([100, 50, 50]);

  for (const camera of [new PerspectiveCamera(), new OrthographicCamera()]) {
    place(camera, view().pose, aspect);
    for (const x of [0, 200])
      for (const y of [0, 100]) expect(offCenter(camera, [x, y, 50])).toBeLessThan(1);
  }
});

test("something tiny keeps some of the part around it", () => {
  for (const [kind, name] of [
    ["corner", "corner"],
    ["edge", "tiny"],
  ] as const) {
    useView.setState({ pose: HOME });
    show({ kind, part: "box", name });
    const { distance } = view().pose;
    expect(distance).toBeGreaterThan(20);
    expect(distance).toBeLessThan(60);
  }
});

test("with nothing selected it shows everything, and also when that isn't in the view", () => {
  show();
  const everything = view().pose;
  expect(target()).toEqual([260, 50, 25]);
  expect(useWindow.getState().notice).toBe("");

  show(part("far"));
  show(part("empty"));
  expect(view().pose).toEqual(everything);
  expect(useWindow.getState().notice).toMatch(/isn't in the view/);
});

test("a section view counts only for what it leaves", () => {
  const base = { ...ORIGIN_PLANES.YZ!, at: new Vector3(50, 0, 0) };
  const section = { documentId: "d", on: "YZ", base, isGone: false, distance: "0", length: 0 };
  useSection.setState({ section: { ...section, kept: "0", isFlipped: false }, isOn: true });
  show(part("box"));
  expect(target()).toEqual([25, 50, 25]);
  show({ kind: "face", part: "box", name: "box/s5" });
  expect(target()).toEqual([25, 50, 50]);
});

test("a step in the list is where it was drawn, or among everything if it has no size", () => {
  show(step("drawn"));
  expect(target()).toEqual([160, 110, 0]);
  show(step("flat"));
  expect(target()).toEqual([0, 0, 30]);
  expect(view().pose.distance).toBeGreaterThan(500);
});

test("an array of whole parts is where its originals and copies are", () => {
  for (const id of ["row", "grid"]) {
    useView.setState({ pose: HOME });
    show(step(id));
    expect(target()).toEqual([260, 50, 25]);
  }
  expect(useWindow.getState().notice).toBe("");
});

test("in an open sketch it goes to its shapes, and keeps facing it", () => {
  const lies = { plane: ORIGIN_PLANES.XY!, outline: [] };
  const before = { pose: HOME, facing: false };
  const open = { id: "drawn", place: lies, earlier: [], others: [], view: before };
  useSketch.setState({ open });
  useView.setState({ facing: true });

  expect(goTo("c1")).toEqual([300, 200, 0]);
  expect(goTo("l1")).toEqual([20, 0, 0]);
  // A constraint is where the things are that it is about.
  expect(goTo("c1", "h1")).toEqual([160, 110, 0]);
  expect(goTo("p2")).toEqual([40, 0, 0]);
  expect(view().pose.distance).toBeGreaterThan(20);
  expect(view().facing).toBe(true);
  // The parts are where they were drawn while a sketch is open.
  expect(goTo()).toEqual([100, 50, 25]);
  // A part can still be selected in the list.
  useSelection.setState({ selected: [part("far")] });
  expect(goTo()).toEqual([10, 10, 10]);
  expect(goTo("c1")).toEqual([300, 200, 0]);
});
