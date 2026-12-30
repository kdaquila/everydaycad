import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Sketch } from "@/format";
import { shownParts } from "@/model/open";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { placeOf, useShownBuilt } from "@/sketch/built";
import { openFile, setMaterial, undo } from "@/state/file";
import { lookOf } from "@/state/materials";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { choose, finishExtrude, whyNotDone } from "./mode";
import { useExtrude } from "./state";

/* What else happens while an extrude is shown that isn't saved or built yet. */

const circle = (id: string, on: string): Sketch => ({
  id,
  name: id,
  kind: "sketch",
  on,
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
});
const loose = circle("loose", "plate/top");
const file: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [{ id: "plate", name: "Plate" }],
      joints: [],
      steps: [
        circle("drawn", "XY"),
        {
          id: "plate",
          name: "Push",
          kind: "extrude",
          part: "plate",
          operation: "new",
          sketch: "drawn",
          extent: { kind: "distance", distance: 10 },
        },
        loose,
        circle("other", "XZ"),
      ],
    },
  ],
};
const solidsWith = (parts: string[], top = 10): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: parts.map((id) => solidForTest(id)),
  problems: [],
  sketches: ["drawn", "loose", "other"].map((id) => ({
    id,
    plane: { at: [0, 0, id === "loose" ? top : 0], x: [1, 0, 0], y: [0, 1, 0] },
    outline: [],
    points: {},
    radii: {},
    outside: {},
    areas: [{ around: ["o1"], size: 100, outlines: [], is_in_whole: true }],
  })),
});

let asked: number;
beforeEach(() => {
  asked = 0;
  useWindow.setState(startingWindow(1366));
  openForTest(file);
  const showPreview = () => {
    asked += 1;
    return Promise.resolve(solidsWith(["plate", "part-1"], 30));
  };
  useServer.setState({ solids: solidsWith(["plate"]), showPreview });
  render(<App />);
});
afterEach(() => {
  act(() => useExtrude.setState({ draft: undefined }));
  cleanup();
});

const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const ids = () => shownParts().map(({ solid }) => solid.id);
const lookOn = (id: string) => shownParts().find(({ solid }) => solid.id === id)?.look;
async function start() {
  act(() => select({ kind: "step", part: "", name: "loose" }));
  act(() => runCommand(commandOf("extrude")));
  act(() => choose({ operation: "new" }));
  await settle();
  expect(ids()).toEqual(["plate", "part-1"]);
}

test("a material for another part leaves the preview and OK alone", async () => {
  await start();
  const before = asked;
  act(() => setMaterial(["plate"], "brass"));
  await settle();
  expect(ids()).toEqual(["plate", "part-1"]);
  expect(lookOn("plate")).toEqual(lookOf(openFile(), "brass"));
  expect(whyNotDone(useExtrude.getState().draft!)).toBeUndefined();
  expect(asked).toBe(before);

  // The preview is from before the material, and still stays until what was saved is built.
  act(() => finishExtrude());
  expect(ids()).toEqual(["plate", "part-1"]);
  expect(openFile()!.documents[0]!.parts[0]!.material).toBe("brass");
});

test("a part that was only just made can get a material before it is built", async () => {
  await start();
  act(() => finishExtrude());
  act(() => setMaterial(["part-1"], "brass"));
  expect(ids()).toEqual(["plate", "part-1"]);
  expect(lookOn("part-1")).toEqual(lookOf(openFile(), "brass"));
  act(() => void undo());
  expect(ids()).toEqual(["plate", "part-1"]);
  act(() => void undo()); // Now the extrude is gone.
  expect(ids()).toEqual(["plate"]);
});

test("what lies on a previewed part moves along with it", async () => {
  await start();
  const { result } = renderHook(useShownBuilt);
  expect(placeOf(loose)?.plane.at.z).toBe(10);
  expect(placeOf(loose, result.current)?.plane.at.z).toBe(30);
});

const tool = (name: RegExp) => screen.getAllByRole("button", { name })[0]!;

test("the tools show at once that Extrude is open, without a sketch as well", async () => {
  expect(tool(/^New sketch/).getAttribute("aria-disabled")).not.toBe("true");
  act(() => useSelection.setState({ selected: [] }));
  await act(async () => void fireEvent.click(tool(/^Extrude/)));
  expect(useExtrude.getState().draft?.sketch).toBeUndefined();
  expect(tool(/^Extrude/).getAttribute("aria-pressed")).toBe("true");
  expect(tool(/^New sketch/).getAttribute("aria-disabled")).toBe("true");
});
