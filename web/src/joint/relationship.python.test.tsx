import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import { finishDeleting, startDeleting } from "@/deleting/mode";
import type { EcadFile, Relationship, RelationshipSide } from "@/format";
import { isLine } from "@/plane/bases";
import type { Taken } from "@/plane/state";
import { boxForTest } from "@/section/solidsForTest";
import type { JointSeat, SketchPlane } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { currentDocument, openFile, undo, useFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { select, useSelection } from "@/model/selection";

import { choiceOf } from "./choice";
import { isLooked } from "./look";
import { change, choose, chooseKind, editJoint, escapeJoint, flipOver, whyNotDone } from "./mode";
import { hasOffset, isRelationship, relationshipOf } from "./relating";
import { type RelatedKind, useJoint } from "./state";

/* The panel of a relationship, with the engine that says where the parts go. */

const file: EcadFile = {
  version: 1,
  variables: [{ name: "gap", value: 4 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [
        { id: "base", name: "Base" },
        { id: "lid", name: "Lid", place: { moved: [80, 5, 30] } },
      ],
      steps: ["base", "lid"].map((id) => ({
        id,
        name: id,
        kind: "extrude",
        part: id,
        operation: "new",
        sketch: "none",
        extent: { kind: "distance", distance: 10 },
      })),
      joints: [],
    },
  ],
};

/** Where the faces are, and which way they face. Every part is a box of 60 x 40 x 10. */
const FACES: Record<string, SketchPlane> = {
  top: { at: [30, 20, 10], x: [1, 0, 0], y: [0, 1, 0] },
  bottom: { at: [30, 20, 0], x: [1, 0, 0], y: [0, -1, 0] },
  left: { at: [0, 20, 5], x: [0, -1, 0], y: [0, 0, 1] },
  right: { at: [60, 20, 5], x: [0, 1, 0], y: [0, 0, 1] },
};
const face = (name: string): Taken => ({
  as: "flat",
  on: name,
  part: name.split("/")[0]!,
  or: [{ as: "spot", at: "center", on: name }],
});
const faceIn = ({ on, between }: RelationshipSide) =>
  FACES[(on ?? between?.[0] ?? "").split("/")[1] ?? ""];
const joints = () => currentDocument()!.joints.filter(isRelationship);

const TOO_FAR = "An angle goes from 0 to 180. Use reverse for the other side.";
const isRefused = ({ angle }: Relationship) => typeof angle === "number" && angle < 0;
const isThere = (it: Relationship) => it.sides.every(faceIn) && !isRefused(it);

function seatOf({ id, kind, sides, offset = 0, angle, reverse }: Relationship): JointSeat {
  const [a, b] = [faceIn(sides[0])!, faceIn(sides[1])!];
  const far = typeof offset === "number" ? offset : 8; // As gap * 2 is.
  const [x, y, z] = a.at;
  const [p, q, r] = b.y;
  return {
    id,
    on: [
      { ...a, at: [x, y, z + far] },
      { ...b, y: reverse ? [-p, -q, -r] : b.y },
    ],
    tie: kind === "angle" ? { holds: "leaning", lean: Number(angle) } : { holds: "flush" },
  };
}

/** What the engine finds for relationships between flat faces. */
function build({ documents }: EcadFile): Solids {
  const all = documents[0]!.joints.filter(isRelationship);
  return {
    name: "test.ecad.json",
    revision: "1",
    parts: ["base", "lid"].map((id) => boxForTest(id, [0, 0, 0], [60, 40, 10])),
    sketches: [],
    problems: all
      .filter((it) => !isThere(it))
      .map((it) => ({
        where: `documents/d/joints/${it.id}${isRefused(it) ? "" : "/sides/item 2/on"}`,
        message: isRefused(it) ? TOO_FAR : "It is gone.",
        choices: [],
      })),
    joints: all.filter(isThere).map(seatOf),
  };
}

beforeAll(useEngine);
afterAll(stopEngine);
beforeEach(() => {
  useJoint.setState(useJoint.getInitialState(), true);
  useWindow.setState(startingWindow(1366));
  openForTest(file);
  useServer.setState({
    solids: build(file),
    showPreview: (asked) => Promise.resolve(build(asked)),
  });
  select(null);
  render(<App />);
});
afterEach(cleanup);

const lidAt = () => currentDocument()!.parts[1]!.place?.moved;
const undos = () => useFile.getState().past.length;
const isWaiting = () => {
  const { draft, look } = useJoint.getState();
  return draft !== undefined && !whyNotDone(draft) && !isLooked(look);
};
const answered = () =>
  act(async () => {
    useServer.setState({ solids: build(openFile()!), saved: true, isBuilding: false });
    do await settled();
    while (isWaiting());
  });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await answered();
};
async function begin(kind: RelatedKind, ...picks: string[]) {
  act(() => {
    runCommand(commandOf("relationship"));
    chooseKind(kind);
    for (const pick of picks) choose(face(pick));
  });
  await answered();
}

test("one is made, changed, flipped and deleted, each as one step to undo", async () => {
  await begin("align", "base/top", "lid/bottom");
  expect(openFile()).toBe(file); // Nothing before OK.
  screen.getByText("The two can still slide two ways and turn one way.");
  await press("OK");
  // The faces look at each other already, so they stay so.
  expect(joints()).toEqual([
    {
      id: "align-1",
      name: "Align 1",
      kind: "align",
      parts: ["base", "lid"],
      sides: [{ on: "base/top" }, { on: "lid/bottom" }],
      reverse: true,
    },
  ]);
  expect(lidAt()).toEqual([80, 5, 10]); // Only down, and not to the middle.
  expect(undos()).toBe(1);

  await answered();
  screen.getByRole("region", { name: "Relationships" });
  act(() => editJoint("align-1"));
  await answered();
  fireEvent.change(screen.getByRole("textbox", { name: /^Offset/ }), {
    target: { value: "gap * 2" },
  });
  await answered();
  await press("OK");
  expect(joints()[0]).toMatchObject({ offset: "gap * 2", reverse: true });
  expect(lidAt()?.[2]).toBeCloseTo(18);
  act(() => editJoint("align-1"));
  await answered();
  act(flipOver);
  await answered();
  await press("OK");
  expect(joints()[0]).not.toHaveProperty("reverse");
  expect(undos()).toBe(3);

  act(() => {
    startDeleting();
    finishDeleting();
  });
  await answered();
  expect(joints()).toEqual([]);
  expect(useWindow.getState().notice).toContain("Deleted Align 1.");
  act(() => void undo());
  expect(joints()).toHaveLength(1);
});

test("the center of two faces on each part goes in as the middle between them", async () => {
  await begin("center", "base/left");
  expect(screen.getAllByText(/Pick the other face on this part too/)).not.toHaveLength(0);
  act(() => choose(face("base/right")));
  act(() => choose(face("lid/left")));
  screen.getByRole("button", { name: "Pick second to" });
  act(() => choose(face("lid/right")));
  await answered();
  await press("OK");
  expect(joints()[0]?.sides).toEqual([
    { between: ["base/left", "base/right"] },
    { between: ["lid/left", "lid/right"] },
  ]);
  act(() => editJoint("center-1"));
  await answered();
  act(() => void escapeJoint());
  expect(undos()).toBe(1);
  expect(useSelection.getState().selected).toMatchObject([{ kind: "joint", name: "center-1" }]);
});

test("another kind keeps what fits it", async () => {
  await begin("align", "base/top");
  act(() => choose({ as: "spot", at: "corner", on: "lid/corner", part: "lid" }));
  expect(useJoint.getState().draft?.sides[1]?.at?.as).toBe("spot");
  act(() => chooseKind("angle"));
  expect(useJoint.getState().draft).toMatchObject({
    slot: 1,
    sides: [{ part: "base" }, undefined],
  });
  act(() => choose({ as: "spot", at: "corner", on: "lid/corner", part: "lid" }));
  expect(useWindow.getState().notice).toContain("A point has no direction");
  act(() => choose(face("lid/top")));
  fireEvent.change(screen.getByRole("textbox", { name: /^Angle/ }), { target: { value: "30" } });
  await answered();
  screen.getByText("The two can still slide every way and turn two ways.");
  await press("OK");
  expect(joints()[0]).toMatchObject({ kind: "angle", angle: 30 });
});

test("one that contradicts an older one says so, and can still be kept", async () => {
  await begin("align", "base/top", "lid/bottom");
  await press("OK");
  await answered();
  await begin("align", "base/top", "lid/top");
  screen.getByText(/can't be met together with "Align 1"/);
  await press("Cancel");
  expect(joints()).toHaveLength(1);
});

test("a face that is gone can be picked again from the list", async () => {
  const gone = structuredClone(file);
  gone.documents[0]!.joints = [
    {
      id: "down",
      name: "Down",
      kind: "align",
      parts: ["base", "lid"],
      sides: [{ on: "base/top" }, { on: "lid/old" }],
    },
  ];
  act(() => openForTest(gone));
  await answered();
  await press("Pick again: Down");
  expect(useJoint.getState().draft?.slot).toBe(1);
  expect(screen.getAllByText("Pick again what is gone.")).not.toHaveLength(0);
  act(() => choose(face("lid/bottom")));
  await answered();
  await press("OK");
  expect(joints()[0]?.sides[1]).toEqual({ on: "lid/bottom" });
});

test("Flip also works on a new one that the engine turned over by itself", async () => {
  await begin("align", "base/top", "lid/bottom");
  const { look } = useJoint.getState();
  expect(look?.flips).toBe(true);
  await press("Flip");
  expect(useJoint.getState().look?.places).not.toEqual(look?.places);
  await press("OK");
  expect(joints()[0]).not.toHaveProperty("reverse");
});

test("an origin axis is a line, so it keeps which way round it is", () => {
  const made: Relationship = {
    id: "it",
    name: "It",
    kind: "align",
    parts: ["base", "lid"],
    sides: [{ on: "Z" }, { on: "lid/top & lid/left" }],
    reverse: true,
  };
  const choice = choiceOf(made, isLine);
  expect(hasOffset(choice)).toBe(false);
  expect(relationshipOf({ ...choice, before: made }, "it", "It")).toEqual(made);
});

test("what the engine has against all of it is in the panel", async () => {
  await begin("angle", "base/top", "lid/top");
  act(() => change({ angle: "-30" }));
  await answered();
  expect(screen.getAllByText(TOO_FAR)).not.toHaveLength(0);
});
