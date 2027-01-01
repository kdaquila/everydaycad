import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { EcadFile } from "@/format";
import { useHiding } from "@/hiding/state";
import { select, useSelection } from "@/model/selection";
import { switchMove } from "@/move/mode";
import { useMove } from "@/move/state";
import { boxForTest } from "@/section/solidsForTest";
import { useServer } from "@/server/store";
import { openForTest } from "@/state/openForTest";

import { boxBetween, partsIn, touches, useBox } from "./box";
import { BoxView } from "./BoxView";
import { lensOf } from "./lens";
import { HOME, lookFrom } from "./orbit";
import { useBoxSelect } from "./useBoxSelect";
import { usePicking } from "./usePicking";
import { useView } from "./view";

/* Parts seen from the top: a at the left, b right under a lid, and c at the right. */

const ids = ["a", "b", "lid", "c"];
const parts = ids.map((id) => ({ id, name: id }));
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [{ id: "d", name: "D", parts, steps: [], joints: [] }],
};
const solids = [
  boxForTest("a", [-40, -5, 0], [-30, 5, 10]),
  boxForTest("b", [-5, -5, 0], [5, 5, 10]),
  boxForTest("lid", [-6, -6, 10], [6, 6, 12]),
  boxForTest("c", [30, -5, 0], [40, 5, 10]),
];

function View() {
  const ref = useRef<HTMLElement>(null);
  usePicking(ref);
  useBoxSelect(ref);
  return (
    <section ref={ref} aria-label="3D view">
      <BoxView />
    </section>
  );
}
const view = () => screen.getByRole("region", { name: "3D view" });
const nextFrame = () => act(() => new Promise((done) => requestAnimationFrame(() => done(null))));

beforeEach(() => {
  Element.prototype.setPointerCapture = () => {};
  openForTest(file);
  useServer.setState({ solids: { ...useServer.getState().solids!, parts: solids } });
  const pose = lookFrom({ ...HOME, target: new Vector3(), distance: 200 }, 0, 0, 1);
  useView.setState({ pose, orthographic: true, facing: false, aspect: 4 / 3, shading: "simple" });
  render(<View />);
  vi.spyOn(view(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
  select(null);
});
afterEach(() => {
  cleanup();
  useHiding.setState(useHiding.getInitialState(), true);
  useMove.setState(useMove.getInitialState(), true);
});

const over = (x: number, y: number) => {
  const at = new Vector3(x, y, 0).project(lensOf(view()).camera);
  return { clientX: (at.x + 1) * 400, clientY: (1 - at.y) * 300 };
};
type Spot = [x: number, y: number];
async function drag(from: Spot, to: Spot, keys = {}, meanwhile = () => {}) {
  fireEvent.pointerDown(view(), { ...over(...from), ...keys, button: 0, buttons: 1 });
  fireEvent.pointerMove(view(), { ...over(...to), ...keys, buttons: 1 });
  await nextFrame();
  meanwhile();
  fireEvent.pointerUp(view(), { ...over(...to), ...keys, button: 0 });
  fireEvent.click(view(), { ...over(...to), ...keys });
}
const selected = () => useSelection.getState().selected.map(({ kind, part }) => `${kind} ${part}`);

test("a box takes whole parts, also those behind others, but not hidden ones", async () => {
  await drag([-20, 20], [35, -20], {}, () => {
    expect(useBox.getState().parts).toEqual(new Set(["b", "lid"]));
    expect(screen.getByTestId("box").className).not.toContain("dashed");
    expect(selected()).toEqual([]);
  });
  expect(selected()).toEqual(["part b", "part lid"]);
  expect(screen.queryByTestId("box")).toBeNull();

  act(() => useHiding.setState({ hidden: new Set(["lid"]) }));
  await drag([-20, 20], [35, -20]);
  expect(selected()).toEqual(["part b"]);
});

test("from right to left it also takes what it touches, and Shift adds", async () => {
  await drag([35, 20], [-20, -20], {}, () =>
    expect(screen.getByTestId("box").className).toContain("dashed"),
  );
  expect(selected()).toEqual(["part b", "part lid", "part c"]);

  select({ kind: "part", part: "c", name: "" });
  await drag([-45, 20], [-20, -20], { shiftKey: true });
  expect(selected()).toEqual(["part c", "part a"]);

  await drag([-20, 20], [-15, 15]);
  expect(selected()).toEqual([]);
});

test("Esc gives up the box, and leaves what was selected", async () => {
  select({ kind: "part", part: "c", name: "" });
  await drag([-45, 20], [20, -20], {}, () => {
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(useBox.getState().box).toBeUndefined();
  });
  expect(selected()).toEqual(["part c"]);
});

test("a small slip is still a click, and a tool that asks for something gets no box", async () => {
  fireEvent.pointerDown(view(), { clientX: 400, clientY: 300, button: 0, buttons: 1 });
  fireEvent.pointerMove(view(), { clientX: 402, clientY: 300, buttons: 1 });
  await nextFrame();
  expect(useBox.getState().box).toBeUndefined();
  fireEvent.pointerUp(view(), { clientX: 402, clientY: 300, button: 0 });
  fireEvent.click(view(), { clientX: 402, clientY: 300 });
  expect(selected()).toEqual(["face lid"]);

  act(() => switchMove());
  await drag([-20, 20], [35, -20], {}, () => expect(useBox.getState().box).toBeUndefined());
});

test("a box inside a big face touches it, and one beside a slanted side doesn't", () => {
  const box = { left: 10, top: 10, right: 20, bottom: 20, takesTouched: true };
  const big = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 0, y: 100 },
  ];
  expect(touches(box, big)).toBe(true);
  expect(touches({ ...box, left: 60, top: 60, right: 90, bottom: 90 }, big)).toBe(false);
  expect(touches(box, [big[0]!, { x: 100, y: 100 }])).toBe(true);
  expect(touches(box, [big[0]!, { x: 100, y: 20 }])).toBe(false);
});

test("a part that goes on behind the camera is touched, but never inside", () => {
  const pose = lookFrom({ ...HOME, target: new Vector3(), distance: 50 }, 1, 0, 0);
  useView.setState({ pose, orthographic: false });
  const long = [boxForTest("long", [-20, -1, -1], [200, 1, 1])];
  const lens = lensOf(view());
  const all = [
    { x: 0, y: 0 },
    { x: 800, y: 600 },
  ] as const;
  expect(partsIn(boxBetween(all[0], all[1], lens), long, lens)).toEqual([]);
  expect(partsIn(boxBetween(all[1], all[0], lens), long, lens)).toEqual(["long"]);
});
