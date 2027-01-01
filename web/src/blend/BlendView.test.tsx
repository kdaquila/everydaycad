import { createRoot, extend } from "@react-three/fiber";
import { act } from "@testing-library/react";
import { BufferGeometry, Mesh, MeshBasicMaterial, type Scene } from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import type { EcadFile, Fillet, Step } from "@/format";
import { usePreview } from "@/model/preview";
import { hover } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { Problem } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { openForTest } from "@/state/openForTest";
import { useView } from "@/view/view";

import { BlendView } from "./BlendView";
import { light } from "./lit";
import { chooseEdge, editBlend, startBlend } from "./mode";
import { useBlend } from "./state";

extend({ BufferGeometry, Mesh, MeshBasicMaterial });
const renderer = {
  render() {},
  setSize() {},
  setPixelRatio() {},
  xr: { addEventListener() {}, removeEventListener() {} },
  shadowMap: {},
};

const TOP = "plate/l1 & plate/top";
const BOTTOM = "plate/l1 & plate/bottom";
const rim: Fillet = {
  id: "rim",
  name: "Rim",
  kind: "fillet",
  part: "plate",
  groups: [{ edges: [TOP, BOTTOM], radius: 1 }],
};
const fileWith = (...steps: Step[]): EcadFile => ({
  version: 2,
  variables: [],
  documents: [{ id: "d", name: "D", parts: [{ id: "plate", name: "Plate" }], steps, joints: [] }],
});

/** The part from before the step, and with it. Its edges are gone then, and it has other triangles. */
const before = solidForTest("plate");
const after = { ...solidForTest("plate"), key: "after", edges: [] };
const solidsWith = (solid = before, problems: Problem[] = []): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: [solid],
  sketches: [],
  problems,
});

let root: ReturnType<typeof createRoot>;
let scene: Scene;
let problems: Problem[];

/** Each line by how high it is: its color, and whether it shows through what is in front of it. */
function lines() {
  const found: Record<number, [color: string, showsThrough: boolean]> = {};
  scene.traverse((each) => {
    if (!(each instanceof Line2)) return;
    const height = each.geometry.getAttribute("instanceStart").getZ(0);
    found[height] = [`#${each.material.color.getHexString()}`, !each.material.depthTest];
  });
  return found;
}
/** The points of what can be in front of the lines. */
const covers = () => {
  const found: unknown[] = [];
  scene.traverse((each) => {
    const points =
      each instanceof Mesh && !(each instanceof Line2) && each.geometry.getAttribute("position");
    if (points) found.push(points.array);
  });
  return found;
};
/** The same, as the numbers of the points of each triangle. */
const triangles = () => {
  const found: number[][] = [];
  scene.traverse((each) => {
    const index = each instanceof Mesh && !(each instanceof Line2) && each.geometry.index;
    if (index) found.push([...index.array]);
  });
  return found;
};
const showsThrough = () =>
  Object.fromEntries(Object.entries(lines()).map(([height, [, through]]) => [height, through]));
const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));

async function open(file: EcadFile) {
  openForTest(file);
  useServer.setState({
    solids: solidsWith(file.documents[0]!.steps.length ? after : before),
    showPreview: (asked) =>
      Promise.resolve(
        asked.documents[0]!.steps.length ? solidsWith(after, problems) : solidsWith(before),
      ),
  });
  root = createRoot(document.createElement("canvas"));
  await root.configure({ gl: () => renderer, frameloop: "never" });
  await act(async () => {
    scene = root.render(<BlendView />).getState().scene;
  });
}
async function openRim() {
  await open(fileWith(rim));
  await act(async () => editBlend("rim"));
  await settle();
  await settle();
}

const { style } = document.documentElement;
beforeEach(() => {
  style.setProperty("--color-error", "#ff0000");
  style.setProperty("--color-selected", "#00ff00");
  useBlend.setState(useBlend.getInitialState(), true);
  useView.setState(useView.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  problems = [];
});
afterEach(async () => {
  style.cssText = "";
  await act(async () => root.unmount());
});

test("picked edges hide behind the part as it was before a step that is there already", async () => {
  await openRim();
  expect(usePreview.getState().preview?.solids.parts[0]).toBe(after);
  expect(showsThrough()).toEqual({ 0: false, 10: false });
  // What the view has by now would hide the line of an inner corner.
  expect(covers()).toEqual([before.positions]);
  expect(covers()[0]).toBe(before.positions);
});

test("what a later step adds to the part is in front of them too", async () => {
  const boss: Step = {
    id: "boss",
    name: "Boss",
    kind: "extrude",
    part: "plate",
    operation: "add",
    sketch: "outline",
    extent: { kind: "distance", distance: 10 },
  };
  after.faces = before.faces.map((face, at) =>
    at === 1 ? { ...face, names: ["boss/top"] } : face,
  );
  await open(fileWith(rim, boss));
  await act(async () => editBlend("rim"));
  await settle();
  await settle();
  after.faces = before.faces;
  expect(covers()).toHaveLength(2);
  expect(triangles()).toEqual([[...before.triangles], [4, 5, 6, 4, 6, 7]]);
});

test("the same for a new step", async () => {
  await open(fileWith());
  await act(async () => startBlend());
  expect(covers()).toEqual([]);
  await act(async () => chooseEdge({ kind: "edge", part: "plate", name: TOP }));
  await settle();
  expect(showsThrough()).toEqual({ 10: false });
  expect(covers()).toHaveLength(1);
  expect(covers()[0]).toBe(before.positions);
});

test("one shows through from its row", async () => {
  await openRim();
  await act(async () => hover({ kind: "edge", part: "plate", name: BOTTOM }));
  expect(showsThrough()).toEqual({ 0: true, 10: false });
  await act(async () => hover(null));
  expect(showsThrough()).toEqual({ 0: false, 10: false });
});

test("all of a group show through from its row", async () => {
  await openRim();
  const putOut = await act(async () => light([TOP, BOTTOM]));
  expect(showsThrough()).toEqual({ 0: true, 10: true });
  await act(async () => putOut());
  expect(showsThrough()).toEqual({ 0: false, 10: false });
});

test("one that fails shows through, and is red", async () => {
  problems = [
    { where: "documents/d/steps/rim/groups/item 1/edges/item 2", message: "Smooth already" },
  ];
  await openRim();
  expect(lines()).toEqual({ 0: ["#ff0000", true], 10: ["#00ff00", false] });
});

test("all of them show through a part that is see-through", async () => {
  await openRim();
  await act(async () => useView.setState({ transparency: 0.1 }));
  expect(showsThrough()).toEqual({ 0: true, 10: true });
  expect(covers()).toEqual([]);
});
