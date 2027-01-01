import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef } from "react";
import { PerspectiveCamera, Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { startExtrude } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import type { EcadFile, Position, Sketch, Step } from "@/format";
import { useHiding } from "@/hiding/state";
import { RowMenu } from "@/list/RowMenu";
import { ThingMenu } from "@/list/ThingMenu";
import { useList } from "@/list/state";
import { useLastClick } from "@/model/lastClick";
import { select, useSelection } from "@/model/selection";
import { startPickAgain } from "@/model/pickAgain";
import { usePickAgain } from "@/model/again";
import { boxForTest } from "@/section/solidsForTest";
import type { SketchShape } from "@/server/messages";
import { useServer } from "@/server/store";
import { loosePoints, sketchUnder } from "@/sketch/pickClosed";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { line, sketchForTest } from "@/sketch/tools/editing/sketchForTest";
import { openForTest } from "@/state/openForTest";

import { lensOf } from "./lens";
import { HOME, lookFrom } from "./orbit";
import { flatScreenOf } from "./pick";
import { useBoxSelect } from "./useBoxSelect";
import { usePicking } from "./usePicking";
import { useView } from "./view";

/* A plate seen from the top, 10 mm high, with sketches on it, under it and beside it. */

const named = (id: string, sketch: Sketch): Sketch => ({ ...sketch, id, name: id });
const circle = (id: string, at: Position, radius: number, more: Partial<Sketch> = {}) =>
  named(id, sketchForTest({ p1: at }, [{ id: "o1", kind: "circle", center: "p1", radius }], more));
const straight = (id: string, from: Position, to: Position, more: Partial<Sketch> = {}) =>
  named(id, sketchForTest({ p1: from, p2: to }, [line("l1", "p1", "p2")], more));

const steps: Step[] = [
  // Under the plate, but drawn over it.
  circle("ring", [0, 0], 10),
  // Along an edge of the plate.
  straight("side", [20, -15], [20, 15]),
  named("dot", sketchForTest({ p1: [40, 0] }, [])),
  // These two look like one from the top.
  straight("low", [-15, 17], [15, 17]),
  straight("high", [-15, 17], [15, 17], { on: "plate/top" }),
  circle("used", [60, 0], 5),
  {
    id: "push",
    name: "push",
    kind: "extrude",
    part: "plate",
    operation: "new",
    sketch: "used",
    extent: { kind: "distance", distance: 10 },
  },
];
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [{ id: "d", name: "D", parts: [{ id: "plate", name: "Plate" }], steps, joints: [] }],
};
const plate = {
  ...boxForTest("plate", [-20, -20, 0], [20, 20, 10]),
  edges: [
    {
      name: "plate/right",
      names: ["plate/right"],
      line: new Float32Array([20, -20, 10, 20, 20, 10]),
      points: 2,
      faces: [],
      beside: [],
      length: 40,
      closed: false,
    },
  ],
};

function View() {
  const ref = useRef<HTMLElement>(null);
  usePicking(ref);
  useBoxSelect(ref);
  return <section ref={ref} aria-label="3D view" />;
}
const view = () => screen.getByRole("region", { name: "3D view" });
const nextFrame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
const lookFromSide = (z: 1 | -1) => {
  const pose = lookFrom({ ...HOME, target: new Vector3(), distance: 200 }, 0, 0, z);
  useView.setState({ pose, orthographic: true, facing: false, aspect: 4 / 3, shading: "simple" });
};

beforeEach(() => {
  Element.prototype.setPointerCapture = () => {};
  useSketch.setState(useSketch.getInitialState(), true);
  useHiding.setState(useHiding.getInitialState(), true);
  useList.setState(useList.getInitialState(), true);
  useExtrude.setState(useExtrude.getInitialState(), true);
  useLastClick.setState(useLastClick.getInitialState(), true);
  usePickAgain.setState(usePickAgain.getInitialState(), true);
  openForTest(file);
  const shape: SketchShape = {
    id: "high",
    plane: { at: [0, 0, 10], x: [1, 0, 0], y: [0, 1, 0] },
    outline: [],
    points: {},
    radii: {},
    outside: {},
    areas: [],
  };
  useServer.setState({
    solids: { ...useServer.getState().solids!, parts: [plate], sketches: [shape] },
  });
  lookFromSide(1);
  render(
    <>
      <View />
      <RowMenu list="outline" />
    </>,
  );
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  select(null);
});
afterEach(cleanup);

type Spot = [x: number, y: number];
const over = ([x, y]: Spot) => {
  const at = new Vector3(x, y, 0).project(lensOf(view()).camera);
  return { clientX: (at.x + 1) * 400, clientY: (1 - at.y) * 300 };
};
const click = (at: Spot, keys = {}) => fireEvent.click(view(), { ...over(at), detail: 1, ...keys });
const doubleClick = (at: Spot) => {
  click(at);
  click(at, { detail: 2 });
  fireEvent.doubleClick(view(), { ...over(at), detail: 2 });
};
const hoverAt = async (at: Spot) => {
  fireEvent.pointerMove(view(), { ...over(at), buttons: 0 });
  await nextFrame();
  return useSelection.getState().hovered;
};
const selected = () => useSelection.getState().selected.map(({ kind, name }) => `${kind} ${name}`);
const step = (name: string) => ({ kind: "step", part: "", name });
const under = (at: Spot) => {
  const { clientX, clientY } = over(at);
  return sketchUnder(lensOf(view()), clientX, clientY)?.id;
};

test("a sketch lights up by its line, and a click selects all of it, as in the Outline", async () => {
  expect(await hoverAt([10, 0])).toEqual(step("ring"));
  click([10, 0]);
  expect(useSelection.getState().selected).toEqual([step("ring")]);
  expect(useList.getState().cursor).toBe("step ring");
});

test("inside a sketch and beside it, a click is for what is behind", async () => {
  expect((await hoverAt([0, 0]))?.kind).toBe("face");
  click([5, 0]);
  expect(selected()).toEqual(["face plate/s5"]);
  expect(useLastClick.getState().clicked).toBeDefined();
  // A sketch leaves that alone, as its row does.
  click([10, 0]);
  expect(useLastClick.getState().clicked).toBeDefined();
  click([70, 50]);
  expect(selected()).toEqual([]);
});

test("Shift adds a sketch, and takes it out again", () => {
  click([5, 0]);
  click([10, 0], { shiftKey: true });
  click([40, 0], { shiftKey: true });
  expect(selected()).toEqual(["face plate/s5", "step ring", "step dot"]);
  click([10, 0], { shiftKey: true });
  expect(selected()).toEqual(["face plate/s5", "step dot"]);
});

test("a line wins over an edge of a part, and of two that look like one, the front one does", () => {
  click([20, 0]);
  expect(selected()).toEqual(["step side"]);
  click([20, 18]);
  expect(selected()).toEqual(["edge plate/right"]);
  expect(under([0, 17])).toBe("high");
  lookFromSide(-1);
  expect(under([0, 17])).toBe("low");
});

test("only sketches that show can be picked", async () => {
  expect(under([65, 0])).toBeUndefined();
  act(() => select({ kind: "step", part: "", name: "used" }));
  expect(await hoverAt([65, 0])).toEqual(step("used"));
  // Once it isn't selected any more, it is gone from under the mouse.
  act(() => select(null));
  await nextFrame();
  expect(useSelection.getState().hovered).toBeNull();
  act(() => useHiding.setState({ eyes: new Map([["d/ring", "hidden"]]) }));
  expect(under([10, 0])).toBeUndefined();
});

test("a double click opens the sketch, and on a part it still selects all of that", () => {
  doubleClick([5, 0]);
  expect(selected()).toEqual(["part "]);
  doubleClick([10, 0]);
  expect(useSketch.getState().open?.id).toBe("ring");
});

test("a double click opens a sketch that its first click hides", () => {
  act(() => select({ kind: "step", part: "", name: "used" }));
  click([65, 0], { shiftKey: true });
  expect(under([65, 0])).toBeUndefined();
  fireEvent.doubleClick(view(), { ...over([65, 0]), detail: 2 });
  expect(useSketch.getState().open?.id).toBe("used");
});

test("a double click never opens a sketch from an earlier click", () => {
  click([10, 0]);
  // The first press of the double click slipped, so it was no click on anything.
  fireEvent.pointerDown(view(), { ...over([0, 0]), button: 0, buttons: 1 });
  fireEvent.pointerMove(view(), { ...over([5, 0]), buttons: 1 });
  fireEvent.pointerUp(view(), { ...over([5, 0]), button: 0 });
  click([5, 0]);
  fireEvent.pointerDown(view(), { ...over([5, 0]), button: 0, buttons: 1 });
  fireEvent.pointerUp(view(), { ...over([5, 0]), button: 0 });
  click([5, 0], { detail: 2 });
  fireEvent.doubleClick(view(), { ...over([5, 0]), detail: 2 });
  expect(useSketch.getState().open).toBeUndefined();
  expect(selected()).toEqual(["part "]);
});

test("a right click opens the menu of its row, and keeps what else is selected with it", () => {
  fireEvent.contextMenu(view(), over([5, 0]));
  expect(screen.queryByRole("menu")).toBeNull();
  click([10, 0]);
  click([40, 0], { shiftKey: true });
  fireEvent.contextMenu(view(), over([10, 0]));
  expect(selected()).toEqual(["step ring", "step dot"]);
  expect(screen.getByRole("menuitem", { name: /^Edit/ })).toBeTruthy();
  act(() => useList.setState({ menu: undefined }));
  fireEvent.contextMenu(view(), over([20, 0]));
  expect(selected()).toEqual(["step side"]);
});

const menu = () => screen.queryByRole("menu");

test("the menu key opens the menu of the face that is selected", () => {
  render(<ThingMenu />);
  fireEvent.contextMenu(document.body, { button: 0 });
  expect(menu()).toBeNull(); // Nothing is selected.

  act(() => select({ kind: "face", part: "plate", name: "plate/top" }));
  fireEvent.contextMenu(document.body, { button: 2 });
  expect(menu()).toBeNull(); // That is the mouse, beside the view.
  fireEvent.contextMenu(document.body, { button: 0 });
  expect(screen.getByText(/^Face of /)).toBeDefined();
  expect(within(menu()!).getByRole("menuitem", { name: /^Material/ })).toBeDefined();
});

test("a tool, a lost face and a box go on as they were", async () => {
  fireEvent.pointerDown(view(), { ...over([-30, 30]), button: 0, buttons: 1 });
  fireEvent.pointerMove(view(), { ...over([50, -30]), buttons: 1 });
  await nextFrame();
  fireEvent.pointerUp(view(), { ...over([50, -30]), button: 0 });
  expect(selected()).toEqual(["part "]);

  act(() => startPickAgain("documents/d/steps/high/on"));
  expect((await hoverAt([10, 0]))?.kind).not.toBe("step");
  act(() => usePickAgain.setState(usePickAgain.getInitialState(), true));

  act(() => select(null));
  act(() => startExtrude());
  expect(useExtrude.getState().draft).toBeDefined();
  click([10, 0]);
  fireEvent.contextMenu(view(), over([10, 0]));
  expect(selected()).toEqual([]);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("the middle of a circle or a polygon is no point of its own", () => {
  const places: Record<string, Position> = {
    a: [0, 0],
    b: [9, 0],
    c: [0, 9],
    m: [3, 3],
    x: [5, 5],
  };
  const sides = [line("l1", "a", "b"), line("l2", "b", "c"), line("l3", "c", "a")];
  const polygon = { id: "k1", kind: "polygon", items: ["l1", "l2", "l3"], center: "m" } as const;
  expect(
    loosePoints(
      sketchForTest(places, sides, { constraints: [{ ...polygon, items: [...polygon.items] }] }),
    ),
  ).toEqual(["x"]);
  expect(loosePoints(circle("o", [0, 0], 5))).toEqual([]);
});

test("a line that goes on behind the camera is only found where it is seen", () => {
  const camera = new PerspectiveCamera(50, 4 / 3, 1, 1000);
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 100, 10);
  camera.updateMatrixWorld();
  const { offLine, offPoint } = flatScreenOf(
    { camera, width: 800, height: 600 },
    ORIGIN_PLANES.XY!,
  );
  // Straight ahead on the floor, from behind the camera to far away: the lower half of the middle.
  const ends = [
    [0, -50],
    [0, 500],
  ] as const satisfies Position[];
  expect(offLine(400, 500, [...ends[0]], [...ends[1]], 5)?.off).toBeCloseTo(0);
  expect(offLine(400, 500, [...ends[1]], [...ends[0]], 5)?.off).toBeCloseTo(0);
  expect(offLine(400, 100, [...ends[0]], [...ends[1]], 5)).toBeUndefined();
  expect(offPoint(400, 100, [0, -50], 500)).toBeUndefined();
});
