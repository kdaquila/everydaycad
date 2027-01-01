import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { EcadFile } from "@/format";
import { useHiding } from "@/hiding/state";
import { useSection } from "@/section/state";
import { boxForTest } from "@/section/solidsForTest";
import { useServer } from "@/server/store";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { openForTest } from "@/state/openForTest";

import { lensOf } from "./lens";
import { axes, HOME, lookFrom } from "./orbit";
import { usePivot } from "./pivot";
import { useMouse } from "./useMouse";
import { useView } from "./view";
import { ViewCube } from "./ViewCube";

/* What a drag turns around, with the mouse. From the top, a lid lies on its base. */

const parts = ["base", "lid"].map((id) => ({ id, name: id }));
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [{ id: "d", name: "D", parts, steps: [], joints: [] }],
};
const solids = [
  boxForTest("base", [0, 0, 0], [60, 60, 10]),
  boxForTest("lid", [0, 0, 10], [60, 60, 15]),
];

let isTaken = false;
const taken = () => isTaken;
function View() {
  const ref = useRef<HTMLElement>(null);
  useMouse(ref, taken);
  return <section ref={ref} aria-label="3D view" />;
}
const view = () => screen.getByRole("region", { name: "3D view" });

beforeEach(() => {
  Element.prototype.setPointerCapture = () => {};
  isTaken = false;
  openForTest(file);
  useServer.setState({ solids: { ...useServer.getState().solids!, parts: solids } });
  const pose = lookFrom({ ...HOME, target: new Vector3(0, 0, 40) }, 0, 0, 1);
  useView.setState({ pose, orthographic: true, facing: false, aspect: 4 / 3, shading: "simple" });
  render(
    <>
      <View />
      <ViewCube />
    </>,
  );
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
});
afterEach(() => {
  cleanup();
  useHiding.setState(useHiding.getInitialState(), true);
  useSection.setState(useSection.getInitialState(), true);
});

/** Where a place is, in pixels. */
function pixelOf(at: Vector3) {
  const { x, y } = at.clone().project(lensOf(view()).camera);
  return { clientX: (x + 1) * 400, clientY: (1 - y) * 300 };
}
const pivot = () => usePivot.getState().at;
/** Presses the middle button at a pixel and drags, without letting go. */
function drag(on: HTMLElement, from: { clientX: number; clientY: number }, more = {}) {
  fireEvent.pointerDown(on, { ...from, button: 1, buttons: 4, ...more });
  const to = { clientX: from.clientX + 40, clientY: from.clientY - 30 };
  fireEvent.pointerMove(on, { ...to, buttons: 4, ...more });
}
const offFrom = (x: number, y: number, z: number) => pivot()?.distanceTo(new Vector3(x, y, z));

test("a drag turns around what it was pressed on, until it is let go", () => {
  const from = pixelOf(new Vector3(50, 40, 15));
  drag(view(), from);

  expect(offFrom(50, 40, 15)).toBeCloseTo(0, 3);
  const now = pixelOf(new Vector3(50, 40, 15));
  expect(now.clientX).toBeCloseTo(from.clientX, 3);
  expect(now.clientY).toBeCloseTo(from.clientY, 3);

  fireEvent.pointerUp(view(), {});
  expect(pivot()).toBeUndefined();
});

test("it takes what is seen: not a hidden part, and not what is cut away", () => {
  const from = pixelOf(new Vector3(50, 40, 15));
  useHiding.setState({ hidden: new Set(["lid"]) });
  drag(view(), from);
  expect(offFrom(50, 40, 10)).toBeCloseTo(0, 3);
  fireEvent.pointerUp(view(), {});

  useHiding.setState({ hidden: new Set() });
  useView.setState({ pose: lookFrom(HOME, 0, 0, 1) });
  const base = { ...ORIGIN_PLANES.XY! };
  const section = {
    documentId: "d",
    on: "XY",
    base,
    isGone: false,
    distance: "4",
    kept: "4",
    length: 4,
  };
  useSection.setState({ section: { ...section, isFlipped: false }, isOn: true });
  drag(view(), pixelOf(new Vector3(50, 40, 4)));
  expect(offFrom(50, 40, 4)).toBeCloseTo(0, 3);
});

test("beside the parts, and on the view cube, it is the middle", () => {
  drag(view(), { clientX: 5, clientY: 5 });
  expect(pivot()).toEqual(new Vector3(0, 0, 40));
  fireEvent.pointerUp(view(), {});

  const cube = screen.getByRole("region", { name: "View cube" });
  drag(cube, pixelOf(new Vector3(50, 40, 15)));
  expect(pivot()?.distanceTo(new Vector3(0, 0, 40))).toBeCloseTo(0);
  fireEvent.pointerUp(cube, {});
  expect(pivot()).toBeUndefined();
});

test("sliding, a click and a drag for something else have none", () => {
  const from = pixelOf(new Vector3(50, 40, 15));
  const { pose } = useView.getState();
  drag(view(), from, { shiftKey: true });
  expect(pivot()).toBeUndefined();
  expect(axes(useView.getState().pose)).toEqual(axes(pose));
  fireEvent.pointerUp(view(), {});

  fireEvent.pointerDown(view(), { ...from, button: 1, buttons: 4 });
  expect(pivot()).toBeUndefined();
  fireEvent.pointerUp(view(), {});

  isTaken = true;
  drag(view(), from);
  expect(pivot()).toBeUndefined();
});

const left = { button: 0, buttons: 1 };
const right = { button: 2, buttons: 2 };
test.each([
  ["the left button", left, "nothing"],
  ["Shift and the left button", { ...left, shiftKey: true }, "nothing"],
  ["Alt and the left button", { ...left, altKey: true }, "turns"],
  ["Alt+Shift and the left button", { ...left, altKey: true, shiftKey: true }, "slides"],
  ["the middle button", {}, "turns"],
  ["Shift and the middle button", { shiftKey: true }, "slides"],
  ["the right button", right, "slides"],
])("a drag with %s: %s %s", (_, press, does) => {
  Object.defineProperty(view(), "clientHeight", { value: 600 });
  const { pose } = useView.getState();
  drag(view(), pixelOf(new Vector3(50, 40, 15)), press);
  const now = useView.getState().pose;
  expect(now.yaw !== pose.yaw).toBe(does === "turns");
  expect(now.target.equals(pose.target)).toBe(does === "nothing");
});

const letGoOfAlt = () => fireEvent.keyUp(document.body, { key: "Alt", code: "AltLeft" });
test("letting go of Alt after a drag doesn't open the menu of the browser, but by itself it does", () => {
  expect(letGoOfAlt()).toBe(true);
  drag(view(), { clientX: 5, clientY: 5 }, { ...left, altKey: true });
  fireEvent.pointerUp(view(), {});
  expect(letGoOfAlt()).toBe(false);
  expect(letGoOfAlt()).toBe(true);
});

const menu = () => fireEvent.contextMenu(document.body, { button: 2 });
test("a right drag that ends over something else opens no menu there, but a right click does", () => {
  drag(view(), { clientX: 5, clientY: 5 }, right);
  fireEvent.pointerUp(view(), {});
  expect(menu()).toBe(false);
  fireEvent.pointerDown(document.body, right);
  expect(menu()).toBe(true);
});
