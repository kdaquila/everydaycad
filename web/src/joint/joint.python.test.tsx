import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vite-plus/test";

import { App } from "@/App";
import { commandOf, runCommand } from "@/commands/commands";
import type { EcadFile, Joint, JointPlace, PartPlace, Size, Sketch } from "@/format";
import { spotOf } from "@/plane/bases";
import type { Taken } from "@/plane/state";
import { showDocument } from "@/leaving/moves";
import { boxForTest } from "@/section/solidsForTest";
import type { SketchPlane } from "@/server/messages";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { settled, stopEngine, useEngine } from "@/sketch/engineForTest";
import { currentDocument, openFile, placeParts, undo, useFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { startingWindow, useWindow } from "@/state/window";
import { select, useSelection } from "@/model/selection";

import { placesIn } from "./choice";
import { isLooked } from "./look";
import {
  askFor,
  chooseKind,
  choose,
  chooseStays,
  editJoint,
  closeJoint,
  flipOver,
  unpick,
  whyNotDone,
} from "./mode";
import { isSliding, tidied } from "./slide";
import { joinedPlaces, type Kind, useJoint } from "./state";

/* The panel with the real engine behind it, which says where the parts go. */

const box = (id: string, name: string, place?: PartPlace) => ({
  id,
  name,
  ...(place && { place }),
});
const file: EcadFile = {
  version: 2,
  variables: [{ name: "gap", value: 4 }],
  documents: [
    {
      id: "d",
      name: "D",
      parts: [box("base", "Base"), box("arm", "Arm", { moved: [80, 0, 0] })],
      steps: ["base", "arm"].map((id) => ({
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
const TOPS: Record<string, [number, number, number]> = {
  "base/top": [30, 20, 10],
  "arm/top": [25, 10, 6],
};
const top = (part: string): Taken => {
  const on = `${part}/top`;
  return { on, as: "flat", part, or: [{ on, as: "spot", at: "center" }] };
};
const nameIn = ({ at, between }: JointPlace) => at?.on ?? between?.[0] ?? "";
const isThere = (joint: Joint) =>
  placesIn(joint)?.every((place) => nameIn(place) in TOPS && place.offset?.[2] !== "2 *");

/** What a build finds for a place on top of a box, with only an offset along z and half a turn. */
function seatOf(place: JointPlace): SketchPlane {
  const [x, y, z] = TOPS[nameIn(place)]!;
  const way = place.turn === 180 ? -1 : 1;
  const [, , offset = 0] = place.offset ?? [];
  const up = typeof offset === "number" ? offset : 8; // As gap * 2 is.
  return { at: [x, y, z + up], x: [way, 0, 0], y: [0, place.reverse ? -1 : way, 0] };
}

const numberIn = (size: Size | undefined) => (typeof size === "number" ? size : undefined);

/** Builds only joints. Those on something that isn't there are a problem, as in the engine. */
function build(built: EcadFile): Solids {
  const { joints } = built.documents[0]!;
  return {
    name: "test.ecad.json",
    revision: "1",
    parts: [boxForTest("base", [0, 0, 0], [60, 40, 10]), boxForTest("arm", [0, 0, 0], [50, 20, 6])],
    sketches: [],
    problems: joints
      .filter((joint) => !isThere(joint))
      .map(({ id }) => ({
        where: `documents/d/joints/${id}/places/item 2/at/on`,
        message: "It is gone.",
        choices: [],
      })),
    joints: joints.filter(isThere).map((joint) => {
      const [first, second = first] = placesIn(joint)!;
      const slides = "slide_limits" in joint ? joint.slide_limits : undefined;
      const turns = "limits" in joint ? joint.limits : undefined;
      const [turned, slid] = [turns, slides].map(
        (ends) => ends && { min: numberIn(ends.min), max: numberIn(ends.max) },
      );
      return {
        id: joint.id,
        on: [seatOf(first), seatOf(second)],
        ...(turned && { turns: turned }),
        ...(slid && { slides: slid }),
      };
    }),
  };
}

beforeAll(useEngine);
afterAll(stopEngine);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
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
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const joints = () => currentDocument()!.joints;
const armAt = () => currentDocument()!.parts[1]!.place;
const undos = () => useFile.getState().past.length;
const isWaiting = () => {
  const { draft, look } = useJoint.getState();
  return draft !== undefined && !whyNotDone(draft) && !isLooked(look);
};
/** So that the panel asks again right away, as if someone took their time between two changes. */
const letTimePass = () => vi.setSystemTime(Date.now() + 1000);
const rebuild = () =>
  useServer.setState({ solids: build(openFile()!), saved: true, isBuilding: false });
/** The page builds what is in the file by now, and the engine answers the panel. */
const answered = () =>
  act(async () => {
    letTimePass();
    rebuild();
    await settled();
    while (isWaiting() || !useServer.getState().saved) {
      await new Promise((done) => setTimeout(done, 10));
      letTimePass();
      // Each change that the panel saves is built too.
      if (!useServer.getState().saved) rebuild();
      await settled();
    }
    letTimePass();
  });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await answered();
};
const type = async (name: string, value: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: new RegExp(`^${name}`) }), {
    target: { value },
  });
  await answered();
};
async function begin(kind: Kind = "rigid") {
  act(() => {
    runCommand(commandOf("joint"));
    chooseKind(kind);
    choose(top("base"));
    choose(top("arm"));
  });
  await answered();
}
const placesOf = (joint: Joint | undefined) => placesIn(joint) as JointPlace[] | undefined;

const madeAndChanged = async (kind: Kind) => {
  await begin(kind);
  expect(useJoint.getState().look?.places?.arm).toBeDefined();
  await press("Close");
  expect(joints()).toMatchObject([{ kind, name: "Joint 1", parts: ["base", "arm"] }]);
  // Both faces look up already, so the arm stays upright. What can slide up stays where it is.
  expect(placesOf(joints()[0])?.[1]?.reverse).toBeUndefined();
  const isUp = kind === "slider" || kind === "cylindrical";
  expect(armAt()?.moved?.[2] ?? 0).toBeCloseTo(isUp ? 0 : 4);
  expect(undos()).toBe(1);

  await answered();
  act(() => editJoint("joint-1"));
  await answered();
  await type("Offset", "3");
  act(flipOver);
  await answered();
  await press("Close");
  expect(placesOf(joints()[0])).toMatchObject([{ offset: [0, 0, 3] }, {}]);
  expect(placesOf(joints()[0])?.[1]?.reverse).toBe(true);
  // Upside down on the base, as a ball doesn't mind.
  expect(armAt()?.moved?.[2]).toBeCloseTo(isUp ? 15 : kind === "ball" ? 7 : 19);
  expect(undos()).toBe(3);

  act(() => select({ kind: "joint", part: "", name: "joint-1" }));
  act(() => runCommand(commandOf("delete")));
  await answered();
  expect(joints()).toEqual([]);
  expect(undos()).toBe(4);
  act(() => void undo());
  expect(joints()).toHaveLength(1);
  act(() => void undo());
  act(() => void undo());
  expect(placesOf(joints()[0])?.[1]?.reverse).toBeUndefined();
  act(() => void undo());
  expect(openFile()).toEqual(file);
};
test.each<Kind>(["rigid", "slider", "ball"])(
  "a %s joint is made, changed, flipped and deleted, and each change is one step to undo",
  madeAndChanged,
);
// These go the same way as the ones above.
test.each<Kind>(["revolute", "cylindrical", "pin-slot", "planar"])(
  "a %s joint is made, changed, flipped and deleted, and each change is one step to undo",
  { tags: "dormant" },
  madeAndChanged,
);

test("parts that stay keep their places, and the joint says how far apart they are", async () => {
  await begin();
  act(() => chooseStays(true));
  await answered();
  expect(useJoint.getState().look?.places).toBeUndefined();
  await press("Close");
  expect(armAt()).toEqual({ moved: [80, 0, 0] });
  expect(placesOf(joints()[0])?.[1]?.offset).toEqual([-75, 10, 4]);
});

test("a joint that lost its place can be picked again", async () => {
  const lost: Joint = {
    id: "j",
    name: "Hinge",
    kind: "revolute",
    parts: ["base", "arm"],
    places: [
      { at: { kind: "center", on: "base/top" }, z: "base/top" },
      { at: { kind: "center", on: "arm/gone" }, z: "arm/gone" },
    ],
  };
  const [document] = file.documents;
  const broken = { ...file, documents: [{ ...document!, joints: [lost] }] };
  act(() => {
    openForTest(broken);
    useServer.setState({ solids: build(broken) });
  });
  fireEvent.click(screen.getByRole("button", { name: "Pick again: Hinge" }));
  expect(useJoint.getState().draft).toMatchObject({ id: "j", slot: 1 });
  expect(screen.getByText("Gone. Pick something else.")).toBeTruthy();
  act(() => choose(top("arm")));
  await answered();
  await press("Close");
  expect(joints()[0]).toMatchObject({
    name: "Hinge",
    places: [{ z: "base/top" }, { at: { on: "arm/top" }, z: "arm/top" }],
  });
  act(() => void undo());
  expect(joints()).toEqual([lost]);

  // Another program can bring back what was gone, while the panel is open.
  await answered();
  act(() => editJoint("j", ["places/item 2/at/on", "places/item 2/z"]));
  expect(whyNotDone(useJoint.getState().draft!)).toMatch(/what is gone/);
  act(() => useServer.setState({ solids: { ...build(broken), problems: [] } }));
  expect(useJoint.getState().draft?.sides[1]?.at?.isGone).toBeUndefined();
  expect(whyNotDone(useJoint.getState().draft!)).toBeUndefined();
});

test("a hinge in numbers asks for a place before its parts can move", () => {
  const plain: Joint = {
    id: "j",
    name: "Hinge",
    kind: "revolute",
    parts: ["base", "arm"],
    at: [0, 0, 0],
    direction: [0, 0, 1],
  };
  act(() => openForTest({ ...file, documents: [{ ...file.documents[0]!, joints: [plain] }] }));
  act(() => editJoint("j"));
  expect(askFor(useJoint.getState().draft!)).toBeUndefined();
  act(() => chooseStays(false));
  expect(askFor(useJoint.getState().draft!)).toMatch(/place on the first part/);
});

test("a joint that can't be met with another one warns, and can still be kept", async () => {
  await begin();
  await press("Close");
  await answered();
  await begin();
  await type("Offset", "9");
  expect(useJoint.getState().look?.warnings.join()).toMatch(/can't be met together/);
  await press("Close");
  expect(joints()).toHaveLength(2);
  expect(joints()[1]?.name).toBe("Joint 2");
});

test("a face that is taken out and picked again gives the same joint", async () => {
  await begin();
  const before = useJoint.getState().draft;
  act(() => unpick(1));
  act(() => choose(top("arm")));
  expect(useJoint.getState().draft).toEqual({ ...before, isTouched: true });
  act(flipOver);
  expect(useJoint.getState().draft).toMatchObject({ flip: true, isNearest: false });
  act(() => unpick(0));
  act(() => choose(top("base")));
  expect(useJoint.getState().draft).toMatchObject({ flip: false, isNearest: true });
});

const left = () => screen.getByText(/^The two can/).textContent;

const kindNow = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Kind" }).value;

test("the switches say what a joint is, and the kinds set the switches", async () => {
  await begin();
  expect(kindNow()).toBe("rigid");
  await press("Turn around z, the blue line");
  expect(kindNow()).toBe("revolute");
  expect(left()).toBe("The two can still turn one way.");
  await press("Free z");
  expect(kindNow()).toBe("cylindrical");
  await press("Turn around x, the red line");
  // It slides along another line than the one that it turns around.
  expect(kindNow()).toBe("pin-slot");
  await press("Free y");
  expect(kindNow()).toBe("planar");
  await press("Hold every turn");
  expect(kindNow()).toBe("custom");
  screen.getByText("Slides along the green and the blue lines.");
  expect(left()).toBe("The two can still slide two ways.");
  await press("Free everything");
  expect(screen.getAllByText(/With everything free, a joint does nothing/)).not.toHaveLength(0);
  expect(joints()).toMatchObject([{ kind: "custom", slides: ["y", "z"] }]);
  await press("Hold everything");
  expect(kindNow()).toBe("rigid");
  fireEvent.change(screen.getByRole("combobox", { name: "Kind" }), { target: { value: "slider" } });
  expect(screen.getByRole("button", { name: "Free z" }).getAttribute("aria-pressed")).toBe("true");
  await press("Free x");
  await press("Close");
  expect(joints()).toMatchObject([{ kind: "custom", slides: ["x", "z"], name: "Joint 1" }]);
  expect(joints()[0]).not.toHaveProperty("turns_around");
  // What can slide stays where it is. Only y is brought together.
  expect(armAt()?.moved).toEqual([80, 10, 0]);
  screen.getByText("Custom · Base and Arm");
});

test("a hinge around the red line is written as one, the nearer way round", async () => {
  act(() => placeParts({ arm: { moved: [80, 0, 0], turned: { around: [0, 0, 1], angle: 170 } } }));
  await answered();
  await begin();
  await press("Turn around x, the red line");
  expect(useJoint.getState().look?.flips).toBe(true);
  await press("Close");
  expect(joints()[0]).toMatchObject({ kind: "revolute", z_is: "x", places: [{}, { turn: 180 }] });
  const was = armAt();
  await answered();
  act(() => editJoint("joint-1"));
  await answered();
  expect(useJoint.getState().draft).toMatchObject({ stays: false, flip: true, turns: "x" });
  await type("Offset", "1");
  await press("Close");
  const [x, y, z] = was!.moved!;
  [x, y, z + 1].forEach((each, index) => expect(armAt()?.moved?.[index]).toBeCloseTo(each));
});

test("Center puts a place halfway between two faces", async () => {
  await begin();
  await press("Center first");
  screen.getByText("Click the face opposite");
  act(() => choose({ on: "base/bottom", as: "flat", part: "base" }));
  await answered();
  await press("Close");
  expect(joints()[0]).toMatchObject({
    kind: "rigid",
    places: [{ between: ["base/top", "base/bottom"] }, { z: "arm/top" }],
  });
  act(() => editJoint("joint-1"));
  expect(useJoint.getState().draft?.sides[0]?.other?.on).toBe("base/bottom");
  screen.getByRole("button", { name: "Pick first to" });
});

test("a slider that is opened stays as far out as it is", async () => {
  await begin("slider");
  await press("Close");
  const { moved, ...turned } = armAt()!;
  const [x, y, z] = moved!;
  act(() => placeParts({ arm: { ...turned, moved: [x, y, z + 50] } }));
  await answered();
  act(() => editJoint("joint-1"));
  await answered();
  expect(useJoint.getState().look?.places?.arm?.moved?.[2]).toBeCloseTo(z + 50);
  await type("Offset", "1");
  await press("Close");
  expect(armAt()?.moved?.[2]).toBeCloseTo(z + 51);
});

const slide = async (name: string, to: number) => {
  fireEvent.change(screen.getByRole("slider", { name }), { target: { value: String(to) } });
  await act(async () => {
    do await settled();
    while (isSliding());
  });
};
const armNow = () => joinedPlaces(useJoint.getState())?.arm;

test("limits stop the slider, and where it ends up is kept", async () => {
  await begin("slider");
  await type("Lowest distance", "0");
  await type("Highest distance", "30");
  const start = armNow()!.moved![2];
  await slide("Distance", 20);
  // The second part is turned over, so along z of the first one is up all the same.
  expect(Math.abs(armNow()!.moved![2] - start)).toBeCloseTo(20);
  await slide("Distance", 500);
  const far = armNow()!.moved![2];
  expect(Math.abs(far - start)).toBeCloseTo(30);
  // A change to something else leaves it there.
  await type("Highest distance", "25");
  expect(Math.abs(armNow()!.moved![2] - start)).toBeCloseTo(25);
  await press("Close");
  expect(joints()[0]).toMatchObject({ slide_limits: { min: 0, max: 25 } });
  expect(Math.abs(armAt()!.moved![2] - start)).toBeCloseTo(25);
  // The joint, its two ends, twice the slider, and its end once more.
  expect(undos()).toBe(6);

  // Only the slider, and nothing else.
  await answered();
  act(() => editJoint("joint-1"));
  await answered();
  await slide("Distance", 5);
  await press("Close");
  expect(Math.abs(armAt()!.moved![2] - start)).toBeCloseTo(5);
  expect(undos()).toBe(7);
});

test("another offset leaves the limits of a joint that stays where they were", async () => {
  await begin("revolute");
  await slide("Angle", 40);
  await press("Close");
  await answered();
  act(() => editJoint("joint-1"));
  await answered();
  act(() => chooseStays(true));
  await answered();
  await type("Lowest angle", "-10");
  await type("Highest angle", "40");
  expect(useJoint.getState().look?.at?.angle).toBeCloseTo(40);
  const at = armAt();
  await type("Offset", "5");
  expect(useJoint.getState().look?.at?.angle).toBeCloseTo(40);
  expect(armAt()).toEqual(at);
  expect(screen.queryByText(/limits now count/)).toBeNull();
  const on = "base/side";
  act(() => choose({ on, as: "flat", part: "base", or: [{ on, as: "spot", at: "center" }] }));
  expect(screen.getByText(/limits now count/)).toBeTruthy();
});

test("limits that can't be are said, and the last ones that can stay", async () => {
  await begin("revolute");
  await type("Lowest angle", "20");
  expect(screen.getAllByText(/both/)).not.toEqual([]);
  await type("Highest angle", "10");
  expect(screen.getAllByText(/lowest one comes first/)).not.toEqual([]);
  expect(joints()[0]).not.toHaveProperty("limits");
  await type("Highest angle", "50");
  // It starts inside them.
  expect(useJoint.getState().look?.at?.angle).toBeCloseTo(20);
  await type("Highest angle", "380");
  expect(screen.getByText(/all the way round/)).toBeTruthy();
});

test("the angle slider goes to both of its ends, and back the way it came", async () => {
  await begin("revolute");
  for (const angle of [100, 180, 179, -170, -180]) {
    // oxlint-disable-next-line no-await-in-loop -- Each one starts from the one before.
    await slide("Angle", angle);
    const { slid } = useJoint.getState();
    expect(slid?.at.angle).toBeCloseTo(angle);
    expect(screen.getByRole<HTMLInputElement>("slider", { name: "Angle" }).value).toBe(`${angle}`);
  }
});

test("closing waits for the slider, and not for good if the engine refuses", async () => {
  await begin("revolute");
  fireEvent.change(screen.getByRole("slider", { name: "Angle" }), { target: { value: "50" } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(useJoint.getState().draft).toBeDefined();
  await act(() => expect.poll(() => useJoint.getState().draft).toBeUndefined());
  expect(armAt()?.turned?.angle).toBeCloseTo(50);
  await answered();

  act(() => editJoint("joint-1"));
  await answered();
  const { askJoints } = useServer.getState();
  useServer.setState({ askJoints: () => Promise.resolve("No.") });
  fireEvent.change(screen.getByRole("slider", { name: "Angle" }), { target: { value: "20" } });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await act(() => expect.poll(() => useJoint.getState().draft).toBeUndefined());
  expect(armAt()?.turned?.angle).toBeCloseTo(50);
  useServer.setState({ askJoints });
});

test("a problem that is found after closing is said", async () => {
  const { askJoints } = useServer.getState();
  useServer.setState({ askJoints: () => Promise.resolve("They can't meet.") });
  act(() => {
    runCommand(commandOf("joint"));
    choose(top("base"));
    choose(top("arm"));
  });
  await press("Close");
  expect(useJoint.getState().draft).toBeUndefined();
  expect(joints()).toEqual([]);
  expect(useWindow.getState().notice).toContain("They can't meet.");
  useServer.setState({ askJoints });
});

test("a slider goes to round numbers, and to both ends", () => {
  const track = { min: -22.5, max: 90.3, step: 1, isEndless: false };
  expect([-22.4, 0.2, 44.6, 90.2].map((each) => tidied(each, track))).toEqual([
    -22.5, 0, 44.5, 90.3,
  ]);
});

test("the way of a slot goes with the slot", async () => {
  await begin("pin-slot");
  act(() => choose({ on: "base/side", as: "flat", part: "base" }));
  expect(useJoint.getState().draft?.sides[0]?.x?.on).toBe("base/side");
  act(() => chooseKind("rigid"));
  expect(useJoint.getState().draft?.sides[0]?.x).toBeUndefined();
});

test("nothing is made while something is missing, and what is wrong isn't kept", async () => {
  act(() => runCommand(commandOf("joint")));
  act(() => choose(top("base")));
  await answered();
  expect(joints()).toEqual([]);
  act(() => choose({ on: "XY", as: "flat" }));
  expect(useWindow.getState().notice).toMatch(/isn't in a part/);
  act(() => choose(top("arm")));
  await answered();
  const made = openFile();
  for (const wrong of ["", "2 *"]) {
    await type("Offset", wrong);
    expect(openFile()).toBe(made);
  }
  await type("Offset", "gap * 2");
  expect(useJoint.getState().look?.problem).toBeUndefined();
  act(closeJoint);
  await answered();
  expect(placesOf(joints()[0])?.[0]?.offset).toEqual([0, 0, "gap * 2"]);
});

test("closing right away waits for the engine", async () => {
  act(() => {
    runCommand(commandOf("joint"));
    choose(top("base"));
    choose(top("arm"));
  });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(joints()).toEqual([]);
  await answered();
  expect(joints()).toHaveLength(1);
  expect(useJoint.getState().draft).toBeUndefined();
  expect(useSelection.getState().selected).toMatchObject([{ kind: "joint", name: "joint-1" }]);
});

test("going to another document waits for the engine, and keeps the joint", async () => {
  const lid = { id: "lid", name: "Lid", parts: [], steps: [], joints: [] };
  act(() => openForTest({ ...file, documents: [...file.documents, lid] }));
  await answered();
  act(() => {
    runCommand(commandOf("joint"));
    choose(top("base"));
    choose(top("arm"));
    showDocument(lid);
  });
  expect(currentDocument()?.name).toBe("D");
  await answered();
  expect(currentDocument()?.name).toBe("Lid");
  expect(openFile()?.documents[0]?.joints).toHaveLength(1);
  expect(useJoint.getState().draft).toBeUndefined();
});

test("something else that deletes the joint closes its panel", async () => {
  await begin();
  await press("Close");
  await answered();
  act(() => editJoint("joint-1"));
  act(() => useServer.setState({ file }));
  expect(useJoint.getState().draft).toBeUndefined();
});

test("a connection that drops while the engine is asked doesn't leave the panel stuck", async () => {
  const { askJoints } = useServer.getState();
  const gone = "There's no connection to the engine right now.";
  useServer.setState({ askJoints: () => Promise.resolve(gone) });
  act(() => {
    runCommand(commandOf("joint"));
    choose(top("base"));
    choose(top("arm"));
  });
  await answered();
  expect(useJoint.getState().look?.problem).toBe(gone);
  act(() => useServer.setState({ connection: "lost", askJoints }));
  act(() => useServer.setState({ connection: "connected" }));
  await answered();
  expect(useJoint.getState().look?.problem).toBeUndefined();
  await press("Close");
  expect(joints()).toHaveLength(1);
});

test("a sketch of a moved part is measured where the part is", () => {
  const [document] = file.documents;
  const drawn: Sketch = {
    id: "drawn",
    name: "Drawn",
    kind: "sketch",
    part: "arm",
    on: "XY",
    points: [{ id: "p1", at: [1, 2] }],
    shapes: [],
    constraints: [],
    dimensions: [],
  };
  act(() => openForTest({ ...file, documents: [{ ...document!, steps: [drawn] }] }));
  expect(spotOf({ on: "drawn/p1", as: "spot", at: "point" })?.toArray()).toEqual([81, 2, 0]);
});

test("a flipped hinge that turns around another line leaves its parts where they are", async () => {
  await begin("revolute");
  act(flipOver);
  await answered();
  await press("Close");
  await answered();
  const before = armAt()!;
  act(() => editJoint("joint-1"));
  await answered();
  await press("Turn around x, the red line");
  await press("Close");
  expect(joints()).toMatchObject([{ kind: "revolute", z_is: "x" }]);
  const after = armAt()!;
  expect(after.moved?.map((each) => Math.round(each * 1000))).toEqual(
    before.moved?.map((each) => Math.round(each * 1000)),
  );
  expect(after.turned?.angle).toBeCloseTo(before.turned!.angle);
});

test("a joint that turned every way isn't thrown over when it is held", async () => {
  // The arm looks down in the file, so held as it says it would be upside down.
  act(() => placeParts({ arm: { moved: [80, 0, 30], turned: { around: [1, 0, 0], angle: 180 } } }));
  await answered();
  await begin("ball");
  await press("Close");
  await answered();
  act(() => editJoint("joint-1"));
  await answered();
  await press("Hold everything");
  await press("Close");
  expect(joints()).toMatchObject([{ kind: "rigid", places: [{}, { reverse: true }] }]);
  expect(armAt()?.turned?.angle).toBeCloseTo(180);
});

test("a hinge around the red line is at 0 between two faces that meet, and opens again", async () => {
  act(() => placeParts({ arm: { moved: [80, 0, 30], turned: { around: [1, 0, 0], angle: 180 } } }));
  await answered();
  await begin();
  await press("Turn around x, the red line");
  expect(useJoint.getState().look?.at?.angle).toBeCloseTo(0);
  await press("Close");
  expect(placesOf(joints()[0])?.[1]?.reverse).toBe(true);
  const before = openFile();
  await answered();
  act(() => editJoint("joint-1"));
  await answered();
  expect(useJoint.getState().draft).toMatchObject({ stays: false, flip: false, isHalf: true });
  await press("Close");
  expect(openFile()).toBe(before);
});

test("Center keeps the joint as it was until its other face is picked", async () => {
  await begin();
  const made = openFile();
  await press("Center second");
  expect(askFor(useJoint.getState().draft!)).toMatch(/face opposite/);
  expect(openFile()).toBe(made);
  await press("Pick first");
  expect(askFor(useJoint.getState().draft!)).toBeUndefined();
});
