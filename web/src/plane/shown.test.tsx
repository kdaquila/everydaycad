import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { Sketch, Step } from "@/format";
import { showAll, switchHidden } from "@/hiding/mode";
import { pointAt } from "@/hiding/pointed";
import { useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import type { PlaneSquare } from "@/sketch/originPlanes";
import { planeOf } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { newFile } from "@/state/edits";
import { openForTest } from "@/state/openForTest";
import { useView } from "@/view/view";

import { PlaneView } from "./PlaneView";

vi.mock("@/sketch/Planes", () => ({
  AXIS_COLORS: [],
  Planes: () => null,
  Square: ({ square, look }: { square: PlaneSquare; look: string }) => (
    <output>{`${square.on} ${look}`}</output>
  ),
}));

const plane = (id: string, part?: string): Step => ({
  id,
  name: id,
  kind: "plane",
  part,
  place: { kind: "lean", on: "XY", offset: 30 },
});
const sketchOn = (id: string, on: string, part?: string): Sketch => ({
  id,
  name: id,
  kind: "sketch",
  part,
  on: `${on}/plane`,
  points: [],
  shapes: [],
  constraints: [],
  dimensions: [],
});
const at: [number, number, number] = [0, 0, 30];
const shapeOf = (id: string) => ({
  id,
  plane: { at, x: [1, 0, 0] as typeof at, y: [0, 1, 0] as typeof at },
});

const place = { plane: planeOf(shapeOf("top").plane), outline: [] };
const view = { pose: useView.getState().pose, facing: false };

beforeEach(() => {
  useSelection.setState({ selected: [], hovered: null });
  useSketch.setState(useSketch.getInitialState(), true);
  const { documents, ...rest } = newFile("Document 1");
  const steps = [
    plane("loose"),
    plane("top"),
    sketchOn("empty", "top"),
    plane("inside", "plate"),
    plane("used", "plate"),
    sketchOn("drawn", "used", "plate"),
  ];
  const parts = [{ id: "plate", name: "Plate" }];
  openForTest({ ...rest, documents: [{ ...documents[0]!, parts, steps }] });
  useServer.setState({
    solids: {
      name: "test.ecad.json",
      revision: "",
      parts: [],
      sketches: [],
      planes: ["loose", "top", "inside", "used"].map(shapeOf),
      problems: [],
    },
  });
  render(<PlaneView />);
});
afterEach(cleanup);

const shown = () => screen.queryAllByRole("status").map(({ textContent }) => textContent);

test("a plane that is in no part still shows with a sketch on it", () => {
  expect(shown()).toEqual(["loose/plane faint", "top/plane faint", "inside/plane faint"]);
  // One inside a part shows again while it is selected.
  act(() => useSelection.setState({ selected: [{ kind: "step", part: "plate", name: "used" }] }));
  expect(shown()).toContain("used/plane selected");
  act(() => useSelection.setState({ selected: [] }));
  act(() => pointAt({ kind: "step", part: "plate", name: "used" }));
  expect(shown()).toContain("used/plane aimed");
  act(() => pointAt(undefined));
  // And by its eye, as others can be hidden by theirs.
  act(() => switchHidden([{ kind: "step", part: "plate", name: "used" }]));
  act(() => switchHidden([{ kind: "step", part: "", name: "loose" }]));
  expect(shown()).toEqual(["top/plane faint", "inside/plane faint", "used/plane faint"]);
  act(showAll);
});

test("while a sketch is open, no plane shows", () => {
  act(() => useSketch.setState({ open: { id: "empty", place, view } }));
  expect(shown()).toEqual([]);
});
