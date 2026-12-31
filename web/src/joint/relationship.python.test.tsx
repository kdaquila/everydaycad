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
import { currentDocument, openFile, useFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { select, useSelection } from "@/model/selection";

import { choiceOf } from "./choice";
import { isLooked } from "./look";
import {
  change,
  choose,
  chooseKind,
  editJoint,
  closeJoint,
  flipOver,
  type Special,
  whyNotDone,
} from "./mode";
import { hasOffset, isRelationship, relationshipOf } from "./relating";
import { useJoint } from "./state";

/* The special kinds in the panel, and an align or a center from a file, with the real engine. */

const file: EcadFile = {
  version: 2,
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

const rebuild = () =>
  useServer.setState({ solids: build(openFile()!), saved: true, isBuilding: false });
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
    rebuild();
    await settled();
    while (isWaiting() || !useServer.getState().saved) {
      await new Promise((done) => setTimeout(done, 10));
      // Each change that the panel saves is built too.
      if (!useServer.getState().saved) rebuild();
      await settled();
    }
  });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await answered();
};
async function begin(kind: Special, ...picks: string[]) {
  act(() => {
    runCommand(commandOf("joint"));
    chooseKind(kind);
    for (const pick of picks) choose(face(pick));
  });
  await answered();
}
/** Opens a file with an align or a center in it, and that one in the panel. */
async function open(joint: Pick<Relationship, "kind" | "sides"> & Partial<Relationship>) {
  const old: Relationship = { id: "old", name: "Old", parts: ["base", "lid"], ...joint };
  const made = { ...file, documents: [{ ...file.documents[0]!, joints: [old] }] };
  act(() => openForTest(made));
  await answered();
  act(() => editJoint("old"));
  await answered();
  return made;
}

const align = (): Pick<Relationship, "kind" | "sides"> => ({
  kind: "align",
  sides: [{ on: "base/top" }, { on: "lid/bottom" }],
});

test("an align from a file stays one while only its sizes change", async () => {
  const made = await open({ ...align(), reverse: true });
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Kind" }).value).toBe("align");
  screen.getByText("The two can still slide two ways and turn one way.");
  expect(screen.getByRole("button", { name: "Free x" }).getAttribute("aria-pressed")).toBe("true");
  await press("Close");
  expect(openFile()).toBe(made); // Only opened and closed.
  expect(undos()).toBe(0);

  act(() => editJoint("old"));
  await answered();
  fireEvent.change(screen.getByRole("textbox", { name: /^Offset/ }), {
    target: { value: "gap * 2" },
  });
  await answered();
  await press("Close");
  expect(joints()[0]).toMatchObject({ kind: "align", offset: "gap * 2", reverse: true });
  expect(lidAt()?.[2]).toBeCloseTo(18);
  act(() => editJoint("old"));
  await answered();
  act(flipOver);
  await answered();
  await press("Close");
  expect(joints()[0]).not.toHaveProperty("reverse");
  expect(undos()).toBe(2);

  act(() => {
    startDeleting();
    finishDeleting();
  });
  await answered();
  expect(joints()).toEqual([]);
  expect(useWindow.getState().notice).toContain("Deleted Old.");
});

test("a switch makes a joint of an old align, on the same faces", async () => {
  await open({ ...align(), reverse: true });
  await press("Hold x");
  expect(useJoint.getState().draft).toMatchObject({ kind: "pin-slot", slides: ["y"], turns: "z" });
  expect(useJoint.getState().draft?.sides).toMatchObject([
    { at: { as: "spot", at: "center", on: "base/top" }, z: { on: "base/top" } },
    { at: { as: "spot", at: "center", on: "lid/bottom" }, z: { on: "lid/bottom" } },
  ]);
});

test("a center from a file keeps its two faces on each part", async () => {
  const made = await open({
    kind: "center",
    sides: [{ between: ["base/left", "base/right"] }, { between: ["lid/left", "lid/right"] }],
  });
  screen.getByRole("button", { name: "Pick second to" });
  act(closeJoint);
  expect(openFile()).toBe(made);
  expect(useSelection.getState().selected).toMatchObject([{ kind: "joint", name: "old" }]);
});

test("another kind keeps what fits it", async () => {
  await begin("tangent", "base/top");
  expect(screen.queryByRole("group", { name: "Turn" })).toBeNull();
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
  await press("Close");
  expect(joints()[0]).toMatchObject({ kind: "angle", angle: 30, name: "Joint 1" });
});

test("an edge on a face goes in the file as an align, or as a center between two faces", async () => {
  await begin("on-face", "base/left");
  act(() => choose({ as: "spot", at: "corner", on: "lid/corner", part: "lid" }));
  expect(useWindow.getState().notice).toContain("That is a point");
  act(() => choose(face("lid/top")));
  expect(whyNotDone(useJoint.getState().draft!)).toMatch(/the other an edge/);
  act(() => choose({ as: "line", on: "lid/top & lid/left", part: "lid" }));
  const { draft } = useJoint.getState();
  expect(relationshipOf(draft!, "it", "It")).toMatchObject({
    kind: "align",
    sides: [{ on: "base/left" }, { on: "lid/top & lid/left" }],
  });
  fireEvent.click(screen.getByRole("button", { name: "Center first" }));
  act(() => choose(face("base/right")));
  expect(relationshipOf(useJoint.getState().draft!, "it", "It")).toMatchObject({
    kind: "center",
    sides: [{ between: ["base/left", "base/right"] }, {}],
  });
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
  await press("Close");
  expect(joints()[0]?.sides[1]).toEqual({ on: "lid/bottom" });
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

test("a corner on a face that is held becomes a joint the nearer way round", async () => {
  await open({
    kind: "align",
    sides: [{ at: { kind: "corner", on: "base/corner" } }, { on: "lid/bottom" }],
  });
  await press("Hold every turn");
  expect(useJoint.getState().draft).toMatchObject({ kind: "custom", isNearest: true });
});
