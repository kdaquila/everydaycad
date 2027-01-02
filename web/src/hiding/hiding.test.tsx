import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Vector3 } from "three";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { useCombine } from "@/combining/state";
import { commandOf, runCommand, whyNotRun } from "@/commands/commands";
import { onKeyDown } from "@/commands/shortcuts";
import { chooseSketch, editExtrude } from "@/extrude/mode";
import { useExtrude } from "@/extrude/state";
import type { EcadDocument, EcadFile, Step } from "@/format";
import { useGrouping } from "@/grouping/state";
import { useLoft } from "@/loft/state";
import { ORIGIN_NAMES, originThing } from "@/model/origin";
import { type Picked, select, useSelection } from "@/model/selection";
import { partToMove } from "@/move/mode";
import { shownSketches } from "@/plane/pickBase";
import { useQuick } from "@/quick/state";
import { useRender } from "@/render/state";
import { openedUp, visibleSolids, wholeParts } from "@/section/shown";
import { boxForTest } from "@/section/solidsForTest";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";
import { ORIGIN_PLANES } from "@/sketch/plane";
import { useSketch } from "@/sketch/state";
import { openFile } from "@/state/file";
import { openForTest } from "@/state/openForTest";
import { useWindow } from "@/state/window";
import { castRay } from "@/view/pick";
import { HOME } from "@/view/orbit";
import { boxOfParts } from "@/view/view";
import { PartsList } from "@/window/PartsList";

import { eyesNow, isGone, isOff, shownOrigin } from "./eyes";
import { hiddenNow, notHidden } from "./look";
import { areAxesShown, areHidden, switchAxes, switchHidden } from "./mode";
import { pointAt, usePointed } from "./pointed";
import { useHiding } from "./state";

const sketch = (id: string, owner?: string, on = "XY"): Step => ({
  id,
  name: id,
  kind: "sketch",
  ...(owner && { part: owner }),
  on,
  points: [{ id: "p1", at: [0, 0] }],
  shapes: [{ id: "o1", kind: "circle", center: "p1", radius: 5 }],
  constraints: [],
  dimensions: [],
});
const home: EcadDocument = {
  id: "d",
  name: "D",
  parts: [
    { id: "base", name: "Base" },
    { id: "lid", name: "Lid" },
    { id: "pin", name: "Pin" },
  ],
  steps: [sketch("spare", "lid", "slab/top")],
  joints: [],
};
const file: EcadFile = { version: 2, variables: [], documents: [home] };
/** The lid is on the base, and the pin beside both. */
const solids = [
  boxForTest("base", [0, 0, 0], [20, 20, 10]),
  boxForTest("lid", [0, 0, 10], [20, 20, 15]),
  boxForTest("pin", [100, 0, 0], [105, 5, 5]),
];

function open(of = file, parts = solids) {
  openForTest(of);
  useServer.setState({ solids: { ...useServer.getState().solids!, parts } });
}
beforeEach(() => {
  useSketch.setState(useSketch.getInitialState(), true);
  useHiding.setState(useHiding.getInitialState(), true);
  open();
  select(null);
});
afterEach(cleanup);

const part = (id: string) => ({ kind: "part", part: id, name: "" }) as const;
const seen = () => visibleSolids().map(({ id }) => id);
const run = (id: "hidePart" | "hideOthers" | "showAll") => act(() => runCommand(commandOf(id)));
const whyNot = (id: "hidePart" | "hideOthers" | "showAll") => whyNotRun(commandOf(id));
const selected = () => useSelection.getState().selected;
const notice = () => useWindow.getState().notice;
const change = (documents: EcadDocument[], more = {}) =>
  useServer.setState({ file: { ...file, documents }, ...more });

const under = () =>
  castRay(visibleSolids(), { from: new Vector3(5, 5, 50), way: new Vector3(0, 0, -1) });
const drawn = () => shownSketches().length;
const ids = () => [...useHiding.getState().hidden];
const row = () => screen.getByRole("button", { name: "Lid" });
const press = (code: KeyboardEventInit) =>
  onKeyDown(new KeyboardEvent("keydown", { key: "v", ...code }));
/** Opens a sketch, without turning the view to it. */
const draw = (id: string) =>
  useSketch.setState({
    open: {
      id,
      place: { plane: ORIGIN_PLANES.XY!, outline: [] },
      view: { pose: HOME, facing: false },
    },
  });
const started = { stage: "preparing", samples: 0, shown: undefined } as const;

test("a hidden part is out of the view and out of the way, and the file stays as it is", () => {
  expect(under()?.thing.part).toBe("lid");
  select(part("lid"));
  run("hidePart");
  expect(seen()).toEqual(["base", "pin"]);
  expect(under()?.thing.part).toBe("base");
  expect(openedUp(solids).map(({ id }) => id)).toEqual(["base", "pin"]);
  expect(openFile()).toBe(file);
  // Selected in the list, the same brings it back.
  select(part("lid"));
  expect(commandOf("hidePart").isOn?.()).toBe(true);
  run("hidePart");
  expect(seen()).toEqual(["base", "lid", "pin"]);
});

test("what was selected on it is let go, so that no tool starts with it", () => {
  useSelection.setState({
    selected: [
      { kind: "face", part: "lid", name: "lid/top" },
      { kind: "edge", part: "lid", name: "lid/a" },
    ],
    hovered: { kind: "face", part: "lid", name: "lid/top" },
  });
  run("hidePart");
  expect(selected()).toEqual([]);
  expect(useSelection.getState().hovered).toBeNull();
  select(part("lid"));
  expect(partToMove()).toBeUndefined();
});

test("all others can be hidden, and all shown again", () => {
  expect(whyNot("hideOthers")).toBe("Select a part, step, sketch, plane, axis or point first.");
  expect(whyNot("showAll")).toBe("Everything shows as it did at first.");
  select(part("pin"));
  run("hideOthers");
  expect(seen()).toEqual(["pin"]);
  expect(notice()).toBe("Only Pin shows now.");
  expect(whyNot("hideOthers")).toBe("There's nothing else in the view.");
  expect(boxOfParts().min.x).toBe(100);
  // Another one alone, although it was hidden.
  select(part("lid"));
  run("hideOthers");
  expect(seen()).toEqual(["lid"]);
  run("showAll");
  expect(seen()).toEqual(["base", "lid", "pin"]);
});

test("a part that a sketch works on shows until that is finished", () => {
  select(part("lid"));
  run("hidePart");
  draw("spare");
  expect(seen()).toEqual(["base", "lid", "pin"]);
  useSketch.setState({ open: undefined });
  expect(seen()).toEqual(["base", "pin"]);
  run("showAll");
  draw("spare");
  select(part("lid"));
  expect(whyNot("hidePart")).toBeUndefined();
  // With nothing selected, that part is the one to keep.
  select(null);
  run("hideOthers");
  expect(seen()).toEqual(["lid"]);
});

test("the sketches of a hidden part can't be picked, unless one is selected", () => {
  useServer.setState({
    solids: {
      ...useServer.getState().solids!,
      sketches: [
        {
          id: "spare",
          plane: { at: [0, 0, 15], x: [1, 0, 0], y: [0, 1, 0] },
          outline: [],
          points: {},
          radii: {},
          outside: {},
        },
      ],
    },
  });
  expect(drawn()).toBe(1);
  select(part("lid"));
  run("hidePart");
  expect(drawn()).toBe(0);
  select({ kind: "step", part: "lid", name: "spare" });
  expect(drawn()).toBe(1);
});

test("while parts are where they were drawn, a hidden original doesn't stand for its copy", () => {
  const copy: Step = { id: "lid-2", name: "Lid 2", kind: "insert", part: "lid-2", original: "lid" };
  const parts = [...home.parts, { id: "lid-2", name: "Lid 2" }];
  open({ ...file, documents: [{ ...home, parts, steps: [copy, sketch("doodle", "pin")] }] }, [
    ...solids,
    boxForTest("lid-2", [0, 0, 10], [20, 20, 15]),
  ]);
  draw("doodle");
  expect(seen()).toEqual(["base", "lid", "pin"]);
  select(part("lid"));
  run("hidePart");
  select(null);
  expect(seen()).toEqual(["base", "pin", "lid-2"]);
});

test("it follows a part to its new id, and forgets parts and files that are gone", () => {
  select(part("lid"));
  run("hidePart");
  // Someone else has used the id meanwhile.
  const renamed = [{ id: "lid", name: "Theirs" }, { id: "lid-2", name: "Lid" }, home.parts[0]!];
  change([{ ...home, parts: renamed }], {
    newIds: [{ where: ["documents", "d", "parts", "lid"], id: "lid-2" }],
  });
  expect(ids()).toEqual(["lid-2"]);
  // Another part can get that id later on.
  change([home]);
  expect(ids()).toEqual([]);
  select(part("lid"));
  run("hidePart");
  useServer.setState({ name: "copy.ecad.json", file: structuredClone(file) });
  expect(ids()).toEqual([]);
});

test("the list greys it out, and its eye shows it again without selecting it", () => {
  render(<PartsList />);
  fireEvent.contextMenu(row());
  fireEvent.click(screen.getByRole("menuitem", { name: /^Hide( |V|$)(?!all)/ }));
  expect(seen()).toEqual(["base", "pin"]);
  expect(row().className).toContain("opacity-50");
  act(() => select(null));
  fireEvent.click(screen.getByRole("button", { name: "Show Lid" }));
  expect(seen()).toEqual(["base", "lid", "pin"]);
  expect(row().className).not.toContain("opacity-50");
  expect(selected()).toEqual([]);
  // During a render the view is locked.
  act(() =>
    useRender.setState({
      render: { ...started, parts: [], picture: document.createElement("canvas") },
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Hide Lid" }));
  act(() => useRender.setState({ render: undefined }));
  expect(seen()).toHaveLength(3);
  expect(notice()).toBe("Close the snapshot first.");
});

test("V hides, Shift+V hides the others, and Alt+V shows all", () => {
  select(part("lid"));
  press({});
  expect(seen()).toEqual(["base", "pin"]);
  select(part("lid"));
  press({ key: "V", shiftKey: true });
  expect(seen()).toEqual(["lid"]);
  press({ altKey: true });
  expect(wholeParts()).toHaveLength(3);
});

test("what a combine used up is hidden with the part it is in now, and never by itself", () => {
  select(part("lid"));
  run("hidePart");
  const combine: Step = {
    id: "joined",
    name: "Joined",
    kind: "combine",
    part: "base",
    others: [{ part: "lid" }],
    operation: "join",
  };
  act(() => change([{ ...home, steps: [...home.steps, combine] }]));
  render(<PartsList />);
  expect(screen.queryByRole("button", { name: "Lid" })).toBeNull();
  expect(whyNot("showAll")).toBe("Everything shows as it did at first.");
  act(() => select(part("lid")));
  expect(whyNot("hidePart")).toBe("Lid is a piece of Base now. Hide or show that instead.");
  act(() => select(part("base")));
  run("hidePart");
  // Its planes and sketches go by this too.
  expect([...hiddenNow()].toSorted()).toEqual(["base", "lid"]);
  run("showAll");
  expect(hiddenNow().size).toBe(0);
});

test("a choice in a tool isn't taken for a step with that word as its id", () => {
  open({ ...file, documents: [{ ...home, steps: [sketch("join", "lid")] }] });
  select(part("lid"));
  run("hidePart");
  select(null);
  const draft = {
    documentId: "d",
    part: "base",
    others: [],
    operation: "join",
    keep: false,
    keepLines: false,
    isTouched: false,
  } as const;
  useCombine.setState({ draft: { ...draft, others: [] } });
  expect(seen()).toEqual(["base", "pin"]);
  useCombine.setState({ draft: { ...draft, others: [{ part: "lid" }] } });
  expect(seen()).toEqual(["base", "lid", "pin"]);
  useCombine.setState({ draft: undefined });
});

const slab = (id: string): Step => ({
  id: `${id}-slab`,
  name: `${id} slab`,
  kind: "extrude",
  part: id,
  operation: "new",
  sketch: `${id}-outline`,
  extent: { kind: "distance", distance: 5 },
});
/** The base and the lid are made here, the lid last. The pin is still empty. */
const made = (...more: Step[]): EcadFile => {
  const steps = ["base", "lid"].flatMap((id) => [sketch(`${id}-outline`, id), slab(id)]);
  return { ...file, documents: [{ ...home, steps: [...steps, sketch("loose"), ...more] }] };
};
const TOOLS = [useExtrude, useLoft, useQuick] as const;
type Operation = "add" | "cut" | "new";
/** Chooses New part, Add or Cut in the panel that is open. */
function purpose(operation: Operation) {
  const { draft: push } = useExtrude.getState();
  const { draft: loft } = useLoft.getState();
  const { draft: quick } = useQuick.getState();
  if (push) useExtrude.setState({ draft: { ...push, operation } });
  if (loft) useLoft.setState({ draft: { ...loft, operation } });
  if (quick) useQuick.setState({ draft: { ...quick, operation } });
}
const shut = () =>
  act(() => {
    useExtrude.setState({ draft: undefined });
    useLoft.setState({ draft: undefined });
    useQuick.setState({ draft: undefined });
  });

test.each([
  "extrude",
  "revolve",
  "sweep",
  "loft",
  "quickBox",
  "quickCylinder",
  "quickSphere",
  "quickPipe",
  "quickCoil",
] as const)("a hidden part stays hidden while %s makes a new part", (tool) => {
  open(made());
  select(part("lid"));
  run("hidePart");
  select(thing("loose"));
  act(() => runCommand(commandOf(tool)));
  // Without the engine, no sketch has an area that a sweep could start with.
  if (tool === "sweep") act(() => chooseSketch("loose"));
  const draft = TOOLS.map((store) => store.getState().draft).find(Boolean);
  expect(draft).toMatchObject({ operation: "new", part: "lid" });
  expect(seen()).toEqual(["base", "pin"]);
  // It follows what is chosen in the panel.
  for (const operation of ["add", "cut"] as const) {
    purpose(operation);
    expect(seen()).toEqual(["base", "lid", "pin"]);
    purpose("new");
    expect(seen()).toEqual(["base", "pin"]);
  }
  // The same with the switch for all bodies.
  act(() => runCommand(commandOf("showAll")));
  useHiding.setState({ off: new Set(["bodies"]) });
  expect(seen()).toEqual([]);
  purpose("add");
  expect(seen()).toEqual(["lid"]);
  shut();
  expect(seen()).toEqual([]);
});

test("a new part shows a hidden one whose face it uses, but not the one that its sketch is on", () => {
  open(made(sketch("on-lid", "lid", "lid-slab/top"), sketch("in-pin", "pin")));
  const extrude = (id: string) => {
    shut();
    select(thing(id));
    act(() => runCommand(commandOf("extrude")));
    purpose("new");
  };
  useHiding.setState({ hidden: new Set(["base", "lid", "pin"]) });
  extrude("on-lid");
  expect(seen()).toEqual([]);
  useExtrude.setState(({ draft }) => ({
    draft: draft && { ...draft, goes: "face", target: "base-slab/top" },
  }));
  expect(seen()).toEqual(["base"]);
  // The panel remembers that face, but the part doesn't go up to it any more.
  useExtrude.setState(({ draft }) => ({ draft: draft && { ...draft, goes: "distance" } }));
  expect(seen()).toEqual([]);
  // It goes into the part of its sketch when that is still empty.
  extrude("in-pin");
  expect(seen()).toEqual(["pin"]);
  shut();
  // A step that is there shows the part that it makes.
  act(() => editExtrude("lid-slab"));
  expect(seen()).toEqual(["lid"]);
  shut();
});

test("a part in an open rigid group shows, and hiding it closes that panel", () => {
  select(part("lid"));
  run("hidePart");
  const draft = { documentId: "d", parts: ["base", "lid"], start: [], isTouched: false };
  useGrouping.setState({ draft });
  expect(seen()).toEqual(["base", "lid", "pin"]);
  select(part("base"));
  run("hidePart");
  expect(useGrouping.getState().draft).toBeUndefined();
  expect(seen()).toEqual(["pin"]);
});

const plane = (id: string, owner?: string): Step => ({
  id,
  name: id,
  kind: "plane",
  ...(owner && { part: owner }),
  place: { kind: "lean", on: "XY" },
});
const thing = (name: string, owner = "") => ({ kind: "step", part: owner, name }) as const;
/** What the eyes say is hidden, of these. */
const closed = (...things: Picked[]) =>
  things.filter((each) => isOff(each, eyesNow())).map(({ name }) => name);
const eye = (name: string) => screen.queryByRole("button", { name });
/** The disk is made from one sketch, and stands on a plane. The other sketch and plane are unused. */
const withSteps = (steps: Step[]) => ({ ...file, documents: [{ ...home, steps }] });
const disk: Step = {
  id: "disk",
  name: "Disk",
  kind: "extrude",
  part: "pin",
  operation: "new",
  sketch: "round",
  extent: { kind: "distance", distance: 5 },
};
const many = withSteps([
  plane("wall"),
  plane("shelf", "pin"),
  sketch("round", "pin", "shelf/plane"),
  disk,
  sketch("spare", "lid"),
  sketch("doodle"),
]);

test("at first, what is used and the planes of the origin are hidden, and Show all goes back to that", () => {
  open(many);
  const all = [
    thing("wall"),
    thing("shelf", "pin"),
    thing("round", "pin"),
    thing("spare", "lid"),
    thing("doodle"),
    ...ORIGIN_NAMES.map(originThing),
  ];
  const atFirst = ["shelf", "round", "origin", "XY", "XZ", "YZ"];
  expect(closed(...all)).toEqual(atFirst);
  expect(whyNot("showAll")).toBe("Everything shows as it did at first.");
  for (const each of [all[1]!, all[2]!, all[4]!, originThing("XY"), originThing("X")]) {
    select(each);
    run("hidePart");
  }
  expect(closed(...all)).toEqual(["doodle", "origin", "X", "XZ", "YZ"]);
  // With the mouse still on its row, it would stay in the view.
  select(all[0]!);
  act(() => pointAt(all[0]));
  run("hidePart");
  expect(usePointed.getState().pointed).toBeUndefined();
  switchHidden([all[0]!]);
  // The View menu has a switch for all three axes.
  expect(areAxesShown()).toBe(true);
  switchAxes();
  expect(closed(...all)).toEqual(["doodle", "origin", "X", "Y", "Z", "XZ", "YZ"]);
  run("showAll");
  expect(closed(...all)).toEqual(atFirst);
  expect(openFile()).toBe(many);
});

test("a hidden sketch can't be picked, and a used one can be brought back for that", () => {
  open(many);
  // The view has where they are.
  const steps = ["round", "doodle"];
  const sketches: Solids["sketches"] = steps.map((id) => ({
    id,
    plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
    outline: [],
    points: {},
    radii: {},
    outside: {},
  }));
  useServer.setState({ solids: { ...useServer.getState().solids!, sketches } });
  const inView = () =>
    shownSketches()
      .map((each) => each.sketch.id)
      .filter((id) => steps.includes(id));
  expect(inView()).toEqual(["doodle"]);
  switchHidden([thing("doodle")]);
  switchHidden([thing("round", "pin")]);
  expect(inView()).toEqual(["round"]);
  expect(notHidden([{ id: "doodle" }, { id: "wall" }])).toEqual([{ id: "wall" }]);
});

test("one sketch of a hidden part can show alone, and goes along with the part after that", () => {
  open(many);
  const spare = thing("spare", "lid");
  select(part("lid"));
  run("hidePart");
  expect(closed(spare)).toEqual(["spare"]);
  switchHidden([spare]);
  expect(closed(spare)).toEqual([]);
  expect(seen()).toEqual(["base", "pin"]);
  switchHidden([part("lid")]);
  switchHidden([part("lid")]);
  expect(closed(spare)).toEqual(["spare"]);
  // The same as with the sketch as the only thing to look at.
  run("showAll");
  select(spare);
  run("hideOthers");
  expect(seen()).toEqual([]);
  expect(closed(spare, thing("doodle"), thing("wall"), originThing("X"))).toEqual([
    "doodle",
    "wall",
    "X",
  ]);
  expect(selected()).toEqual([spare]);
});

test("the open sketch always shows, and an eye follows its step to a new id", () => {
  open(many);
  switchHidden([thing("doodle"), thing("wall")]);
  draw("doodle");
  expect(closed(thing("doodle"), thing("wall"))).toEqual(["wall"]);
  switchHidden([thing("doodle")]);
  expect(notice()).toBe("The open sketch always shows. Finish it first.");
  // Beside others, it isn't what an eye goes by.
  expect(areHidden([thing("doodle"), thing("wall")])).toBe(true);
  useSketch.setState({ open: undefined });
  const steps = [plane("wall"), sketch("doodle-2")];
  change([{ ...home, steps }], {
    newIds: [{ where: ["documents", "d", "steps", "doodle"], id: "doodle-2" }],
  });
  expect(closed(thing("doodle-2"), thing("wall"))).toEqual(["doodle-2", "wall"]);
  change([{ ...home, steps: [] }]);
  expect(useHiding.getState().eyes.size).toBe(0);
});

test("a sketch that only one part uses goes along with that, also in the view", () => {
  const cutting: Step = {
    id: "press",
    name: "Press",
    kind: "extrude",
    part: "pin",
    operation: "cut",
    sketch: "loose",
    extent: { kind: "distance", distance: 5 },
  };
  const moved = home.parts.map((it) =>
    it.id === "pin" ? { ...it, place: { moved: [0, 0, 50] as [number, number, number] } } : it,
  );
  open({ ...file, documents: [{ ...home, parts: moved, steps: [sketch("loose"), cutting] }] });
  const loose = thing("loose");
  expect(drawn()).toBe(0);
  switchHidden([loose]);
  // It lies where its part is now, and not where that was drawn.
  expect(shownSketches().map((each) => each.plane.at.z)).toEqual([50]);
  switchHidden([part("pin")]);
  expect(drawn()).toBe(0);
  expect(closed(loose)).toEqual(["loose"]);
  // Shown by its own eye, it stays without its part.
  switchHidden([loose]);
  expect(drawn()).toBe(1);
});

test("the folders have an eye for all that is in them", () => {
  open(many);
  render(<PartsList />);
  fireEvent.click(eye("Hide Sketches")!);
  expect(closed(thing("doodle"))).toEqual(["doodle"]);
  expect(eye("Show doodle")).toBeTruthy();
  fireEvent.click(eye("Hide Construction")!);
  expect(closed(thing("wall"), originThing("Z"))).toEqual(["wall"]);
  fireEvent.click(eye("Hide Origin")!);
  expect(closed(originThing("Z"))).toEqual(["Z"]);
  fireEvent.click(eye("Show Origin")!);
  expect(closed(thing("wall"), ...ORIGIN_NAMES.map(originThing))).toEqual(["wall"]);
  // Those that were hidden already only showed because they were selected.
  fireEvent.click(screen.getByRole("button", { name: "Origin" }));
  run("showAll");
  run("hidePart");
  expect(selected()).toEqual([]);
  expect(closed(...ORIGIN_NAMES.map(originThing))).toEqual([...ORIGIN_NAMES]);
  fireEvent.click(eye("Hide Parts")!);
  expect(hiddenNow().size).toBe(home.parts.length);
});

const flip = (id: "showBodies" | "showSketches" | "showReference") =>
  act(() => runCommand(commandOf(id)));
/** A sketch on a hidden part, one on a part that shows, and planes in one and in none. */
const mixed = withSteps([
  plane("wall"),
  plane("shelf", "pin"),
  sketch("round", "pin"),
  sketch("spare", "lid"),
  sketch("doodle"),
]);
function openMixed() {
  open(mixed);
  const sketches: Solids["sketches"] = ["round", "spare", "doodle"].map((id) => ({
    id,
    plane: { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
    outline: [],
    points: {},
    radii: {},
    outside: {},
  }));
  useServer.setState({ solids: { ...useServer.getState().solids!, sketches } });
}
const sketchesSeen = () => shownSketches().map((each) => each.sketch.id);
const steps = () => notHidden(mixed.documents[0]!.steps).map(({ id }) => id);

test("without bodies their sketches and planes still show, and the eyes stay as they are", () => {
  openMixed();
  switchHidden([part("lid")]);
  const around = boxOfParts();
  select({ kind: "face", part: "pin", name: "pin/top" });
  flip("showBodies");
  expect(selected()).toEqual([]);
  expect(seen()).toEqual([]);
  expect(openedUp(solids)).toEqual([]);
  expect(under()).toBeNull();
  // A part that its own eye hides takes its sketches along, also now.
  expect(sketchesSeen()).toEqual(["round", "doodle"]);
  expect(steps()).toEqual(["wall", "shelf", "round", "doodle"]);
  // The camera still finds where everything is.
  expect(boxOfParts()).toEqual(around);
  // What a sketch works on shows.
  draw("round");
  expect(seen()).toEqual(["pin"]);
  useSketch.setState({ open: undefined });
  flip("showBodies");
  expect(seen()).toEqual(["base", "pin"]);
  expect(openFile()).toBe(mixed);
});

test("sketches and construction have switches too, apart from the open sketch", () => {
  openMixed();
  switchHidden([thing("doodle")]);
  // This one only showed because it is selected.
  select(thing("doodle"));
  flip("showSketches");
  expect(selected()).toEqual([]);
  expect(sketchesSeen()).toEqual([]);
  expect(steps()).toEqual(["wall", "shelf"]);
  draw("round");
  expect(isGone(thing("round", "pin"), eyesNow())).toBe(false);
  useSketch.setState({ open: undefined });
  flip("showSketches");
  expect(sketchesSeen()).toEqual(["round", "spare"]);

  expect(shownOrigin()).toEqual(["X", "Y", "Z"]);
  flip("showReference");
  expect(shownOrigin()).toEqual([]);
  expect(steps()).toEqual(["round", "spare"]);
  expect(whyNotRun(commandOf("showAxes"))).toBe("Turn on Construction first.");
  expect(commandOf("showAxes").isOn?.()).toBe(true);
  flip("showReference");
  expect(shownOrigin()).toEqual(["X", "Y", "Z"]);
  expect(whyNotRun(commandOf("showAxes"))).toBeUndefined();
});

test("Show all turns the switches on again, and so does another file", () => {
  openMixed();
  for (const id of ["showBodies", "showSketches", "showReference"] as const) flip(id);
  expect(whyNot("showAll")).toBeUndefined();
  run("showAll");
  expect(seen()).toEqual(["base", "lid", "pin"]);
  expect(whyNot("showAll")).toBe("Everything shows as it did at first.");
  flip("showBodies");
  useServer.setState({ name: "copy.ecad.json", file: structuredClone(mixed) });
  expect(useHiding.getState().off.size).toBe(0);
});

test("the list greys out what a switch hides, and its eye says which one", () => {
  openMixed();
  switchHidden([part("base")]);
  render(<PartsList />);
  flip("showBodies");
  const reason = "Turn on Bodies in the View menu first.";
  expect(row().className).toContain("opacity-50");
  const lid = eye("Show Lid")!;
  expect(lid.ariaDisabled).toBe("true");
  expect(lid.title).toBe(reason);
  fireEvent.click(lid);
  expect(notice()).toBe(reason);
  // V says the same.
  select(part("lid"));
  expect(whyNot("hidePart")).toBe(reason);
  expect(whyNot("hideOthers")).toBe(reason);
  expect([...useHiding.getState().hidden]).toEqual(["base"]);
  expect(eye("Hide round")!.ariaDisabled).toBe("false");
  flip("showSketches");
  expect(eye("Show Sketches")!.title).toBe("Turn on Sketches in the View menu first.");
  expect(eye("Show round")!.title).toBe("Turn on Sketches in the View menu first.");
  flip("showReference");
  expect(eye("Show Origin")!.title).toBe("Turn on Construction in the View menu first.");
  run("showAll");
  expect(eye("Hide Lid")!.ariaDisabled).toBe("false");
});
