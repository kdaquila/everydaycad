import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Extrude, Sketch, Step } from "@/format";
import { describe } from "@/model/names";
import { useShownParts } from "@/model/open";
import { usePreview } from "@/model/preview";
import { select, useSelection } from "@/model/selection";
import { solidForTest } from "@/model/solidForTest";
import { hiddenTwins } from "@/model/twins";
import { placingOf } from "@/move/placing";
import type { Problem, SketchPlane } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { editSketch } from "@/sketch/mode";
import { useSketch } from "@/sketch/state";
import { currentDocument, undo } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";

import { chooseAcross, chooseWhat, editMirror } from "./mode";
import { isMirroring, useMirroring } from "./state";

const outline: Sketch = {
  id: "outline",
  name: "Outline",
  kind: "sketch",
  on: "XY",
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
};
const push = (id: string, part: string, operation: Extrude["operation"]): Extrude => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  kind: "extrude",
  part,
  operation,
  sketch: "outline",
  extent: { kind: "distance", distance: 10 },
});
const base: EcadFile = {
  version: 2,
  variables: [],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "plate", name: "Plate", place: { moved: [0, 0, 5] } },
        { id: "bolt", name: "Bolt" },
      ],
      steps: [
        outline,
        push("plate", "plate", "new"),
        push("peg", "plate", "add"),
        push("hole", "plate", "cut"),
        {
          id: "soft",
          name: "Soft",
          kind: "fillet",
          part: "plate",
          groups: [{ edges: ["plate/l1 & plate/top"], radius: 1 }],
        },
        { id: "wall", name: "Wall", kind: "plane", place: { kind: "lean", on: "XY", offset: 5 } },
        push("bolt", "bolt", "new"),
      ],
      joints: [],
    },
  ],
};
const withSteps = (...steps: Step[]): EcadFile => ({
  ...base,
  documents: base.documents.map((each) => ({
    ...each,
    parts: steps.some(({ kind }) => kind === "insert")
      ? [...each.parts, { id: "left", name: "Left" }]
      : each.parts,
    steps: [...each.steps, ...steps],
  })),
});
const left: Step = {
  id: "left",
  name: "Left",
  kind: "insert",
  part: "left",
  original: "plate",
  across: "YZ",
};

const flip: Step = { id: "flip", name: "Flip", kind: "mirror", part: "plate", across: "YZ" };

let looked: EcadFile[];
let problems: Problem[];

function plate(id: string) {
  const solid = solidForTest(id);
  const [top, ...others] = solid.faces;
  const plane: SketchPlane = { at: [5, 5, 10], x: [1, 0, 0], y: [0, 1, 0] };
  return { ...solid, faces: [{ ...top!, plane }, ...others] };
}
const solids = (parts = ["plate", "bolt"]): Solids => ({
  name: "test.ecad.json",
  revision: crypto.randomUUID(),
  parts: parts.map(plate),
  sketches: [],
  planes: [{ id: "wall", plane: { at: [0, 0, 5], x: [1, 0, 0], y: [0, 1, 0] } }],
  problems,
});

const panel = (name = "Mirror") => screen.queryByRole("form", { name });
const steps = () => currentDocument()!.steps;
const last = () => steps().at(-1);
const notice = () => useWindow.getState().notice;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const does = (what: () => void) => act(async () => what());
const click = (name: string | RegExp) => does(() => fireEvent.click(button(name)));
const start = () => does(() => runCommand(commandOf("mirror")));
const draft = () => useMirroring.getState().draft;
const step = (name: string) => ({ kind: "step", part: "plate", name }) as const;

beforeEach(() => {
  [looked, problems] = [[], []];
  useMirroring.setState(useMirroring.getInitialState(), true);
  useSketch.setState(useSketch.getInitialState(), true);
  usePreview.setState({ preview: undefined });
  useSelection.setState({ selected: [] });
  useWindow.setState(startingWindow(1366));
  openForTest(base);
  useServer.setState({
    connection: "connected",
    solids: solids(),
    showPreview: async (file) => {
      looked.push(file);
      return solids(file.documents[0]!.parts.map(({ id }) => id));
    },
  });
  render(<App />);
});
afterEach(cleanup);

test("a selected part gets its other half, shown first, and it is one step to undo", async () => {
  act(() => select({ kind: "part", part: "plate", name: "" }));
  await start();
  expect(panel()).not.toBeNull();
  expect(button("Join").ariaPressed).toBe("true");
  expect(draft()?.picking).toBe("across");
  expect(steps()).toHaveLength(7);
  await click("YZ plane");
  expect(steps()).toHaveLength(8);
  expect(looked.at(-1)?.documents[0]?.steps.at(-1)).toMatchObject({ kind: "mirror" });

  await click("Close");
  expect(panel()).toBeNull();
  const made = { id: "mirror-1", name: "Mirror 1", kind: "mirror", part: "plate", across: "YZ" };
  expect(last()).toEqual(made);
  act(() => void undo());
  expect(steps()).toHaveLength(7);
});

test("a selected flat face is what its part is mirrored across", async () => {
  act(() => select({ kind: "face", part: "plate", name: "plate/top" }));
  await start();
  expect(draft()).toMatchObject({ of: "parts", part: "plate", across: "plate/top" });
  await click("New part");
  await click("Close");
  // The top is at 10, and the part 5 up from there.
  const [part] = currentDocument()!.parts.slice(-1);
  expect(part).toMatchObject({ id: "plate-2", name: "Plate 2" });
  expect(placingOf(part!.place).moved.toArray()).toEqual([0, 0, 5]);
  expect(last()).toEqual({
    id: "plate-2",
    name: "Plate 2",
    kind: "insert",
    part: "plate-2",
    original: "plate",
    across: "plate/top",
  });
});

test("features always join, and say what can't be mirrored", async () => {
  act(() => select(step("peg")));
  await start();
  expect(draft()).toMatchObject({ of: "steps", part: "plate", repeats: ["peg"] });
  expect(screen.queryByRole("button", { name: "New part" })).toBeNull();
  await does(() => chooseWhat(step("soft")));
  expect(notice()).toMatch(/fillet can't be mirrored by itself/);
  await does(() => chooseWhat(step("plate")));
  expect(notice()).toMatch(/makes the part itself/);
  await does(() => chooseWhat({ kind: "face", part: "plate", name: "hole/o1" }));
  await does(() => chooseAcross("wall/plane"));
  await click("Close");
  expect(last()).toMatchObject({ repeats: ["peg", "hole"], part: "plate", across: "wall/plane" });

  // The other half of a whole part isn't a feature.
  await does(() => openForTest(withSteps({ ...flip, id: "all" })));
  useServer.setState({ solids: solids() });
  act(() => select(step("peg")));
  await start();
  await does(() => chooseWhat(step("all")));
  expect(notice()).toMatch(/other half of the whole part/);
});

test("a mirror is changed from the list, and so is a part that is a mirror image", async () => {
  openForTest(withSteps(left));
  await does(() => editMirror("left"));
  expect(panel("Left")).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Join" })).toBeNull();
  await click(/^Across/);
  await click("XZ plane");
  await click("Close");
  expect(last()).toEqual({ ...left, across: "XZ" });
  // As drawn, the two are the mirror image of each other. The original is 5 up from there.
  expect(currentDocument()!.parts.at(-1)?.place).toEqual({ moved: [0, 0, 5] });
});

test("what it went across is gone, so another can be picked", async () => {
  problems = [
    {
      where: "documents/d/steps/left/across",
      message: "That face is gone.",
      choices: [{ kind: "face", part: "plate", name: "plate/top" }],
    },
  ];
  await does(() => openForTest(withSteps({ ...left, across: "plate/l9" })));
  useServer.setState({ solids: solids(["plate", "bolt", "left"]) });
  await does(() => editMirror("left"));
  expect(screen.getAllByText("That face is gone.").length).toBeGreaterThan(0);
  problems = [];
  await click(/^Top of /);
  expect(document.querySelector("#mirror-across-button")?.textContent).toMatch(/^Top of [\w ]+$/);
  await click("Close");
  expect(last()).toMatchObject({ across: "plate/top" });
});

test("in a sketch, the same button starts the tool of the sketch", async () => {
  await does(() => editSketch("outline"));
  await start();
  expect(useSketch.getState().tool).toBe("mirror");
  expect(isMirroring()).toBe(false);
});

test("a mirror image isn't inside its original, so both stay in the view", () => {
  const file = withSteps(left);
  const hidden = (shown: string[]) => [...hiddenTwins(file, file.documents[0]!, shown, "")];
  expect(hidden(["plate", "bolt", "left"])).toEqual([]);
});

test("something on the other side is called after the original", () => {
  const [document] = withSteps(flip).documents;
  const face = { kind: "face", part: "plate", name: "flip/2(peg/top)" } as const;
  expect(describe(face, document)).toBe("Top of Peg, other side of Flip");
});

test("while a new part is chosen, the others are where they are now", async () => {
  let shown: ReturnType<typeof useShownParts> = [];
  function Look() {
    shown = useShownParts();
    return null;
  }
  render(<Look />);
  act(() => select({ kind: "part", part: "plate", name: "" }));
  await start();
  const place = () => shown.find(({ solid }) => solid.id === "plate")?.place;
  expect(place()).toBeUndefined();
  await click("New part");
  expect(place()).toEqual({ moved: [0, 0, 5] });
});
